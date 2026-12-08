/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MilkDrop automatic preset switching — when, which.
 *
 * WHY THERE WAS THERE BUT IT WAS NOT WORKING
 * The `milkdrop.autoNext` setting remains since the first MilkDrop commit: panel
 It says *, it's saved in the settings file, it's defined in the defaults — and NOTHING
 * HE WAS NOT READING THE GROUND. User says "2 seconds", nothing happens, in the middle
 * there is no error either. Measured: After nine seconds with `autoNext=2` the preset of the motor
 * key has not changed.
 *
 * WHY ON THE ENGINE SIDE
 * The first place that comes to mind is the panel: the preset list is there, `load()` is there. For two reasons
 * no way.
 *
 * 1. Each config push rewrites settings.json SYNCHRONOUSLY
 * (main.js `saveSettings`, no debounce) and `.milk` source dozens
 * kilobyte. One pass every two seconds, full file writing thirty times per minute
 * would mean.
 * 2. The loop of the panel requestAnimationFrame; visualizer in full screen
 * it COVERS the panel and rAF does not work on the covered window. So exactly
 * The counter stopped when the user watched.
 *
 * The engine has both: preset list already in the visualizer
 * is being sent (`SVPresets.setUser`) and the drawing loop is already running.
 *
 *THE CLOCK IS A DRAWING CLOCK, NOT A WALL CLOCK
 * The counter is progressing with `dt`. Result: transitions on offline export
 * VIDEO happens on time — video where user says "every 8 seconds"
 * changes every eight seconds, regardless of how long the render takes.
 *
 * TIMING OF MILKDROP 2 (#568)
 * The first version only knew "Once in N seconds". MilkDrop 2 three more things
 * does, and all three are here, from its own source (jecassis/foo_vis_milk2
 *5b44cea):
 * - Next pass = pass time + interval + random time between 0..share
 * (milkdropfs.cpp:765-769). The share is withdrawn ONCE per preset.
 * - Lock: the next transition time is postponed by the frame time for each frame,
 * also the beginning of the preset (771-778); hard pass is also closed (886).
 * - Hard transition: new preset (882-906) without transition at sudden increase in volume.
 * This is where `progress` comes from, because in MilkDrop it means that this plan
 * itself: how much of the preset's planned life has passed.
 *
 * Pure and stateful: Does not require GL or DOM, tested in Node. */
(function () {
  const ORDERS = ['sequential', 'random'];
  /* The upper limit is only in case the settings file is edited manually: negative or
     A huge number shouldn't break the counter arithmetic. */
  const MAX_SECONDS = 600;
  const MAX_SPREAD = 600;
  const MAX_BARS = 64;
  /* The transition period falls within the planned life; engine cuts it off in 5 seconds
     (modes/milkdrop.js BLEND_MAX), same limit here. */
  const MAX_BLEND = 5;
  const HARD_CUTS = ['off', 'md2', 'md3-1', 'md3-2', 'md3-3', 'md3-4', 'md3-5', 'md3-6'];
  /* MILKDROP 3'S HARD PASS MODES (#567), MilkDrop 3's own
     with threshold and shortest delay in the description (README): bass or treble,
     based on long average (MilkDrop's `bass`/`treb` variable), threshold
     exceeded and at least `min` seconds have passed since the last pass. treble at 4
     If it exceeds 8, no delay is expected. Two numbers are undescribed and OUR
     OUR CHOICE: The delay of 6 (0.2 sec, like 1) and the "immediate" of 4
     (0.2 sec; otherwise the preset would change in each frame as the treble remained above 8).
     6 loading a specific preset (Bass/WHITE.milk) at very high bass
     and 7 does not have any effect addition as it is not described. */
  const MD3_CUTS = {
    'md3-1': { band: 'bass', over: 1.5, min: 0.2 },
    'md3-2': { band: 'treb', over: 2.9, min: 0.5 },
    'md3-3': { band: 'treb', over: 2.9, min: 1 },
    'md3-4': { band: 'treb', over: 2.9, min: 3, now: 8 },
    'md3-5': { band: 'treb', over: 2.9, min: 5 },
    'md3-6': { band: 'bass', over: 1.5, min: 0.2 },
  };
  const NOW_MIN = 0.2;
  /* MilkDrop 2's defaults (plugin.cpp:491-493): hard toggle OFF,
     threshold 2.5, "half-life" 60 sec. */
  const HARD_THRESHOLD = 2.5;
  const HARD_HALFLIFE = 60;

  function range(v, dflt, lo, hi) {
    const x = Number(v);
    return isFinite(x) ? Math.max(lo, Math.min(hi, x)) : dflt;
  }

  /* SCORE (#569). MilkDrop reads the score of each preset from its OWN file:
     `fRating` under [preset00], otherwise 3, clamped to 0..5
     (plugin.cpp:5795-5796, state.cpp:535). Key name .ini of Windows
     It is searched without distinguishing upper/lower case letters, just like the reader.

     The score given by the user is written to the settings, not to the file.
     (`milkdropLibrary.ratings`, id → rating). Each preset record is complete
     republishes the list — with its sources — to all windows (main.js
     `broadcastPresets`); Each click on the star opens a list of hundreds of presets.
     should not carry it. Not in the `milkdrop` block either: scene recording covers that block in its entirety.
     and a scene transition would clear the points. */
  const RATING_DEFAULT = 3;
  const RATING_RE = /^[ \t]*fRating[ \t]*=[ \t]*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/mi;

  function fileRating(source) {
    if (typeof source !== 'string' || !source) return RATING_DEFAULT;
    const m = RATING_RE.exec(source);
    const v = m ? Number(m[1]) : NaN;
    return isFinite(v) ? Math.max(0, Math.min(5, v)) : RATING_DEFAULT;
  }

  /* NO CACHE, on purpose. Random selection of all presets in each pass
     looks at the score, but `fRating` is at the beginning of the file: measured, 695 presets
     no later than 1,143 in a library. character and full scan takes 0.16 ms.
     If it is a cache with key "ID + resource length" then `fRating=3`
     He would never see an edit that made `fRating=4` — the length is the same. */
  function ratingOf(p, ratings) {
    if (!p) return RATING_DEFAULT;
    if (ratings && typeof ratings === 'object' &&
        Object.prototype.hasOwnProperty.call(ratings, p.id)) {
      const r = Number(ratings[p.id]);
      if (isFinite(r)) return Math.max(0, Math.min(5, r));
    }
    return fileRating(p.source);
  }

  function normalize(md) {
    const m = md || {};
    const s = Number(m.autoNext);
    const r = Number(m.autoNextRand);
    const b = Number(m.blendTime);
    /* RANGE UNIT (#571). `autoNext` in seconds, `autoNextBars` in measure
       gives the range; They are two separate fields, because changing the unit changes "8 seconds"
       It should not be changed silently to "8 bars". The area of ​​the unselected unit is counted as 0. */
    const unit = m.autoNextUnit === 'bars' ? 'bars' : 'seconds';
    const nb = Math.round(Number(m.autoNextBars));
    return {
      unit,
      seconds: unit === 'seconds' && isFinite(s) && s > 0 ? Math.min(MAX_SECONDS, s) : 0,
      bars: unit === 'bars' && isFinite(nb) && nb > 0 ? Math.min(MAX_BARS, nb) : 0,
      order: ORDERS.indexOf(m.autoOrder) >= 0 ? m.autoOrder : 'sequential',
      spread: isFinite(r) && r > 0 ? Math.min(MAX_SPREAD, r) : 0,
      blend: isFinite(b) && b > 0 ? Math.min(MAX_BLEND, b) : 0,
      locked: m.locked === true,
      /* MilkDrop 3's modes are missing from MilkDrop 2 format (#567): if it remains selected
         MilkDrop 2's. */
      hardCut: HARD_CUTS.indexOf(m.hardCut) < 0 ? 'off'
        : (m.format === 'md2' && MD3_CUTS[m.hardCut] ? 'md2' : m.hardCut),
      threshold: range(m.hardCutThreshold, HARD_THRESHOLD, 0.5, 20),
      halfLife: range(m.hardCutHalfLife, HARD_HALFLIFE, 1, 600),
      /* Selection by rating default ON in MilkDrop (`m_bEnableRating`,
         plugin.cpp:509). */
      useRatings: m.useRatings !== false,
      // Next preset when track changes (#582)
      onTrack: m.trackAdvance === true,
    };
  }

  /* TRANSITION IN MEASURE MODE CONTINUES A FULL BEAT (#571): on the first beat of the measure
     It starts and ends on a beat. The time in the setting is the nearest beat
     It is rounded to the number (at least one) and does not exceed the 5 sec limit of the engine.
     0 — hard cut — remains as is. */
  function beatBlend(blend, bpm) {
    if (!(blend > 0)) return 0;
    if (!(bpm > 0)) return Math.min(MAX_BLEND, blend);
    const period = 60 / bpm;
    let k = Math.max(1, Math.round(blend / period));
    while (k > 1 && k * period > MAX_BLEND) k--;
    return Math.min(MAX_BLEND, k * period);
  }

  /* Next preset. If `currentId` is not listed (built-in default
     is drawn) is the first preset in the sequence. Random order if `weight` is given
     weighted by score. */
  function pick(list, currentId, order, rnd, weight) {
    const n = Array.isArray(list) ? list.length : 0;
    if (!n) return null;
    const i = list.findIndex((p) => p && p.id === currentId);
    if (order === 'random') {
      /* The preset drawn at that moment is ELIMINATED. Correct selection from n with probability 1/n
         It gives the same preset and nothing changes on the screen during that transition:
         The user reads "not working" rather than "skipped". Three presets
         One in every three transitions in an election would be like this. */
      const others = i < 0 ? list : list.slice(0, i).concat(list.slice(i + 1));
      if (!others.length) return null;
      /* BY SCORE: from the cumulative distribution of points (plugin.cpp:5160-5199).
         0 point preset never comes randomly. If total is less than 0.1
         — all 0 — MilkDrop returns to proper selection, here too. MilkDrop it
         moment does not eliminate what is drawn; It is eliminated here, for the above reason. */
      if (typeof weight === 'function') {
        let total = 0;
        const cum = new Array(others.length);
        for (let k = 0; k < others.length; k++) {
          const w = Number(weight(others[k]));
          if (w > 0) total += w;
          cum[k] = total;
        }
        if (total >= 0.1) {
          let x = Number(rnd()) * total;
          if (!(x >= 0)) x = 0;
          // If rnd() returned 1, x would equal the sum and the search would end up in a 0-point queue.
          if (x >= total) x = total * (1 - 1e-12);
          let lo = 0, hi = others.length - 1;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (cum[mid] > x) hi = mid; else lo = mid + 1;
          }
          return others[lo];
        }
      }
      let k = Math.floor(rnd() * others.length);
      if (!(k >= 0)) k = 0;
      // If rnd() returned exactly 1, the index would overflow; generator contract not trusted
      if (k >= others.length) k = others.length - 1;
      return others[k];
    }
    return list[((i < 0 ? -1 : i) + 1 + n) % n];
  }

  class Cycle {
    constructor(rnd) {
      this.elapsed = 0;
      this.rnd = typeof rnd === 'function' ? rnd : Math.random;
      /* The reason for the final result. Code not number: why panel and test
         to answer the question "has not changed". Same in Auto VJ
         The pattern exists and the reason is the same — silent failure is the most expensive mistake. */
      this.reason = 'OFF';
      /* The random numerator of this preset is 0..1. null = not withdrawn yet. MilkDrop her
         pulls ONCE while setting the next transition time; If every frame was taken
         The end time would flicker, `progress' could also go back. */
      this.jitter = null;
      /* Hard transition threshold. null = not installed yet. */
      this.thresh = null;
      /* Time since last preset change (MilkDrop 3's hard transition
         shortest delay of modes, #567). Infinite at first: the first hit may pass. */
      this.sinceChange = Infinity;
      /* Was the last election a hard transition? Adjust the engine transition time accordingly.
         chooses: hard transition occurs without interference. */
      this.cut = false;
      /* Measure mode (#571): measure heads counted since last pass, last
         transition time of the selection rounded to the beat (null = time in setting) and
         beat information of the last frame (for remaining time and `progress`). */
      this.barCount = 0;
      this.blend = null;
      this.beat = null;
      /* Previous selection (#573): { p, from }. See `upcoming`. */
      this.next = null;
    }

    reset() {
      this.elapsed = 0;
      this.jitter = null;
      this.barCount = 0;
      this.next = null;
      // Manual selection is also a change: the delay of MilkDrop 3 modes counts as a factor
      this.sinceChange = 0;
    }

    /* Planned life in measure mode: duration of N measure if tempo is present, otherwise
       duration of the backup rule (below). */
    _barsDue(o) {
      const b = this.beat;
      if (b && b.bpm > 0) return o.bars * (b.beatsPerBar > 0 ? b.beatsPerBar : 4) * 60 / b.bpm;
      return Math.max(4, o.bars * 2);
    }

    /* Planned life of the preset. If there is no numerator, the random number is not drawn at all:
       The order of the generator remains the same as before in the installation that does not use the numerator. */
    _due(o) {
      if (!o.spread) return o.blend + o.seconds;
      if (this.jitter === null) {
        const j = Number(this.rnd());
        this.jitter = j > 0 ? Math.min(1, j) : 0;
      }
      return o.blend + o.seconds + this.jitter * o.spread;
    }

    /* Both the scheduler and the hard pass select with the same rule: the order is random.
       point weight. */
    _pick(list, currentId, o) {
      const w = o.useRatings ? (p) => ratingOf(p, o.ratings) : null;
      return pick(list, currentId, o.order, this.rnd, w);
    }

    /* PRE-SELECTION (#573). The engine switches the shaders of the next preset
       BEFORE the moment, it wants to compile in the background; For this reason, you have to choose beforehand.
       It needs to be done. The choice is made once and stored, and when the time comes,
       `step` — both the timer and the hard transition — cycle the same preset.

       Choosing early DOES NOT change the order or distribution: the same from the same generator
       single draw, only before; It's the only draw (random share)
       It is already done at the beginning of the preset's life. Preset on the screen
       If it has changed or the selected one is no longer in the list, the stored one is forgotten and
       He is re-elected when the time comes. There is no selection when locked. */
    upcoming(md, list, currentId, ratings) {
      const o = normalize(md);
      o.ratings = ratings && typeof ratings === 'object' ? ratings : null;
      if (o.locked || !Array.isArray(list) || list.length < 2) return null;
      const n = this.next;
      if (n && n.from === currentId) {
        const again = list.find((x) => x && x.id === n.p.id);
        if (again) return again;
      }
      const p = this._pick(list, currentId, o);
      this.next = p ? { p, from: currentId } : null;
      return p;
    }

    // If the stored selection is valid, it is the one that is selected now if not (see `upcoming`).
    _take(list, currentId, o) {
      const n = this.next;
      this.next = null;
      if (n && n.from === currentId) {
        const again = list.find((x) => x && x.id === n.p.id);
        if (again) return again;
      }
      return this._pick(list, currentId, o);
    }

    /* HARD PASSAGE — MilkDrop 2, milkdropfs.cpp:882-906.

       Condition: bass + mid + treble, EACH DIVIDED BY ITS OWN LONG AVERAGE
       as (this is exactly the `bass/mid/treb` of the engine, milkdrop-audio.js),
       If it exceeds three times the threshold, a new preset is intransitive and the threshold is doubled.
       If it is not exceeded, the threshold fades towards its base. Threshold when first installed
       twice the base (885): do not cut on the first hit as soon as it opens.

       Its behavior is different from its name: coefficient −1.3863 = −2·ln2 (901). redundancy
       `halfLife` does not decrease by half per second, but by ONE QOURTH; halved
       It takes half as long. The formula is preserved exactly - presets
       Anyone watching on MilkDrop should see just as many cuts.

       The threshold is updated at every available frame: the timer is a preset at that frame.
       Even if it does, MilkDrop still doubles or deflates the threshold
       (it only skips the new upload while the upload is in progress, 889-892). */
    _hard(d, o, rel) {
      const md3 = MD3_CUTS[o.hardCut];
      if (md3) {
        // The frame rate requirement is kept the same as that of MilkDrop 2
        if (!(d > 0) || d >= 1) return false;
        const v = rel ? Number(rel[md3.band]) : NaN;
        if (!isFinite(v)) return false;
        if (md3.now && v > md3.now) return this.sinceChange >= NOW_MIN;
        return v > md3.over && this.sinceChange >= md3.min;
      }
      if (this.thresh === null) this.thresh = o.threshold * 2;
      // MilkDrop does not look at all when less than one frame per second (886, GetFps() > 1)
      if (!(d > 0) || d >= 1) return false;
      const sum = rel ? Number(rel.bass) + Number(rel.mid) + Number(rel.treb) : NaN;
      if (!isFinite(sum)) return false;
      if (sum > this.thresh * 3) {
        this.thresh *= 2;
        return true;
      }
      const k = Math.exp(-2 * Math.LN2 * d / o.halfLife);
      this.thresh = (this.thresh - o.threshold) * k + o.threshold;
      return false;
    }

    /* Move forward one frame. Return: preset or null to pass.
       `list` MilkDrop presets, `currentId` the ID of the currently drawn object,
       `rel` hard transition looks at { bass, mid, treb } (relative to long average;
       otherwise hard transition does not look at this frame), `ratings` given by the user
       ratings (`milkdropLibrary.ratings`; does not belong to the scene, so `md`
       not in), beat information in `beat` meter mode { bpm, onBar,
       beatsPerBar } (bpm 0 if there is no tempo). `this.cut` after rotation
       whether the selection is a hard pass, `this.blend` rounded to the beat
       It tells the transit time. */
    step(dt, md, list, currentId, rel, ratings, beat) {
      /* Time since last change (#567): this frame also counts, a selection
         If it returns, it is reset. */
      this.sinceChange += Math.max(0, Number(dt) || 0);
      const p = this._step(dt, md, list, currentId, rel, ratings, beat);
      if (p) this.sinceChange = 0;
      return p;
    }

    _step(dt, md, list, currentId, rel, ratings, beat) {
      const o = normalize(md);
      o.ratings = ratings && typeof ratings === 'object' ? ratings : null;
      const n = Array.isArray(list) ? list.length : 0;
      const d = Math.max(0, Number(dt) || 0);
      const hard = o.hardCut !== 'off';
      this.cut = false;
      this.blend = null;
      this.beat = beat || null;
      /* When the hard passage is closed, the threshold is forgotten: when it is reopened, a
         it starts from the beginning (double) rather than with the high threshold of the previous explosion.
         Turning on and off in MilkDrop is an .ini setting; we have a live button. */
      if (!hard) this.thresh = null;
      /* When it is off, the list is empty and there is only one preset, the counter is RESET:
         Otherwise, as soon as the setting is turned on, there will be an immediate
         the transition would occur and the user would not see the range at all. */
      if (!o.seconds && !o.bars && !hard) { this.elapsed = 0; this.barCount = 0; this.reason = 'OFF'; return null; }
      if (!n) { this.elapsed = 0; this.barCount = 0; this.reason = 'EMPTY'; return null; }
      /* Single preset: switching to itself starts the preset from the beginning, i.e. on the screen
         It appears as stuck, not transition. */
      if (n === 1) { this.elapsed = 0; this.barCount = 0; this.reason = 'ALONE'; return null; }
      /* LOCK. MilkDrop delays both the start and end by the frame duration.
         The remaining time for and `progress` freezes — the timer stopping is the same thing.
         Once the lock is unlocked, the remaining time counts from where it left off. hard pass
         While it is locked, it is not evaluated at all, and the threshold remains untouched. */
      if (o.locked) { this.reason = 'LOCKED'; return null; }
      const loud = hard && this._hard(d, o, rel);
      let waiting = 'ARMED';
      if (o.bars) {
        /* MEASUREMENT MODE (#571). The heads of measure are counted and on the Nth, in that frame —
           that is, on the first beat — it is passed; transition time to full stroke
           it rolls so it ends on top of a beat. If there is no tempo
           measure cannot be counted: by the rule of Automatic VJ, time is deducted, measure
           twice the number of seconds, at least 4 seconds (admin/autovj.js), and this
           The situation is said to be NOTEMPO. Random numerator not available in this mode: range
           gives music. */
        this.elapsed += d;
        const tempo = !!beat && Number(beat.bpm) > 0;
        if (tempo && beat.onBar) this.barCount++;
        const due = tempo ? this.barCount >= o.bars : this.elapsed >= Math.max(4, o.bars * 2);
        if (due) {
          this.elapsed = 0;
          this.barCount = 0;
          this.jitter = null;
          const p = this._take(list, currentId, o);
          if (p && tempo) this.blend = beatBlend(o.blend, Number(beat.bpm));
          this.reason = !p ? 'EMPTY' : (tempo ? 'OK' : 'NOTEMPO');
          return p;
        }
        waiting = tempo ? 'WAIT' : 'NOTEMPO';
      } else if (o.seconds) {
        this.elapsed += d;
        if (this.elapsed >= this._due(o)) {
          this.elapsed = 0;
          this.jitter = null;
          const p = this._take(list, currentId, o);
          this.reason = p ? 'OK' : 'EMPTY';
          return p;
        }
        waiting = 'WAIT';
      } else {
        this.elapsed = 0;
      }
      if (loud) {
        const p = this._take(list, currentId, o);
        if (p) {
          this.elapsed = 0;
          this.jitter = null;
          this.barCount = 0;
          this.cut = true;
          this.reason = 'CUT';
          return p;
        }
      }
      this.reason = waiting;
      return null;
    }

    /* WHEN THE PART IS CHANGED (#582). When the playing track changes, the next preset is
       by timer's rule: same order, same point weight in random,
       if there is a previous selection (#573) — order and distribution
       keep it the same as the timer. A SEPARATE setting besides automatic switching:
       It also works when the timer is off. The lock stops this too; lock
       It means "do not change the preset". Once passed, the planned life of the preset is restarted from the beginning.
       It starts, as if the timer has passed itself. Transition to the setting time
       It mixes, it doesn't cut. */
    onTrack(md, list, currentId, ratings) {
      const o = normalize(md);
      o.ratings = ratings && typeof ratings === 'object' ? ratings : null;
      if (!o.onTrack) return null;
      const n = Array.isArray(list) ? list.length : 0;
      if (n < 2) { this.reason = n ? 'ALONE' : 'EMPTY'; return null; }
      if (o.locked) { this.reason = 'LOCKED'; return null; }
      const p = this._take(list, currentId, o);
      if (!p) return null;
      this.elapsed = 0;
      this.jitter = null;
      this.barCount = 0;
      this.cut = false;
      this.blend = null;
      this.reason = 'TRACK';
      this.sinceChange = 0;
      return p;
    }

    // Seconds until next switch (for the panel's status line)
    remaining(md) {
      const o = normalize(md);
      if (o.bars) return Math.max(0, this._barsDue(o) - this.elapsed);
      if (!o.seconds) return 0;
      return Math.max(0, this._due(o) - this.elapsed);
    }

    /* `progress` — as defined in MilkDrop 2 (milkdropfs.cpp:476, 3710):
         (now − start) / (next pass − start)
       that is, how much of the PLANNED life of the preset has passed. Freezing in the lock,
       resets on transition, reaches 1 just before transition — presets
       that's exactly why he's reading it (like "put it out in the last 1%)."

       When automatic migration is off, there is no migration planned and the value is 0.
       The two closest cases to this in MilkDrop both give 0: locked upload
       preset (start and end slide together) and a huge range
       (t/colossal ≈ 0). Old placeholder `(t · 0.1) mod 1` every ten seconds
       It was dropping to zero: the preset that said "extinguish at the last 1%" every ten seconds
       was fading. */
    progress(md) {
      const o = normalize(md);
      if (o.bars) {
        const due = this._barsDue(o);
        return due > 0 ? this.elapsed / due : 0;
      }
      if (!o.seconds) return 0;
      const due = this._due(o);
      return due > 0 ? this.elapsed / due : 0;
    }
  }

  /* PAST (#569) — what is shown on the screen, in order. "Back" is a list
     It does not return to the previous preset, but actually returns to the one previously SHOWN; automatic
     Pass or hard pass, whatever he chooses goes in.

     MilkDrop takes 64 steps (plugin.h:57:64 + 2, "to go back"
     two too many"), only in random order (plugin.cpp:5395). here in two rows
     da: If a place was skipped manually during the turn, "back" is not there again,
     should return to what was just seen.

     A conscious difference: if a new preset is shown after going back
     the forward part is discarded — just like in the browser. In this case, MilkDrop
     auto switch first replays forward history (5117-5129). here
     in the history panel, automatic selection is done in the visualizer; selective
     He doesn't know the history on the panel. */
  class History {
    constructor(max) {
      this.max = Number(max) > 1 ? Math.floor(max) : 64;
      this.items = [];
      this.pos = -1;
    }

    // There is now `id` on the screen. Return: has the past changed?
    note(id) {
      if (!id) return false;
      if (this.pos >= 0 && this.items[this.pos] === id) return false;
      this.items = this.items.slice(0, this.pos + 1);
      this.items.push(id);
      if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
      this.pos = this.items.length - 1;
      return true;
    }

    canBack() { return this.pos > 0; }
    canForward() { return this.pos >= 0 && this.pos < this.items.length - 1; }

    back() {
      if (!this.canBack()) return null;
      this.pos--;
      return this.items[this.pos];
    }

    forward() {
      if (!this.canForward()) return null;
      this.pos++;
      return this.items[this.pos];
    }

    current() { return this.pos >= 0 ? this.items[this.pos] : null; }
  }

  const api = {
    normalize, pick, Cycle, History, ORDERS, MAX_SECONDS, MAX_SPREAD, MAX_BARS, HARD_CUTS, beatBlend,
    HARD_THRESHOLD, HARD_HALFLIFE, RATING_DEFAULT, fileRating, ratingOf,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMilkdropCycle = api;
})();

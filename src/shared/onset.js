/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Onset detector — can be triggered repeatedly, independent of frame rate.

   Why a separate module:
   Mods are preset with either a "did the level exceed the threshold" latch (`high && !wasHigh`) or
   It was triggered by its own rolling average heuristics. both the same
   It was distorted in a way: in a dense track, the bass never went below the threshold.
   The catch is not established again, and in the average method, the base is hit on hits.
   He would come out and absorb the next shots. The result is user reported behavior:
   Once triggered, it doesn't happen again.

   The sensor here looks at the RATE OF INCREASE (flux), not the absolute level:

     1. flux = rate of positive change in level per second
     2nd base = long time constant average of flux (adapted)
     3. threshold = base * rate + floor
     4th trigger = flux > threshold and >= refractory time since last trigger

   A consistently high bass level is achieved by looking at the rate of increase rather than the absolute level.
   does not mask subsequent hits; refractory period (default 110 ms) for a single
   repeatedly triggering up to 500 BPM while preventing the beat from being counted twice
   allows.

   Time constants are applied exponentially over dt (alpha = 1 - e^(-dt/tau)),
   Therefore, 30 fps and 144 fps give the same result; also for offline export
   frame by frame remains determinate. */
(function () {
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // Exponential smoothing coefficient relative to dt
  function alphaFor(dt, tau) {
    if (!(tau > 0)) return 1;
    return 1 - Math.exp(-Math.max(0, dt) / tau);
  }

  class Onset {
    /* opts:
         refractory — shortest time between two triggers (sec)
         tau — time constant of flux base (sec)
         ratio — threshold = floor * ratio + floor
         floor — lower limit that stops false triggering in silence
         gate — do not trigger at all if the source itself is below this value */
    constructor(opts) {
      const o = opts || {};
      this.refractory = o.refractory == null ? 0.11 : o.refractory;
      this.tau = o.tau == null ? 0.55 : o.tau;
      this.ratio = o.ratio == null ? 1.35 : o.ratio;
      this.floor = o.floor == null ? 0.35 : o.floor;
      this.gate = o.gate == null ? 0.02 : o.gate;
      this.reset();
    }

    reset() {
      this.prev = 0;
      this.base = 0;
      this.since = this.refractory; // don't wait for the first strike
      this.last = 0;      // severity of last trigger (0..1)
      this.energy = 0;    // envelope deflating after trigger — for visual continuity
      this.levelBase = 0; // long-term bottom of the level (for severity calculation)
      this.count = 0;     // total number of triggers (for testing and interface)
      this.started = false;
    }

    /* Generates a trigger from a single scalar source (e.g. audio.bass).
       Return: 0 if there is no trigger, severity if there is (0..1). */
    push(value, dt) {
      const step = clamp(dt || 0.016, 1 / 1000, 0.25);
      const v = clamp(+value || 0, 0, 8);

      // There is no previous value in the first frame; Let's not mistake the increase as a stroke
      if (!this.started) {
        this.started = true;
        this.prev = v;
        this.since += step;
        return 0;
      }
      const flux = Math.max(0, v - this.prev) / step; // birim: 1/sn
      this.prev = v;
      return this.pushFlux(flux, step, v);
    }

    /* Trigger from spectrum (array of bars): sum of positive differences between bands.
       You can play broadband beats (drums, hi-hat) at more than the level of a single band.
       catches more reliably. */
    pushSpectrum(bars, dt) {
      const step = clamp(dt || 0.016, 1 / 1000, 0.25);
      if (!bars || !bars.length) { this.since += step; return 0; }
      if (!this._spec || this._spec.length !== bars.length) {
        this._spec = new Float32Array(bars.length);
        for (let i = 0; i < bars.length; i++) this._spec[i] = bars[i];
        this.since += step;
        return 0;
      }
      let flux = 0;
      let sum = 0;
      for (let i = 0; i < bars.length; i++) {
        const d = bars[i] - this._spec[i];
        if (d > 0) flux += d;
        this._spec[i] = bars[i];
        sum += bars[i];
      }
      return this.pushFlux(flux / step, step, sum / bars.length);
    }

    /* Joint decision step: adaptive threshold + refractory period.
       The flux unit is 1/sec, the level is used only for the silence gate. */
    pushFlux(flux, dt, level) {
      const step = clamp(dt || 0.016, 1 / 1000, 0.25);
      this.since += step;
      this.energy = Math.max(0, this.energy - step * 2.2);

      const a = alphaFor(step, this.tau);
      this.base += (flux - this.base) * a;
      // The long-term base of the level is used only in the SEVERITY calculation;
      // The decision looks at the flow. The time constant is kept long so that a single beat base
      // Don't let him pull it over himself.
      if (level != null) this.levelBase += (level - this.levelBase) * alphaFor(step, 1.6);

      if (level != null && level < this.gate) return 0;
      const thr = this.base * this.ratio + this.floor;
      if (flux <= thr || this.since < this.refractory) return 0;

      this.since = 0;
      this.count++;
      /* Violence comes from two pieces of knowledge:
           amp — how far the shot rises from the base (absolute, frame rate
                 independent); This is what separates a strong hit from a soft hit
           ovr — how much the threshold is exceeded (relative); If you don't have an amp, still have one.
                 It is added with a small weight to maintain the ranking.
         When the flux exceeds the threshold many times, the relative term saturates.
         It cannot be used alone — that's why its weight is low. */
      const amp = level == null ? 0.5 : clamp(level - this.levelBase, 0, 1);
      const ovr = clamp((flux - thr) / (thr * 4 + 1e-6), 0, 1);
      const strength = clamp(0.12 + 0.76 * amp + 0.12 * ovr, 0, 1);
      this.last = strength;
      this.energy = Math.max(this.energy, strength);
      return strength;
    }
  }

  /* Auxiliary producing continuous trigger stream: if the scene remains silent for a long time
     It triggers a very infrequent "breath" so that the image does not completely discharge.
     It only works when there is sound, not in silence. */
  class Pulse {
    constructor(period) {
      this.period = period == null ? 1.4 : period;
      this.acc = 0;
    }
    push(level, dt, quietFor) {
      this.acc += dt || 0;
      if (level > 0.05 && quietFor > this.period && this.acc >= this.period) {
        this.acc = 0;
        return Math.min(0.55, 0.2 + level * 0.6);
      }
      if (this.acc > this.period * 4) this.acc = 0;
      return 0;
    }
  }

  const api = { Onset, Pulse, alphaFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVOnset = api;
})();

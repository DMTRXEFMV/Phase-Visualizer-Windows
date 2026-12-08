/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* It is loaded in both the admin panel and the visualizer window.
   Provides common defaults + helpers under window.SV. */
(function () {
  const DEFAULT_CONFIG = {
    version: 1,
    /* Show main opacity. 1 full image, 0 black. stage moment this
       does not change; The table dims independently of dimming. */
    master: 1,
    // Screens where the visualization will open. If more than one is selected, each
    // A separate full screen window opens. `id` remains for compatibility with older versions.
    display: { id: null, ids: [] },

    audio: {
      /* Device names are machine specific; the default is always system output.
         The list can carry two types of resources, and they are all mixed before the FFT:
           'default' | '<device name>' — output (loopback) or microphone
           { kind:'app', match:'<exe name>', mode } — voice of a single application
         PROCESS ID is not stored in the application target: the application closes and
         When opened, the identity changes and is found again by name.
         (see src/shared/app-audio.js) */
      sources: ['default'],
      sensitivity: 0.25, // overall earnings
      smoothing: 0.5, // time smoothing (0..0.95)
      bassBoost: 2.05, // low frequency emphasis
      humGuard: true, // 50/60 Hz mains hum and background noise filter (smart silence)
    },

    background: {
      // All types and their groups: shared/mode-catalog.js (#638)
      type: 'gradient',
      solidColor: '#08080f',
      /* Color mode for effect palettes (one source of truth for Admin + Layers).
         theme = gradient.colors, solid = solidColor x5, rainbow = fixed spectrum. */
      colorMode: 'theme', // 'theme' | 'solid' | 'rainbow'
      /* Transparent background. Behind the visualizer window when open
         It shows the desktop and the solid color background is not painted.
         ATTENTION: the transparency of the window is only available WHEN CREATING in Electron.
         can be given; so the change but the visualizer is restarted
         It becomes valid when it is opened (the panel also writes this). */
      transparent: false,
      /* Transparent full screen: EXCLUDES the default taskbar (workArea).
         display.bounds + keep above taskbar when open — full
         fills the screen (including the taskbar). Opaque exclusive fullscreen
         Since it's already implicit, it only applies in transparent mode. */
      coverTaskbar: false,
      /* Transparency threshold of background EFFECT on transparent background (0..1):
         Areas whose brightness is below this indicate the desktop, black
         completely transparent. See SVLayers. keyMatrix. */
      transparentKey: 0.2,
      // Note: 2D background modes are also available in colors/speed/audioReactivity/ of this blog.
      // reads brightness/vignette fields; so the color pickers are ready
      // templates and user templates remain valid in all background modes.
      gradient: {
        colors: ['#5b4be0', '#3aa6ff', '#37e0c8', '#7be07b', '#d24bff'],
        style: 'plasma', // 'soft' = soft/non-glare, 'plasma' = with glow
        speed: 0.5,
        drift: 0.05, // one-way slip amount
        wander: 0.85, // limited crawl space
        orbit: 1.12, // orbital movement of color fields
        swirl: 0.8, // center circumference internal rotation
        scale: 1.1,
        warp: 0.58, // amount of distortion (fluidity)
        audioReactivity: 0.8, // response to sound (flow/fluctuation)
        brightness: 1.0, // basic shine
        audioBrightness: 1.8, // sound burst brightness (adjustable)
        audioHue: 0.36, // amount of color shift with audio (0 = off)
        hideLines: true, // soften prominent vein/lightning lines
        grain: 0.0, // film greni (banding'i gizler)
        vignette: 0.34,
      },

      // --- 2D background modes own settings ---
      // Common areas (colors, streaming rate, audio response, brightness, vignetting)
      // It is read from the gradient block above; The following are mode specific.
      starfield: {
        count: 340, // number of stars
        depth: 1.0, // depth of perspective
        size: 1.0, // star size multiplier
        trail: 1.0, // speed track length
        twinkle: 0.35, // amount of shine
        bassPush: 2.2, // acceleration effect of bass pulse
      },
      grid: {
        horizon: 0.52, // vertical position of the horizon
        rows: 18, // number of horizontal lines
        cols: 26, // number of vertical lines
        lineWidth: 1.0,
        horizonGlow: 0.55, // the power of horizon glow
        skyIntensity: 0.95, // density of sky gradient
        spectrumBars: 1.0, // response of vertical lines to the spectrum
        bassPush: 1.6,
      },
      waves: {
        layers: 6, // number of layers
        amplitude: 1.0, // peak height
        frequency: 1.0, // wave frequency
        spread: 1.0, // interlayer clearance
        opacity: 1.0,
        bassPush: 1.1,
      },
      bokeh: {
        count: 26, // number of light balls
        size: 1.0, // size multiplier
        sizeVar: 1.0, // size variety
        drift: 1.0, // amount of percolation
        pulse: 0.5, // bass pulse
        opacity: 1.0,
      },
      rain: {
        columns: 68, // number of columns
        speed: 1.0,
        trail: 1.0, // length of drop track
        density: 0.7, // rate of columns falling at the same time
        thickness: 1.0,
        bassPush: 1.4,
      },
      aurora: {
        bands: 5, // number of curtains
        amplitude: 1.0, // surge height
        thickness: 1.0, // curtain thickness
        softness: 1.0, // edge softness
        height: 0.55, // perdelerin dikey konumu
        bassPush: 1.2,
      },
      network: {
        nodes: 54, // number of nodes
        linkDist: 0.18, // connection distance (ratio to short side)
        nodeSize: 1.0,
        lineWidth: 1.0,
        speed: 1.0,
        bassPush: 1.5,
      },
      rings: {
        rate: 2.4, // rings per second
        speed: 1.0, // expansion rate
        thickness: 1.0,
        beatSpawn: 1.0, // additional ring creation on bass pulse
        fade: 1.0, // extinction rate
      },
      nebula: {
        clouds: 7, // number of cloud layers
        size: 1.0, // cloud radius multiplier
        softness: 1.0, // edge softness
        drift: 1.0, // drift speed
        density: 0.75, // density/opacity
        bassPush: 1.4,
      },
      hexgrid: {
        size: 1.0, // hexagon size
        gap: 0.14, // intercellular space
        spectrum: 1.0, // reflection of the spectrum to the cells
        wave: 0.6, // wave radiating from the center
        speed: 1.0,
        bassPush: 1.5,
      },
      ink: {
        blobs: 5, // number of ink drops
        viscosity: 1.0, // flow smoothness
        swirl: 1.0, // amount of twist
        spread: 1.0, // span
        opacity: 0.9,
        bassPush: 1.6,
      },
      snow: {
        count: 260, // number of particles
        size: 1.0,
        fall: 1.0, // falling speed
        sway: 1.0, // lateral oscillation
        depth: 1.0, // layers of depth
        bassPush: 1.2,
      },
      city: {
        buildings: 34, // number of buildings
        height: 1.0, // building height multiplier
        windows: 1.0, // window density
        skyGlow: 0.8, // sky glow
        parallax: 1.0, // second layer shift
        bassPush: 1.4,
      },
      corridor: {
        rings: 26, // number of corridor rings
        speed: 1.0, // pacing
        sides: 0, // 0 = circle, 3..12 = polygon
        twist: 0.5, // return amount
        lineWidth: 1.0,
        bassPush: 1.8,
      },
      spiral: {
        arms: 3, // number of arms
        turns: 4.5, // number of laps
        thickness: 1.0,
        speed: 1.0,
        taper: 0.7, // tapering towards the tip
        bassPush: 1.3,
      },
      mosaic: {
        cells: 26, // number of cells (short side)
        jitter: 0.55, // cell disorder
        borders: 0.35, // cell edge thickness
        response: 1.0, // spektrum tepkisi
        speed: 0.6,
        bassPush: 1.2,
      },
      // Productive grounds (#638): same values as engine's mset() backups
      liquid: { bands: 7, warp: 1, sharp: 0.6 },
      plasma: { scale: 1, swirl: 1 },
      caustics: { scale: 1, sharp: 1 },
      ribbons: { count: 7, width: 1, wave: 1 },
      contours: { lines: 26, scale: 1, drift: 1 },
      wavefield: { depth: 26, amp: 1, spacing: 1 },
      embers: { drift: 1, size: 1, glowAmt: 1 },
      sand: { flow: 1, layers: 5, grain: 1 },
      stained: { count: 46, lead: 1, glowAmt: 1 },
      circuit: { count: 34, pulse: 1, thickness: 1 },
      prism: { slices: 14, depth: 1, spin: 1 },
      globe: { tilt: 0.4, links: 1, size: 1 },
      wireframe: { rings: 16, sides: 10, speed: 1 },
      hexpulse: { size: 1, gap: 1, wave: 1 },
      lavalamp: { blobs: 7, size: 1, flow: 1, glowAmt: 1, bassPush: 1.2 },
      lowpoly: { cells: 16, jitter: 0.6, shimmer: 1, relief: 1, bassPush: 1.2 },
      clouds: { scale: 1, cover: 0.5, drift: 1, softness: 1, bassPush: 1 },
      halftone: { cells: 38, angle: 0.26, contrast: 1, response: 1, bassPush: 1.3 },
      spotlights: { beams: 5, spread: 1, sweep: 1, haze: 0.35, bassPush: 1.5 },
      cubes: { size: 1, wave: 1, pop: 1, bassPush: 1.2 },
      fireflies: { count: 60, size: 1, drift: 1, sync: 0.4, bassPush: 1.2 },
      storm: { cover: 0.6, rain: 1, flash: 1, bassPush: 1.5 },
      underwater: { rays: 5, bubbles: 70, sway: 1, depth: 0.6, bassPush: 1.2 },
      mirror: { segments: 8, scale: 1, swirl: 1, bassPush: 1.2 },
    },

    visualizer: {
      // All types and their groups: shared/mode-catalog.js (#638)
      type: 'bars',
      colorMode: 'theme', // 'custom' | 'theme' | 'rainbow'
      rainbow: false,
      color: '#3aa6ff',
      color2: '#d24bff',
      barCount: 160,
      minFreq: 20,
      maxFreq: 20000,
      sensitivity: 0.7,
      mirror: false,
      lineWidth: 3,
      cap: true, // bar peaks
      glow: 0.46,
      gap: 0.36, // space ratio between bars
      position: 'center', // 'bottom' | 'center' | 'full' (for bars)
      thickness: 0.42, // for wave/circle
      trailHeight: 1, // Stereo Tracks peak multiplier; 1 today's height

      /* Bar layout (for broadcast/music video layouts).
         null = old behavior: full width, base on position field
         and height. When the value is given, the bar block moves to a certain part of the dial.
         It sits — in the corner, in the middle, in a thin strip. */
      barSpan: null, // width ratio 0..1
      barCenterX: null, // yatay merkez 0..1
      barHeight: null, // The ratio of the highest bar on the dial is 0..1
      baseline: null, // vertical position of baseline 0..1

      /* Spectral measurement — all bar-based modes read from here.

         Defaults keep the old look (log scale, linear amplitude,
         propagation off); The only thing that has changed is that the bars are now in the same FFT box.
         not sharing. For details see src/shared/spectrum.js. */
      spectrum: {
        scale: 'log', // 'log' | 'linear' | 'mel' | 'bark'
        amplitude: 'linear', // 'linear' | 'db'
        floorDb: -60, // Floor in decibel mode
        tilt: 0, // dB per octave; to remove the treble end
        attack: 0.02, // seconds — rise time constant
        release: 0.16, // seconds — decay time constant
        spread: 0, // neighbor spread 0..0.95
        smooth: 0.25, // neighbor average — smoothes the profile 0..1
      },
    },

    logo: {
      enabled: false,
      source: 'auto', // 'auto' | 'manual' | 'track'
      src: null, // dataURL (one-time import)
      libraryId: '', // library item; file id instead of src
      kind: '', // '' | 'image' | 'gif'
      scale: 0.22, // ratio to short side of screen
      opacity: 1,
      pulse: 0.3, // response to sound (growth)
      x: 0.5,
      y: 0.5, // position ratio (auto average = 0.5, 0.5)
      glow: 0.2,
      cornerRadius: 0, // 0..0.5 of min(logo w,h); 0.5 = circle/oval
      // Play / view / sound opened in the panel when GIF is selected
      speed: 1,
      loop: 'loop', // 'loop' | 'pingpong' | 'once'
      reverse: false,
      smooth: true,
      brightness: 1,
      hue: 0,
      saturate: 1,
      blend: 'normal', // 'normal' | 'screen' | 'add'
      audioSpeed: 0,
      audioBrightness: 0,
      audioOpacity: 0,
      beatFlash: 0,
      audioHue: 0,
      audioBand: 'bass', // 'bass' | 'mid' | 'treble' | 'level'
    },

    /* Floating / picture-in-picture window. The location is in a separate file; here
       player preferences remain. */
    floating: {
      opacity: 1,
      clickThrough: false,
      aspectLock: true,
      locked: false,
    },

    /* Update check (#640): 'off' | 'notify' (default, notify only
       gives) | 'auto'. Single network request to GitHub Releases; ID is not sent. */
    updates: {
      mode: 'notify',
    },

    power: {
      // 0 = sync with screen (one frame per refresh). This is the smoothest result:
      // a limit that is not an exact divisor of the display's refresh rate (such as 60 at 75 Hz)
      // Makes frame intervals unequal.
      fpsCap: 0, // 0(sync with display — default) | 30 | 60 | 120
      renderScale: 1.0, // background resolution scale (0.5..1)
      pauseOnSilence: false,
      hideCursor: true,
      // Always keep the visualization window above other windows.
      // If another application comes to the fore, the window moves itself back to the top.
      alwaysOnTop: false,
      /* Movement/resize lock when leaving full screen with F11. */
      geometryLock: false,
      /* When the visualization window is open, the screen will not go dark and you will not go to sleep.
         (Windows, macOS, Linux). Default ON: show
         It is an error if the output goes dark in the middle; can be closed. */
      keepAwake: true,
      /* Hardware decode media layer videos? Default off
         (software): see src/main/video-decode.js. It is read at the opening. */
      hwVideoDecode: false,

      /* Accident protection. The visualization window crashes unexpectedly when open.
         if it closes (crash, Alt+F4) it will pop back up instantly. Default OFF:
         It's frustrating not being able to close the window when trying it on the desktop. */
      protect: false,
      /* Also prevent shutdown with ESC. It only makes sense when protect is on;
         In this state, the window can only be opened from the panel or Ctrl+Shift+Q (or
         It is closed with Ctrl+Alt+Shift+Q). */
      protectNoEscape: false,
      /* Preventing accidental shutdown. When open and the visualizer is not on any
         If you want to close the application while it is active on the screen, a confirmation window opens. */
      confirmClose: false,
    },

    /* Dynamic/Event Based Color Theme (Windows SMTC only).
       By mixing the colors on the album cover of the track being played or by mixing the colors of the song
       by producing studio-style random/harmonic colors in their transitions
       Automatically updates scene and visualizer colors. */
    dynamicTheme: {
      enabled: false,
      mode: 'artworkOrRandom', // 'artwork' | 'artworkOrRandom' | 'random' | 'energyMood' | 'presetCycle' | 'presetRandom'
      applyToBackground: true,
      applyToVisualizer: true,
    },

    // Windows Dynamic Lighting (LampArray). Default is OFF; compatible device
    // Otherwise, the administrator keeps the panel closed at startup.

    // Additional visual objects/particles. One or more images are uploaded and
    // wanders, scatters, orbits the stage; transparency + audio response set.
    images: {
      enabled: false,
      items: [], // Objects produced with imageItem()
    },

    // ------------------------------------------------------------------
    // Stack of layers.
    //
    // If empty, the list consists of old areas (background / media / images / visualizer /
    // logo) is automatically SYNTHESIS; No changes to v2.0 settings and scenes
    // It gives the same frame without it. As soon as the user adds a layer, this list
    // becomes the sole source of the scene.
    //
    // Note: the glow within each mode remains in place — it
    // part of his own appearance. Bloom at the composition level is a separate
    // is a post-processing effect and is off by default; The two add up.
    // ------------------------------------------------------------------
    layers: [],
    /* Layer stack switch. When off, the list is preserved but the scene
       Synthesized from Background and Visualizer cards — so both
       The simple and layered experience changes with a single setting.

       The default is false NOT null. Panel saved settings
       It opens with deepMerge(defaultConfig(), saved); If this value was false
       Before v3.0.0 it infiltrates every settings file and has a full layer list.
       the user's scene would silently return to background+visualizer.
       When null, stackOn() checks whether the list is full; panel first
       He turns this into a concrete value in the drawing. */
    layerStack: { enabled: null },

    // ------------------------------------------------------------------
    // Post-processing effect chain. To the MERGE output of the layers in order
    // is applied; The turn belongs to the user (whether color is before or after bloom).
    // changes the image on which it is corrected).
    //
    // When the chain is empty, the scene is composited with CSS (the cheapest way). first effect
    // Once attached, the motor engages a single mating surface and the chain
    // It runs on the GPU — so only the user pays the price.
    // { id, type, enabled, params:{}, audio:{param:miktar}, audioBand }
    // ------------------------------------------------------------------
    postfx: [],

    // User color templates (background gradient). It is permanent; can be imported/exported.
    userPresets: [], // { id, name, colors:[5] }

    // Scenes: entire view (background + visualizer + logo + visual objects)
    // named snapshot. It is restored with one click; can be imported/exported.
    // { id, name, createdAt, data: { background, visualizer, logo, images } }
    scenes: [],

    // ------------------------------------------------------------------
    // Broadcast output (OBS/browser source + mobile remote control)
    //
    // The application opens a local HTTP + WebSocket server. Call OBS "Browser
    // The page added as "Source from" uses the SAME engine of the visualizer.
    // operates; audio analysis frames are streamed via WebSocket. so the window
    // There is no need for capture, screen recording or native plugins.
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // Tempo ve otomatik VJ.
    //
    // BPM is estimated by the interval histogram of beats found from the spectral flux
    // (see shared/tempo.js). Auto VJ, measure or scene per second,
    // changes the visualizer or color template; The pass is aligned to the beat.
    // ------------------------------------------------------------------
    // ------------------------------------------------------------------
    // Layer groups and A/B traversal.
    //
    // layerGroups: group name -> { opacity, muted }. Layers in the same group
    // It is dimmed with a single fader.
    //
    // Groups named "A" and "B" special: crossfade.value equal strength between the two
    // transitions with curve — total brightness in the middle in a linear mix
    // would fall.
    // ------------------------------------------------------------------
    layerGroups: {},
    crossfade: { enabled: true, value: 0 },

    // ------------------------------------------------------------------
    // Text and lyrics layer.
    //
    // Font size is the ratio of the SHORT side of the screen: the same scene on a 1080p monitor
    // and so that it looks the same on a 4K projector. Pixel give resolution
    // When it was changed, it would cause the text to disappear.
    // ------------------------------------------------------------------
    text: {
      enabled: false,
      source: 'static', // 'static' | 'lyrics' | 'now'
      field: 'both',    // 'title' | 'artist' | 'both' — area drawn when source === 'now'
      content: 'PHASE',
      /* Template's placeholder (e.g. "ARTIST NAME"): with no track information
         visible and drawn in the interface language. Text written by the user
         not translated; This flag comes from the template alone. */
      placeholder: false,
      font: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
      size: 0.09,       // short side ratio
      weight: 700,
      align: 'center',
      x: 0.5,
      y: 0.5,
      opacity: 1,
      outline: 0.2,
      shadow: 0.4,
      useCustomColor: false,
      color: '#ffffff',
      colorHighlight: '#ffd23f',
      animation: 'fade', // 'none' | 'fade' | 'slideUp' | 'slideLeft' | 'scale'
      animDuration: 0.45,
      audioScale: 0.12,
      audioJitter: 0,
      audioLift: 0.25,
      perCharacter: false,
      marquee: false,
      marqueeSpeed: 0.12,
      /* The line that doesn't fit is clipped into the box and slides back and forth (like the playing song layer). */
      scrollOverflow: true,
      scrollSpeed: 1,
      maxWidth: 0.9,
      karaoke: true,
      offset: 0,        // word sync correction (sec)
      lyricsSource: '', // LRC/SRT file content
      lyricsName: '',
      /* Windows: the library tracks the location of the fragment in the system.
         When closed and outside of Windows, a manually loaded file flows with the screen time. */
      lyricsFollow: false,
      lyricsMatch: 'exact', // 'exact' | 'partial'
      nowPlaying: { title: '', artist: '' },
      nowSource: 'system', // 'system' = read from system | 'manual' = handwritten
      showArtwork: true, // Show album art/artwork in logo overlay when song plays
    },

    // ------------------------------------------------------------------
    // Playing track layer.
    //
    // Retrieves information from the operating system's media session; which player
    // It doesn't matter. The location does not CONSTANTLY arrive — the resource only occasionally
    // is updating — so each incoming sample is an anchor and the value in between is
    // It is calculated locally (see src/shared/nowplaying.js).
    //
    // Font size is applied to the SHORT edge of the screen, as in the text layer.
    // ratio: the same scene looks the same on a 1080p monitor and a 4K projector.
    // ------------------------------------------------------------------
    nowplaying: {
      enabled: true,
      source: 'system',   // 'system' | 'manual'
      showArtwork: true, // logo layer may show track artwork when NP/lyrics active
      /* NP overlay: album cover beside the text block. Default OFF. */
      coverOverlay: false,
      /* auto = Windows media session; manual = image uploaded manually.
         The macOS/Linux panel sets this to manual. */
      coverSource: 'auto',
      coverSize: 0.14, // fraction of display short side (legacy >1 = text-block height)
      coverGap: 0.35,  // gap between cover and text (fraction of cover)
      coverRadius: 0.14, // corner radius 0..0.5 of min(coverW,coverH) (0.5 = circle/oval)
      coverSide: 'auto', // 'auto' (= top) | 'left' | 'right' | 'top'
      /* text = x edge of text (hangs outside the cover); group = x cover
         The edge of the entire group, including the same space at every aspect ratio. */
      anchor: 'text',
      // Template card: placeholder text in panel preview when no part exists
      placeholder: false,
      /* Fit: natural = keep aspect (default); square = legacy stretch-to-square;
         cover = square box + crop-fill; contain = square box + letterbox. */
      coverFit: 'natural', // 'natural' | 'square' | 'cover' | 'contain'
      coverAudioScale: 0, // separate bass pulse for cover (0 = still; text keeps audioScale)
      manual: { title: '', artist: '', album: '' },

      // Visibility: continuous or only when the part changes
      mode: 'always',     // 'always' | 'onChange'
      speed: 'normal',    // 'fast' | 'normal' | 'slow'
      animDuration: null, // null = from speed level
      holdSeconds: null,  // null = from speed level
      animation: 'slideUp', // 'none'|'fade'|'slideUp'|'slideLeft'|'scale'|'typewriter'|'wipe'
      style: 'modern',    // 'modern' | 'og'

      // Which fields are visible (each can be turned off individually)
      show: {
        title: true, artist: true, album: false, appName: false,
        elapsed: true, remaining: false, total: true, bar: true,
      },
      separator: ' — ',
      timeSeparator: ' / ',
      uppercase: null,    // null = from pattern
      oneLine: false,     // combine track and artist in one line

      // settlement
      x: 0.5,
      y: 0.86,
      align: 'center',
      size: 0.042,        // short side ratio
      weight: null,       // null = from pattern
      font: '',           // empty = same font as text layer
      lineGap: 0.32,      // line spacing (ratio to text size)
      opacity: 1,
      maxWidth: 0.8,      // long titles fit within this width
      scrollLongTitles: true,
      scrollSpeed: 1,     // 1 = default tempo; The larger it gets, the faster it scrolls.

      // progress bar
      barWidth: 0.42,
      barHeight: null,    // null = from pattern
      barSegments: null,  // null = from die (OG draws die with splits)
      barRadius: null,
      barBackOpacity: null,
      barGap: 0.5,        // distance between bar and text (ratio to font size)

      // Color
      useCustomColor: false,
      color: '#ffffff',
      colorDim: '#b9b9cc',
      colorBar: '#7c5cff',
      outline: null,      // null = from pattern
      shadow: null,
      audioScale: 0.04,   // light pulse to sound
    },

    // ------------------------------------------------------------------
    // Live recording.
    //
    // Different from offline exporter: it does not redraw the scene, it
    // captures what is visible. Recording a moment with current live audio input
    // There is no other way.
    // ------------------------------------------------------------------
    recording: {
      format: 'mp4', // 'webm' | 'mp4' | 'gif'
      fps: 60,
      bitrate: 16000000,
      limit: 0, // second; 0 = unlimited
      gifFps: 15,
      gifWidth: 640,
      snapshotScale: 1,
      /* Capture resolution. Recording and snapshot, preview surface
         It is not collected in its own size, but on a fixed canvas of this size:
         The preview panel can change size when redrawn and
         The flow of a canvas changing in size was interrupted. 0 = preview size. */
      captureWidth: 1920,
      captureHeight: 1080,
    },

    // ------------------------------------------------------------------
    // MilkDrop motoru.
    //
    // source: preset text (content of the .milk file). Built in if empty
    // The default preset is used. Equations src/shared/milkdrop.js
    // It is compiled and run by .
    // ------------------------------------------------------------------
    milkdrop: {
      presetId: '',
      name: '',
      source: '',
      autoNext: 0, // 0 = off, >0 = switch to another preset every few seconds
      /* 'sequential' | 'random'. Randomly drawn preset at that moment NEVER
         not selected: "switching" to the same preset changes nothing on the screen and
         the user reads it as a failure, not a transition (shared/milkdrop-cycle.js). */
      autoOrder: 'sequential',
      /* TIMING OF MILKDROP 2 (#568, shared/milkdrop-cycle.js).

         autoNextRand — random numerator (sec) added to the range. next pass
           transition period + interval + 0..after share. MilkDrop's own
           default 16 sec interval + 10 sec interval; here is 0, because the range
           The user who says: "Every 8 seconds" transitions automatically.
           should not disperse.
         hardCut — 'off' | 'md2'. New without interference at sudden increase in sound
           preset The default in MilkDrop is also OFF (plugin.cpp:491).
         hardCutThreshold / hardCutHalfLife — MilkDrop
           fHardCutLoudnessThresh (2.5) and fHardCutHalflife (60). */
      autoNextRand: 0,
      /* RANGE UNIT (#571). 'seconds' | 'bars'. Size range
         autoNextBars returns (0 = off); tempo visualizer itself
         is predicted from your voice, its lock is Auto VJ's BPM lock. Unit
         Two separate fields so that changing it does not turn "8 seconds" into "8 measures".
         Part of range view: separate block like lock and points
         not, it belongs to this block recorded along with the scene. */
      autoNextUnit: 'seconds',
      autoNextBars: 8,
      /* WHEN THE TRACK CHANGE (#582): Now Plays when it sees a new track
         next preset (according to autoOrder). Timer independent; lock
         It stops this too. */
      trackAdvance: false,
      /* POOL (#576): auto pass (timer, hard pass, track
         change) chooses only from these. 'all' | 'favorites' | 'tag'
         (+autoTag). Manually ◀/▶/🎲 and selection from the list goes to all presets.
         It is recorded by scene: one scene is labeled "calm", the other
         can go through favorites. The favorites and tags themselves are below,
         In `milkdropLibrary`. */
      autoFrom: 'all',
      autoTag: '',
      hardCut: 'off',
      hardCutThreshold: 2.5,
      hardCutHalfLife: 60,
      /* SELECTION BY SCORE (#569) — random order weighted by score;
         The default is on in MilkDrop (plugin.cpp:509). The points themselves
         below, in `milkdropLibrary`. */
      useRatings: true,
      /* Warp network frequency. MilkDrop's default is 32x24, "high quality"
         setting 48x36. When the network is sparse, distortion is linear between nodes.
         it fills with interpolation and appears cornered in meandering warps;
         The cost is as per_pixel increases by the number of nodes, i.e. 96x72 ag
         Nine times the equation 32x24 adds up. */
      mesh: 64,
      /* Internal resolution multiplier. 1 = canvas size. above 1 first big
         It is rendered and written on the canvas by making it smaller: edges and thin shapes.
         It becomes evident on 1440p/4K screens. The cost is the SQUARE of the multiplier.
         The upper limit is maxSize. */
      renderScale: 1,
      /* Preset delay time (seconds). 0 = hard cut.

         1.7 MilkDrop's own default (`fBlendTimeUser`; self
         (uses 2.7 while passing). The transition is now MilkDrop's dual pipeline:
         The old preset is not a frozen square, it has its own equations and
         continues to run with its shaders and two network nodes
         It interferes. The reason why the default is off is because the freeze frame is long.
         It was obvious in transitions; That reason is gone. */
      blendTime: 1.7,
      /* SCRATCH SCRATCH. Waves are monolithic with `LINE_STRIP`
         it was scratching and looked jagged; the engine shifted this
         He was thickening it with copies, which does not smooth the edge.

           'smooth' — anti-aliased band, retaining the light left by the OLD ROAD
                        protects (measured: within ±12%). Default.
           'thin' — anti-aliasing but actual thickness; light protection
                        No, presets carrying waves are finalized.
           'milkdrop' — MilkDrop's own slide thickening. */
      lineStyle: 'smooth',
      /* FLAS LIMITED. It stops flashing which poses a risk of seizure.
         Measure WCAG 2.3.1 definition of "general flash": relative brightness
         Greater than 0.10 and more than three changes per second.
         DEFAULT ON, because we measured: 90% of threshold in 70 presets
         It remains under it and is not affected at all; Only WCAG is activated
         What is considered risky is at 7.1%. The closed state gives the raw image. */
      flashLimit: true,
      /* MilkDrop TEXTURE PACK folder (`sampler_worms`, `sampler_clouds`
         images searched with names such as).

         If left blank, when the preset requests its own texture, a noise will be heard instead.
         connecting — i.e. old behavior. Measured: Presets in the corpus
         16.9% want at least one user texture, 66 separate names. Preset
         Their packages DO NOT bring these images; in the user's MilkDrop installation.
         It should show the `textures` folder. */
      textureDir: '',
      /* "MilkDrop compatible" switch. ON (default) measurable compliance
         running with corrected values: noise textures
         mesh scales, true 3D volume noise, MilkDrop's roam
         frequencies, `hue_shader` and blurring that vary across the screen.
         It will measure correctly.

         OFF returns the previous approximate values ​​of the engine. key
         it only changes the VALUES, not the structure: same shader,
         Same tissues, same units. So one code path and one test
         surface remains — two separate pipelines double the maintenance cost
         they would fold. */
      accurate: true,
      /* FORMAT (#567): 'auto' | 'md2' | 'md3'. MilkDrop 3 rules 16 waves
         and shape slot and mean q1–q64; MilkDrop 2 four slots each and q1–q32.
         It automatically examines each preset as it is loaded and MilkDrop 3
         If it uses the extension, it reads with its rules. separate from harmony
         axis: alignment MilkDrop's values, format which MilkDrop's file
         chooses its rules. */
      format: 'auto',
    },

    /* MILKDROP LIBRARY AND LIVE CONTROL — DOES NOT BELONG ON STAGE.

       Scene recording preserves and restores the ENTIRE `milkdrop` block,
       template also reverts it to default (admin.js applyScene,
       control.js nextScene, templates.js apply). If the points stopped there
       cut to an old scene, have Auto VJ shoot a scene, or have a
       Trying the template would delete all the points the user had given; lock and
       “cut now” would also come and go with the scene. These two blocks are
       not on the lists.

       milkdropLibrary.ratings (#569) — user-rated ratings only,
         identity → 0..5. Unallocated points are in the preset's own file.
         It comes from fRating (otherwise it's 3). It is not written to the preset register: not every register
         It republishes the entire list with its sources to all windows.
       milkdropLibrary.favorites (#576) — identity → true.
       milkdropLibrary.tags (#576) — identity → tag array (up to 16, each
         one up to 32 characters; shared/milkdrop-library.js). With points
         is exported together with the package, it has a new ID on import.
         endures.
       milkdropControl.locked (#568) — lock: auto switch and hard switch
         stops, manual selection works.
       milkdropControl.cutTo (#570) — “cut now”: this is the manually selected preset
         The ID is uploaded without interference. The panel clears with every selection.
       milkdropControl.independent (#585) — “each screen selects itself”. when off
         (default) selects first visualizer window, other windows,
         Spout/Syphon and web out follow.
       milkdropControl.spriteFile (#577) — MilkDrop's sprite file
         (`milk_img.ini`). The medium of the show: it should not change with the scene.
       milkdropControl.reduceMotion (#581) — 'system'
         watch "reduce motion" setting) | 'ten' | 'off'. Flash while reducing
         limiter stays open, no hard transitions, transitions are long. */
    milkdropLibrary: {
      ratings: {},
      favorites: {},
      tags: {},
      /* Textures of imported packages (#574) are placed in the application's folder.
         being copied; each import increments this counter and the engines
         He wants his list again. */
      textureRev: 0,
    },
    milkdropControl: {
      locked: false,
      cutTo: '',
      independent: false,
      spriteFile: '',
      reduceMotion: 'system',
      // Let the package's category folder be the label on import (#574, #576)
      importFolderTags: true,
    },

    // ------------------------------------------------------------------
    // Projection mapping.
    //
    // To snap the image to a flat non-rectangular surface: corner
    // smoothing (homography), mesh warping, cropping, edge blending, per-screen
    // color correction, mask and alignment patterns.
    //
    // outputs: display ID -> output description (see src/shared/warp.js
    // defaultOutput). If left blank, mapping is skipped entirely and
    // There is no measurable cost.
    // ------------------------------------------------------------------
    mapping: {
      enabled: false,
      outputs: {},
    },

    // ------------------------------------------------------------------
    // Pixel aspect ratio correction ("kurtosis").
    //
    // For panels whose physical shape does not match the declared resolution:
    // Circle ellipse on a stage screen that feeds 1920x1080 but is actually 3:1,
    // The logo and text appear flat. The fix is to change the scene to the REAL shape of the panel.
    // draws on a canvas and squeezes it into a frame; No clipping and tape and single
    // Adjust the background, visualizer, logo and text all at once.
    //
    // Same format as mapping: description per screen ID,
    // 'default' for all. Math is at src/shared/aspect.js.
    // ------------------------------------------------------------------
    aspect: {
      enabled: false,
      outputs: {},
    },

    // ------------------------------------------------------------------
    // Scene transitions.
    //
    // Changing scenes used to be a hard cut. Transition only STAGE
    // Triggered when changes (mode, background, preset, palette or layer)
    // structure); moving a slider does not start a transition — otherwise the panel
    // would become unusable.
    // ------------------------------------------------------------------
    transition: {
      enabled: true,
      type: 'crossfade',
      duration: 0.7,
      unit: 'seconds', // 'seconds' | 'beats'
      ease: 'smooth',
      params: {},
      blackoutType: 'crossfade', // 'crossfade' | 'cut' | 'dissolve'
      blackoutDuration: 0.4,
    },

    // ------------------------------------------------------------------
    // Modulation matrix.
    //
    // Play any source (audio track, LFO, envelope, macro, random, tempo)
    // binds to any numeric setting. The engine is in src/shared/modulation.js;
    // Only user-installed redirects are stored here.
    //
    // Redirect fields:
    // source — source ID (SVModulation.catalog())
    // target — dotted configuration path, e.g. 'postfx.0.params.strength'
    // min/max — range over which the target will be swept
    //   mode    — 'set' | 'add' | 'mul'
    //   curve   — 'linear' | 'exp' | 'exp3' | 'log' | 'scurve' | 'ease' | 'abs'
    // amount — effect amount (0..1)
    // smooth — smoothing in seconds
    // steps — Steps the value if greater than 1
    // ------------------------------------------------------------------
    modulation: {
      enabled: true,
      routes: [],
      bpm: 0, // 0 = tempo motorundan al
      timeRate: 0.1,
      lfos: [
        { shape: 'sine', rate: 0.25, sync: false, division: '1/1', phase: 0, width: 0.25, bipolar: false },
        { shape: 'triangle', rate: 0.5, sync: false, division: '1/2', phase: 0, width: 0.25, bipolar: false },
        { shape: 'sawUp', rate: 1, sync: false, division: '1/4', phase: 0, width: 0.25, bipolar: false },
        { shape: 'smoothRandom', rate: 0.6, sync: false, division: '1/4', phase: 0, width: 0.25, bipolar: false },
      ],
      envelopes: [
        { band: 'bass', attack: 0.02, release: 0.3 },
        { band: 'treble', attack: 0.01, release: 0.15 },
      ],
      /* Names start blank. A name is the VALUE stored in the configuration, interface
         not the text; Typing Turkish into a message that cannot be translated in the English interface
         He would leave a line. The panel shows the empty name with a translated placeholder. */
      macros: [
        { name: '', value: 0 }, { name: '', value: 0 },
        { name: '', value: 0 }, { name: '', value: 0 },
        { name: '', value: 0 }, { name: '', value: 0 },
        { name: '', value: 0 }, { name: '', value: 0 },
      ],
      random: { rate: 1, sync: false, division: '1/1' },
    },

    /* ------------------------------------------------------------------
       Timeline (show). DOES NOT BELONG TO THE SCENE: in SCENE_KEYS
       is not included because implementing one scene would erase the entire show.
       The only source of time is the second; from the measure/beat tempo map
       is derived (see shared/timeline.js).
       ------------------------------------------------------------------ */
    timeline: {
      enabled: false,
      /* The playhead lives in the panel and controls all visualizer windows.
         reads the same value; If each window kept its own clock, the screens
         A slip was visible between them. */
      tempo: [{ t: 0, bpm: 120, beatsPerBar: 4 }],
      tracks: [],
      markers: [],
      loop: { enabled: false, start: 0, end: 0 },
      snap: 'bar', // off | bar | beat | half | quarter | frame
      fps: 60, // for frame capture only
      /* View state: zoom pixels per second. */
      zoom: 60,
      scroll: 0,
      ruler: 'both', // time | bars | both
      followPlayhead: true,
      // Strip height, pixel (28..120); maximized to make room in full window
      laneHeight: 40,
    },

    /* ------------------------------------------------------------------
       Clip deck. It uses the SAME time and quantifier as the timeline.
       Empty slots are not stored; If an 8x8 deck contains a single clip, there is only one clip in the file.
       records (see shared/clipdeck.js).
       ------------------------------------------------------------------ */
    clipdeck: {
      enabled: false,
      decks: [{ id: 'deck', name: 'A', rows: 6, cols: 6, slots: [], rowNames: {} }],
      activeDeck: 'deck',
      defaultQuantize: 'bar',
      /* Save fired slots to chart: improvised set editable
         in order to become. Default off — recording stops unexpectedly
         does not add parts to the chart. */
      recording: false,
    },

    autovj: {
      enabled: false,
      /* The default source is NOT SCENES.
         Scenes were the default and the user with no saved scenes —
         i.e. on every new user — Automatic VJ opens, nothing
         He didn't do it and didn't say why. Visualizers are always
         It's full, so it works on the first try. */
      source: 'visualizers', // 'scenes' | 'visualizers' | 'palettes' | 'all'
      unit: 'bars', // 'bars' | 'seconds'
      interval: 8,
      order: 'sequential', // 'sequential' | 'random'
      bpmLock: 0, // 0 = otomatik kestirim
      beatsPerBar: 4,
      /* Items to be circulated. Empty list means "all"; user
         can select specific scenes or several visualizers. */
      picks: { scenes: [], visualizers: [], palettes: [] },
      paletteSource: 'both', // 'both' | 'builtin' | 'user'
      visualizerTargets: 'all', // 'all' | 'first' — how many layers to change
    },

    // ------------------------------------------------------------------
    // Art-Net (DMX over Ethernet) output.
    //
    // Stage colors with the standard protocol of the professional lighting world
    // spreads. Complementary to Windows Dynamic Lighting: o consumer
    // He drives his devices, these stage lights.
    // ------------------------------------------------------------------
    // Spout (Windows) / Syphon (macOS): copy the image to another file on the same machine
    // renders to the application via GPU — Resolume, OBS, TouchDesigner. window
    // No capture, no plugins, no CPU duplication. NOT available on Linux: Spout is a
    // Windows, Syphon is a macOS technology and has no built-in equivalent in Linux.

    // OpenRGB: connects to a separate running server (user installs and
    // Opens it via Settings > General > Enable SDK Server). Windows Dynamic
    // It does not REPLACE Lighting, it is added to it — something that LampArray does not recognize.
    // drives devices and is the only way to RGB on macOS and Linux.
    // Appearance settings (mode, intensity, layout) are COMMON with lighting;
    // If they were separate, two different colors would light up on the same table.


    // ------------------------------------------------------------------
    // OSC output (#437): volumes, beats, tempo and scene/mode
    // exchanges to other software (Resolume, TouchDesigner, light desk).
    // The default is off and the target is this computer. Addresses src/main/osc-out.js.
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // External control surfaces (MIDI/OSC)
    // Mapping: { id, source:'midi'|'osc', channel, cc, address, path, min, max, mode }
    // ------------------------------------------------------------------

    // ------------------------------------------------------------------
    // Media layer: webcam or video file layered into the scene
    // enters; It gets closer according to the sound, its color shifts, it enters the kaleidoscope.
    // ------------------------------------------------------------------
    media: {
      enabled: false,
      source: 'webcam', // 'webcam' | 'file'
      deviceId: '', // empty = default camera
      deviceLabel: '', // The name that appears in the panel. The broadcast layer does not open the camera from the browser.
      file: null, // video file (sv-media address)
      libraryId: '', // library item; the file is under userData/media-library
      fit: 'cover', // 'cover' | 'contain' | 'stretch'
      opacity: 0.85,
      blend: 'normal', // 'normal' | 'screen' | 'add' | 'multiply'
      layer: 'back', // 'back' (behind the image) | 'front'
      loop: true,
      mirror: false,
      kaleido: 0, // 0 = off, 3..12 = number of slices
      hue: 0, // color shift (0..1)
      saturate: 1,
      audioZoom: 0.12, // press -> zoom
      audioOpacity: 0, // bass -> transparency pulse
    },

    // ------------------------------------------------------------------
    // Studio: user-made visualizer/background presets.
    // The preset CONTENT is NOT here, but under userData/presets/*.json:
    // settings file is written to disk with every slider movement, shader
    // Putting the source there would bloat the file unnecessarily. Here only
    // The selection and the parameter values given by the user to that preset are kept.
    // ------------------------------------------------------------------
    custom: {
      visualizerId: null, // preset used when visualizer.type === 'custom'
      backgroundId: null, // preset used when background.type === 'custom'
      params: {}, // { presetId: { paramName: value } }
    },

    // ------------------------------------------------------------------
    // 3B parametrik geometri motoru (visualizer.type === 'geometry').
    // Formulas are in shared/formulas.js; those with closed forms
    // Verified numerically with tests/formulas.test.js.
    // ------------------------------------------------------------------
    geometry: {
      family: 'surface', // 'surface' | 'curve3d' | 'curve2d' | 'attractor'
      formula: 'torus',
      params: {}, // formula's own parameters (defaults if empty)
      render: 'wireframe', // 'surface' | 'wireframe' | 'points'
      resolution: 72, // surface grid/curve resolution
      deform: 0.28, // amount of distortion due to sound
      deformMode: 'normal', // 'normal' | 'radial' | 'vertical' | 'collapse'
      spin: 0.18, // rotation speed on its axis
      tilt: 0.32, // camera tilt
      zoom: 1,
      cameraAudio: 0.12, // press -> camera zoom
      pointSize: 2.5,
      colorMode: 'palette', // 'palette' | 'depth' | 'normal' | 'spectrum'
      alpha: 1,
      attractorPoints: 20000, // number of attractions
      attractorStep: 0.006, // integration step
    },

    // MilkDrop family feedback engine settings
    feedback: {
      zoom: 1.006,
      rotate: 0.0,
      warp: 0.55,
      decay: 0.965,
      dx: 0.0,
      dy: 0.0,
      swirl: 0.35,
      waveMode: 'line', // 'line' | 'circle' | 'dual' | 'spectrum'
      waveAmp: 1.0,
      waveThickness: 1.0,
      echo: 0.0,
      bassZoom: 0.05,
      bassRotate: 0.02,
      sharpen: 0.25,
    },

    // Video export (MP3/audio -> lossless video). Not a screen/audio recording:
    // Each frame is rendered offline and verbatim, with audio copied from the source.
    export: {
      resolution: '1080p', // '720p' | '1080p' | '1440p' | '2160p'
      fps: 60, // 30 | 60
      quality: 'visually-lossless', // 'visually-lossless' | 'high' | 'balanced'
      encoder: 'gpu', // 'gpu' (NVIDIA NVENC, fast) | 'cpu' (libx264, most compatible)
      speed: 'balanced', // 'fast' | 'balanced' | 'quality' — speed/quality balance (preset)
    },

    /* MCP control card. Master stays off. When enabled, the mode is read until the user picks another. */
  };

  // Additional visual object (particle emitter) defaults.
  const IMAGE_DEFAULTS = {
    name: 'Image',
    src: null, // dataURL
    count: 14, // number of copies/particles
    size: 0.07, // short side ratio
    sizeVar: 0.45, // size randomness (0..1)
    opacity: 0.85,
    motion: 'float', // 'static'|'float'|'orbit'|'swirl'|'scatter'|'rise'|'fall'
    speed: 0.5,
    spread: 0.7, // navigation area/orbit radius
    spin: 0.15, // rotation on its own axis
    audioSize: 0.45, // bass -> size pulse
    audioSpeed: 0.35, // level -> movement speed
    audioOpacity: 0.0, // bass -> transparency pulse
    glow: 0.15,
    cornerRadius: 0, // 0..0.5 of min(sprite w,h); 0.5 = circle/oval
    blend: 'normal', // 'normal'|'screen'|'add'
    layer: 'front', // 'front' (in front of the image) | 'behind'
    noOverlap: false, // prevent overlapping
    minDist: 1.1,    // center distance of sprites (size multiplier); 1=margin, >1=gap
  };

  // Generate a new visual object (with unique id + deterministic seed)
  function imageItem(over) {
    const seed = ((Date.now() & 0xffffff) ^ ((Math.random() * 0xffffff) | 0)) >>> 0 || 1;
    return Object.assign({}, IMAGE_DEFAULTS, { id: 'img_' + seed.toString(36), seed }, over || {});
  }

  // Fill missing fields with defaults (for legacy records/import)
  function normalizeImageItem(it) {
    const out = Object.assign({}, IMAGE_DEFAULTS, it || {});
    if (out.seed == null) out.seed = ((Math.random() * 0xffffff) | 0) >>> 0 || 1;
    if (out.id == null) out.id = 'img_' + out.seed.toString(36);
    return out;
  }

  /* Ready-made color templates (background gradient).

     Divided into categories; each template carries five color points and the entire background
     modes, 3D geometry, and Studio shaders (sv_col) the same way
     is used. The 'group' field is only for generating titles in the panel. */
  const GRADIENT_PRESETS = [
    // --- Klasikler ---
    { group: 'Classics', name: 'Aurora', colors: ['#5b4be0', '#3aa6ff', '#37e0c8', '#7be07b', '#d24bff'] },
    { name: 'Sunset', colors: ['#ff5e62', '#ff9966', '#ffcf6b', '#c94b8e', '#5b2c83'] },
    { name: 'Ocean', colors: ['#0f2027', '#1c92d2', '#2af5d4', '#136a8a', '#0b486b'] },
    { name: 'Neon', colors: ['#ff00cc', '#3333ff', '#00ffe0', '#9d00ff', '#ff0066'] },
    { name: 'Forest', colors: ['#0b3d2e', '#1e6f5c', '#56c596', '#a3eb9d', '#0f5132'] },
    { name: 'Lava', colors: ['#1a0000', '#7a0000', '#ff2e00', '#ff8a00', '#ffd000'] },
    { name: 'Pastel', colors: ['#a8e6cf', '#dcedc1', '#ffd3b6', '#ffaaa5', '#d7a6ff'] },
    { name: 'Night', colors: ['#020111', '#191654', '#43377c', '#7b2ff7', '#22264b'] },
    { name: 'Ice', colors: ['#cfefff', '#74c0ff', '#3a7bd5', '#7ee8fa', '#eaf6ff'] },
    { name: 'Single Color', colors: ['#3aa6ff', '#3aa6ff', '#1c4fa0', '#3aa6ff', '#1c4fa0'] },

    // --- Hot ---
    { group: 'Warm', name: 'Desert', colors: ['#3d1a0e', '#8a4b2a', '#d99058', '#f2c98a', '#fff0d1'] },
    { name: 'Autumn', colors: ['#2b1608', '#7a3b12', '#c96a1f', '#e8a33d', '#f5d76e'] },
    { name: 'Dawn', colors: ['#2b1055', '#7597de', '#ff8f70', '#ffc46b', '#fff3b0'] },
    { name: 'Embers', colors: ['#0a0000', '#3d0a00', '#992d00', '#ff6b1a', '#ffb703'] },
    { name: 'Peach', colors: ['#5c2a3a', '#a8556b', '#e8899a', '#ffc2b4', '#ffe8d6'] },
    { name: 'Golden Hour', colors: ['#2e1a05', '#8c5a14', '#d9962b', '#f5c95c', '#fdeaa8'] },
    { name: 'Copper', colors: ['#1f0f08', '#5c2d16', '#a85a2e', '#d98c52', '#f0c39b'] },
    { name: 'Wine', colors: ['#1a0208', '#4d0a1f', '#8c1839', '#c73659', '#e88b9f'] },
    { name: 'Coral', colors: ['#3d0f2b', '#8c1f4d', '#e05263', '#ff8a5c', '#ffd6a5'] },
    { name: 'Spice', colors: ['#2b0f00', '#6b2400', '#b34700', '#e07b1a', '#f2b544'] },

    // --- Cold ---
    { group: 'Cool', name: 'Polar', colors: ['#03111f', '#0a3a5c', '#1e7a99', '#5ec4cc', '#c9f2ee'] },
    { name: 'Deep Sea', colors: ['#00121f', '#012a4a', '#01497c', '#2a6f97', '#61a5c2'] },
    { name: 'Mint', colors: ['#04241c', '#0a4a3a', '#16a085', '#5fdba7', '#c8f7dc'] },
    { name: 'Sky', colors: ['#0b1d33', '#1c4a80', '#3d84c6', '#7fb3e8', '#cfe4f7'] },
    { name: 'Winter Morning', colors: ['#1a2130', '#3b4a63', '#6e88a6', '#a8c0d6', '#e4eef5'] },
    { name: 'Turquoise', colors: ['#02141a', '#04414d', '#0a7c8c', '#26c6c6', '#a8f0ec'] },
    { name: 'Lavender', colors: ['#1a1030', '#3d2a63', '#6b52a3', '#a58fd6', '#dfd4f2'] },
    { name: 'Mist', colors: ['#141a1f', '#2e3a45', '#54666e', '#8fa3a8', '#d1dde0'] },
    { name: 'Northern Light', colors: ['#010b14', '#04304a', '#0e8b7a', '#5ce8a8', '#b6f5d8'] },
    { name: 'Glacier', colors: ['#0a1a26', '#17475c', '#3d87a6', '#82c4d9', '#dff2f7'] },

    // --- Neon ve siber ---
    { group: 'Neon & Cyber', name: 'Cyberpunk', colors: ['#05010f', '#2d0a4e', '#c724b1', '#00f0ff', '#f9f871'] },
    { name: 'Synthwave', colors: ['#0d0221', '#3a015c', '#ff1f8f', '#ff8c42', '#00e5ff'] },
    { name: 'Vapor', colors: ['#1a0b2e', '#7b2ff7', '#ff6ec7', '#00e0d3', '#f9f3ff'] },
    { name: 'Acid', colors: ['#04140a', '#0f4d1a', '#4ade2e', '#b6ff3d', '#f0ffb3'] },
    { name: 'Ultraviolet', colors: ['#0a0018', '#2e0066', '#6f00ff', '#b14aff', '#e9c6ff'] },
    { name: 'Matrix', colors: ['#000600', '#022c02', '#0a8c14', '#2ee62e', '#b3ffb3'] },
    { name: 'Nightclub', colors: ['#12002b', '#5b00b5', '#ff007a', '#00e5ff', '#2b0050'] },
    { name: 'Laser', colors: ['#0a0014', '#4d0080', '#ff0066', '#ffcc00', '#00ffcc'] },
    { name: 'Hologram', colors: ['#0f0f2b', '#2e6ee6', '#4ae8d6', '#c78cff', '#ffe0f5'] },
    { name: 'Circuit', colors: ['#02100e', '#053d33', '#0f9e7a', '#6be0a8', '#d0f5e4'] },

    // --- Dark ---
    { group: 'Dark', name: 'Charcoal', colors: ['#050507', '#141419', '#2b2b33', '#4d4d59', '#8a8a99'] },
    { name: 'Gothic', colors: ['#08040a', '#210d2b', '#45164d', '#7a2e70', '#b05c96'] },
    { name: 'Deep Space', colors: ['#000208', '#050c26', '#0e1d4d', '#1f3b8c', '#4a6bd6'] },
    { name: 'Blood Moon', colors: ['#0a0202', '#2b0505', '#6b0f0f', '#a82626', '#d95c5c'] },
    { name: 'Pitch', colors: ['#020204', '#0a1014', '#14262e', '#26454f', '#3d6b75'] },
    { name: 'Shadow', colors: ['#060409', '#170f1f', '#2e1f3d', '#4d3a63', '#7a648f'] },

    // --- Bright ---
    { group: 'Light', name: 'Paper', colors: ['#f5f0e8', '#e0d6c4', '#c4b49a', '#9e8b70', '#6b5c45'] },
    { name: 'Spring', colors: ['#eaf7d9', '#b8e6a0', '#7dcf7d', '#4aa89e', '#3d7fb5'] },
    { name: 'Candy', colors: ['#fff0f7', '#ffc2e0', '#ff8ac4', '#c78cff', '#8ad4ff'] },
    { name: 'Lemonade', colors: ['#fffbe0', '#fff0a3', '#ffd45c', '#ffab3d', '#ff7a45'] },
    { name: 'Sea Foam', colors: ['#f0fffa', '#c2f5e4', '#8adfd0', '#52bfc4', '#2e88a6'] },
    { name: 'Daylight', colors: ['#e8f4ff', '#b8dcff', '#7ab8f5', '#4a8fd6', '#2b62a3'] },

    // Monochrome color families
    { group: 'Monochrome Families', name: 'Mono Red', colors: ['#1a0000', '#4d0000', '#990000', '#e60000', '#ff8080'] },
    { name: 'Mono Blue', colors: ['#000a1a', '#00234d', '#004799', '#0a7ae6', '#80c4ff'] },
    { name: 'Mono Green', colors: ['#001a08', '#004d19', '#009933', '#1ae65c', '#8fffb8'] },
    { name: 'Mono Purple', colors: ['#0f001a', '#2e004d', '#5c0099', '#9a1ae6', '#d18aff'] },
    { name: 'Mono Orange', colors: ['#1a0800', '#4d1c00', '#993800', '#e65c00', '#ffb380'] },
    { name: 'Grayscale', colors: ['#000000', '#3d3d3d', '#7a7a7a', '#b8b8b8', '#ffffff'] },
  ];

  // Deep merge (fills saved settings with defaults)
  function deepMerge(base, override) {
    if (override == null) return clone(base);
    if (Array.isArray(base)) {
      return Array.isArray(override) ? override.slice() : clone(base);
    }
    if (typeof base === 'object' && base !== null) {
      const out = {};
      for (const k of Object.keys(base)) {
        out[k] = deepMerge(base[k], override ? override[k] : undefined);
      }
      // also keep extra keys in override
      if (override && typeof override === 'object') {
        for (const k of Object.keys(override)) {
          if (!(k in out)) out[k] = override[k];
        }
      }
      // If visualizer.colorMode is not present in old configurations and rainbow is defined, synchronize colorMode to rainbow
      if ('colorMode' in base && 'rainbow' in base) {
        if (override && override.colorMode !== undefined) {
          out.colorMode = override.colorMode;
          if (override.rainbow === undefined) {
            out.rainbow = (override.colorMode === 'rainbow');
          }
        } else if (override && override.colorMode === undefined && override.rainbow !== undefined) {
          out.colorMode = override.rainbow ? 'rainbow' : 'custom';
        }
      }
      return out;
    }
    return override === undefined ? base : override;
  }

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function defaultConfig() {
    return clone(DEFAULT_CONFIG);
  }

  /* Hex -> [r,g,b] 0..1

     Input may not always be valid: colors are from preset files,
     come from templates and old settings files and are missing or corrupt
     It can happen. In such a case, instead of collapsing, white is returned — a
     It is better to draw a square in the wrong color than to not draw a square at all. */
  function hexToRgb01(hex) {
    const raw = String(hex == null ? '' : hex).trim();
    if (raw.startsWith('rgb')) {
      const m = raw.match(/[\d.]+/g);
      if (m && m.length >= 3) {
        return [+m[0] / 255, +m[1] / 255, +m[2] / 255];
      }
    }
    const h = raw.replace(/^#/, '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    if (!/^[0-9a-fA-F]{6}$/.test(full)) return [1, 1, 1];
    const n = parseInt(full, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  /* Resolve the 5-stop palette the background effects actually paint with.
     Admin (stack off) and Layers (stack on) both write background.colorMode;
     renderers must call this instead of reading gradient.colors raw. */
  const BG_RAINBOW_COLORS = ['#ff0040', '#ff8c00', '#ffd400', '#00e676', '#2979ff'];
  function resolveBackgroundColors(cfg) {
    const bg = (cfg && cfg.background) || {};
    const mode = bg.colorMode || 'theme';
    if (mode === 'solid') {
      const c = bg.solidColor || '#08080f';
      return [c, c, c, c, c];
    }
    if (mode === 'rainbow') return BG_RAINBOW_COLORS.slice();
    const cols = (bg.gradient && bg.gradient.colors) || [];
    return cols.length ? cols.slice(0, 5) : ['#5b4be0', '#3aa6ff', '#37e0c8', '#7be07b', '#d24bff'];
  }

  /* Color sampling along ratio (0..1) from 5-point background gradient / color theme */
  function sampleThemeColor(cfg, pos) {
    const list = resolveBackgroundColors(cfg);
    const p = Math.max(0, Math.min(0.9999, ((Number(pos || 0) % 1) + 1) % 1));
    const x = p * (list.length - 1);
    const i = Math.floor(x);
    const f = x - i;
    const a = hexToRgb01(list[i]);
    const b = hexToRgb01(list[Math.min(list.length - 1, i + 1)]);
    const r = Math.round((a[0] + (b[0] - a[0]) * f) * 255);
    const g = Math.round((a[1] + (b[1] - a[1]) * f) * 255);
    const bl = Math.round((a[2] + (b[2] - a[2]) * f) * 255);
    return `rgb(${r},${g},${bl})`;
  }

  function sampleThemeColorRgb(cfg, pos) {
    const list = resolveBackgroundColors(cfg);
    const p = Math.max(0, Math.min(0.9999, ((Number(pos || 0) % 1) + 1) % 1));
    const x = p * (list.length - 1);
    const i = Math.floor(x);
    const f = x - i;
    const a = hexToRgb01(list[i]);
    const b = hexToRgb01(list[Math.min(list.length - 1, i + 1)]);
    return [
      Math.round((a[0] + (b[0] - a[0]) * f) * 255),
      Math.round((a[1] + (b[1] - a[1]) * f) * 255),
      Math.round((a[2] + (b[2] - a[2]) * f) * 255),
    ];
  }

  window.SV = {
    DEFAULT_CONFIG,
    GRADIENT_PRESETS,
    IMAGE_DEFAULTS,
    imageItem,
    normalizeImageItem,
    defaultConfig,
    deepMerge,
    clone,
    hexToRgb01,
    sampleThemeColor,
    sampleThemeColorRgb,
    resolveBackgroundColors,
  };
})();

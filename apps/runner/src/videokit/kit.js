/* KojyAI video kit v2 — built on anime.js 4 (MIT, video/anime.min.js, global `anime`).
 *
 * A video is a web page whose every frame is drawn from the time alone. Rendering
 * calls window.__seek(t) for each frame, so motion is exact (no dropped frames).
 * NEVER animate with setTimeout, requestAnimationFrame, Date.now or CSS transitions.
 *
 *   kit.film({ duration, setup(stage, kit), build(tl, kit, stage), frame(t, kit, stage) })
 *     duration  seconds
 *     setup     once, before frame 1 (fonts are loaded by then): split text, make particles…
 *     build     add anime.js tweens to the paused timeline `tl` (positions in MILLISECONDS:
 *               kit.ms(2.5) = 2500). tl.add(target, {opacity:[0,1], y:[40,0], duration:800, ease:'outExpo'}, kit.ms(1))
 *     frame     optional: anything computed from t (seconds) each frame
 *   Effects below are registered in setup() and are then driven by time automatically.
 *   Units: kit times are SECONDS; anime.js timeline positions/durations are ms.
 */
(() => {
  const A = window.anime;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, p) => a + (b - a) * p;
  const map = (t, t0, t1) => (t1 === t0 ? (t >= t1 ? 1 : 0) : clamp((t - t0) / (t1 - t0)));
  const ease = {
    linear: (p) => p,
    inOut: (p) => (p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
    out: (p) => 1 - Math.pow(1 - p, 3),
    outQuart: (p) => 1 - Math.pow(1 - p, 4),
    outExpo: (p) => (p === 1 ? 1 : 1 - Math.pow(2, -10 * p)),
    in: (p) => p * p * p,
    inExpo: (p) => (p === 0 ? 0 : Math.pow(2, 10 * p - 10)),
    back: (p) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); },
    spring: (p) => (p === 0 || p === 1 ? p : 1 - Math.pow(2, -9 * p) * Math.cos(p * 4 * Math.PI)),
  };
  const E = (e) => (typeof e === 'function' ? e : ease[e] || ease.out);
  /** Eased progress 0..1 of t between t0 and t1 (seconds). */
  const at = (t, t0, t1, e = 'out') => E(e)(map(t, t0, t1));
  /** A value that goes from a to b between t0 and t1. */
  const ramp = (t, t0, t1, a, b, e = 'inOut') => lerp(a, b, at(t, t0, t1, e));
  /** Deterministic pseudo-random 0..1 for (i, seed): the same every render. */
  const rand = (i, seed = 0) => { const x = Math.sin(i * 127.1 + seed * 311.7 + 74.7) * 43758.5453; return x - Math.floor(x); };
  /** Smooth noise -1..1 (for organic wobble): changes slowly with x. */
  const noise = (x, seed = 0) => {
    const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
    return lerp(rand(i, seed), rand(i + 1, seed), u) * 2 - 1;
  };
  const ms = (s) => Math.round(s * 1000);
  const $ = (q) => (typeof q === 'string' ? document.querySelector(q) : q);
  const $$ = (q) => (typeof q === 'string' ? [...document.querySelectorAll(q)] : Array.isArray(q) ? q : [q]);
  const val = (v, t) => (typeof v === 'function' ? v(t) : v);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const W = () => innerWidth, H = () => innerHeight;

  const effects = [];
  /** Register your own per-frame effect: fn(t) is called for every frame. */
  const every = (fn) => { effects.push(fn); return fn; };

  // ── text ───────────────────────────────────────────────────────────────────
  /** Splits an element's text into inline-block spans (chars or words) and returns them. */
  function split(el, by = 'chars') {
    el = $(el); const text = el.textContent; el.textContent = '';
    const parts = by === 'words' ? text.split(/(\s+)/) : [...text];
    return parts.map((p) => {
      if (/^\s+$/.test(p)) { el.appendChild(document.createTextNode(' ')); return null; }
      const sp = document.createElement('span'); sp.className = 'c'; sp.textContent = p; sp.style.display = 'inline-block'; el.appendChild(sp); return sp;
    }).filter(Boolean);
  }
  /** Staggered reveal of split pieces between start and start+dur (seconds): rise, un-blur, fade in. */
  function reveal(pieces, t, start, { step = 0.04, dur = 0.7, rise = 0.5, blur = 8, e = 'outExpo' } = {}) {
    pieces.forEach((el, i) => {
      const p = at(t, start + i * step, start + i * step + dur, e);
      el.style.opacity = p; el.style.transform = `translateY(${(1 - p) * rise}em)`; el.style.filter = blur ? `blur(${(1 - p) * blur}px)` : 'none';
    });
  }
  /** Fade/slide one element in (t0→t1) and optionally out (o0→o1). */
  function show(el, t, t0, t1, o0, o1, { y = 24, scale = 1 } = {}) {
    el = $(el);
    const pin = at(t, t0, t1, 'outExpo'); const pout = o0 == null ? 0 : at(t, o0, o1, 'in');
    const p = pin * (1 - pout);
    el.style.opacity = p; el.style.transform = `translateY(${(1 - pin) * y - pout * y * .5}px) scale(${lerp(scale, 1, pin)})`;
    el.style.visibility = p <= 0.001 ? 'hidden' : 'visible';
  }
  const count = (t, t0, t1, from, to, { decimals = 0, prefix = '', suffix = '' } = {}) =>
    prefix + lerp(from, to, at(t, t0, t1, 'outQuart')).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix;
  const type = (text, t, t0, cps = 22) => text.slice(0, Math.max(0, Math.floor((t - t0) * cps)));

  // ── camera ─────────────────────────────────────────────────────────────────
  /** One-off camera move on an element (call from frame): from/to = {x, y, scale, rotate}. */
  function camera(el, t, t0, t1, from, to, e = 'inOut') {
    el = $(el);
    const p = at(t, t0, t1, e); const v = (k, d) => lerp(from[k] ?? d, to[k] ?? d, p);
    el.style.transform = `translate(${v('x', 0)}px,${v('y', 0)}px) scale(${v('scale', 1)}) rotate(${v('rotate', 0)}deg)`;
  }
  /**
   * Depth: layers move by their depth (0 = far, stays still; 1 = near, moves fully).
   * parallax([{el:'#sky',depth:.1},{el:'#city',depth:.4},{el:'#girl',depth:1}], {from:0,to:3, x:[0,-160], y:[0,0], zoom:[1,1.08]})
   */
  function parallax(layers, { from = 0, to, x = [0, 0], y = [0, 0], zoom = [1, 1], e = 'inOut' }) {
    const list = layers.map((l) => ({ el: $(l.el), depth: l.depth ?? 1 }));
    return every((t) => {
      const p = at(t, from, to ?? from + 1, e);
      for (const { el, depth } of list) {
        if (!el) continue;
        const z = 1 + (lerp(zoom[0], zoom[1], p) - 1) * depth;
        el.style.transform = `translate(${lerp(x[0], x[1], p) * depth}px,${lerp(y[0], y[1], p) * depth}px) scale(${z})`;
      }
    });
  }
  /** Camera shake on an element between from and to (seconds), fading out. Use on the stage or a shot. */
  function shake(el, { from, to, amp = 18, freq = 22, rotate = 1.2, seed = 3 }) {
    el = $(el);
    return every((t) => {
      if (t < from || t > to) { if (el.dataset.kitShake) { el.style.translate = ''; el.style.rotate = ''; delete el.dataset.kitShake; } return; }
      const env = 1 - map(t, from, to); el.dataset.kitShake = '1';
      el.style.translate = `${noise(t * freq, seed) * amp * env}px ${noise(t * freq, seed + 9) * amp * env}px`;
      el.style.rotate = `${noise(t * freq, seed + 17) * rotate * env}deg`;
    });
  }

  // ── shots and transitions ──────────────────────────────────────────────────
  let overlay = null;
  const getOverlay = (stage) => {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:9999;opacity:0;background:#fff';
    (stage || document.body).appendChild(overlay); return overlay;
  };
  /**
   * Shots one after another, each a full-frame element, with transitions between them.
   * shots([{el:'#s1', start:0}, {el:'#s2', start:2, in:'whip', d:.5}, {el:'#s3', start:5, in:'flash'}])
   * in: cut | fade | dip (through black) | flash (through white) | whip (fast pan + blur) | zoom | wipe
   * d = transition length in seconds (centred on start). Shot transforms are on the shot element:
   * put camera moves/parallax on elements INSIDE the shot.
   */
  function shots(list, stage) {
    const S = list.map((s) => ({ el: $(s.el), start: s.start, type: s.in || 'cut', d: s.in === 'cut' || !s.in ? 0 : (s.d ?? (s.in === 'whip' ? 0.45 : s.in === 'flash' ? 0.5 : 0.6)) }));
    for (const s of S) if (s.el) { s.el.style.position = s.el.style.position || 'absolute'; if (!s.el.style.inset) s.el.style.inset = '0'; }
    const ov = getOverlay(stage);
    return every((t) => {
      let flash = 0, flashColor = '#fff';
      S.forEach((s, i) => {
        if (!s.el) return;
        const next = S[i + 1];
        let opacity = 1, tf = '', filter = '', clip = '', z = i;
        const inWin = i === 0 ? null : [s.start - s.d / 2, s.start + s.d / 2];
        const outWin = next ? [next.start - next.d / 2, next.start + next.d / 2] : null;
        const before = inWin ? t < inWin[0] : false;
        const after = outWin ? t > outWin[1] : false;
        if (before || after) { s.el.style.visibility = 'hidden'; s.el.style.opacity = 0; return; }
        if (inWin && t <= inWin[1] && s.d > 0) { // coming in
          const q = at(t, inWin[0], inWin[1], 'inOut');
          ({ opacity, tf, filter, clip, z } = look(s.type, q, true, i));
          if (s.type === 'flash' || s.type === 'dip') { flash = Math.max(flash, 1 - Math.abs(2 * q - 1)); flashColor = s.type === 'dip' ? '#000' : '#fff'; }
        } else if (inWin && s.d === 0 && t < s.start) { opacity = 0; }
        if (outWin && t >= outWin[0] && next.d > 0) { // going out
          const q = at(t, outWin[0], outWin[1], 'inOut');
          const o = look(next.type, q, false, i); opacity *= o.opacity; tf += o.tf; filter += o.filter;
        } else if (outWin && next.d === 0 && t >= next.start) { opacity = 0; }
        s.el.style.visibility = opacity <= 0.001 ? 'hidden' : 'visible';
        s.el.style.opacity = opacity; s.el.style.transform = tf; s.el.style.filter = filter; s.el.style.clipPath = clip; s.el.style.zIndex = z;
      });
      if (flash > 0 && flash >= (Number(ov.style.opacity) || 0)) { ov.style.background = flashColor; ov.style.opacity = flash; }
    });
  }
  function look(type, q, incoming, i) {
    const w = W();
    const r = { opacity: 1, tf: '', filter: '', clip: '', z: i };
    switch (type) {
      case 'fade': if (incoming) { r.opacity = q; r.z = i + 100; } break;
      case 'dip': case 'flash': r.opacity = incoming ? (q >= 0.5 ? 1 : 0) : (q < 0.5 ? 1 : 0); break;
      case 'whip': r.tf = incoming ? `translateX(${(1 - q) * w * 0.7}px)` : `translateX(${-q * w * 0.7}px)`; r.filter = `blur(${(incoming ? 1 - q : q) * 28}px)`; break;
      case 'zoom': if (incoming) { r.opacity = q; r.tf = `scale(${0.85 + 0.15 * q})`; r.z = i + 100; } else { r.opacity = 1 - q; r.tf = `scale(${1 + q * 0.35})`; } break;
      case 'wipe': if (incoming) { r.clip = `inset(0 0 0 ${(1 - q) * 100}%)`; r.z = i + 100; } break;
    }
    return r;
  }
  /** A full-frame flash (white or any colour) peaking at `at` seconds. */
  function flash(atT, { d = 0.35, color = '#fff', max = 1 } = {}, stage) {
    const ov = getOverlay(stage);
    return every((t) => {
      const p = 1 - Math.abs(map(t, atT - d / 2, atT + d / 2) * 2 - 1);
      if (t >= atT - d / 2 && t <= atT + d / 2) { ov.style.background = color; ov.style.opacity = Math.max(Number(ov.style.opacity) || 0, p * max); }
    });
  }

  // ── nature, cloth and hair ─────────────────────────────────────────────────
  /**
   * A cloth/hair/flag strip that BENDS with a travelling wave (scarf, hair lock, cape, ribbon, flag).
   * Give it an SVG <path> (its fill/stroke are kept); kit redraws its d each frame.
   * ribbon('#scarf', {x:640, y:300, length:260, width:34, angle:180, wind:(t)=>kit.ramp(t,2,5,.3,1)})
   *   x,y anchor (in the svg's units) · angle: direction it trails (0 right, 90 down, 180 left)
   *   wind 0..1 (number or function of t): 0 hangs down (droop), 1 streams out at `angle`
   *   amp: wave size at the tip (deg) · speed: waves per second · waves along the strip · taper 0..1
   */
  function ribbon(pathEl, { x, y, length = 200, width = 30, angle = 180, wind = 1, droop = 70, amp = 28, speed = 1.6, waves = 1.3, taper = 0.6, segments = 28, seed = 1 }) {
    const el = $(pathEl);
    const toDown = ((90 - angle + 540) % 360) - 180; // signed turn from `angle` to straight down
    return every((t) => {
      const w = clamp(val(wind, t));
      const gust = 1 + noise(t * 0.8, seed) * 0.25;
      const pts = []; let px = x, py = y; const seg = length / segments;
      for (let i = 0; i <= segments; i++) {
        const s = i / segments;
        const heading = angle + toDown * (1 - w) * Math.min(1, droop / 90) * Math.pow(s, 0.8)
          + amp * (0.25 + 0.75 * w) * gust * Math.pow(s, 1.2) * Math.sin(2 * Math.PI * (speed * (0.5 + w) * t - waves * s) + seed);
        if (i > 0) { const a = heading * Math.PI / 180; px += Math.cos(a) * seg; py += Math.sin(a) * seg; }
        const hw = (width / 2) * (1 - taper * s);
        pts.push({ x: px, y: py, a: heading * Math.PI / 180, hw });
      }
      const L = pts.map((p) => [p.x + Math.cos(p.a - Math.PI / 2) * p.hw, p.y + Math.sin(p.a - Math.PI / 2) * p.hw]);
      const R = pts.map((p) => [p.x + Math.cos(p.a + Math.PI / 2) * p.hw, p.y + Math.sin(p.a + Math.PI / 2) * p.hw]).reverse();
      const smooth = (P) => P.slice(1).map((p, i) => { const q = P[i]; return `Q${q[0].toFixed(1)},${q[1].toFixed(1)} ${((q[0] + p[0]) / 2).toFixed(1)},${((q[1] + p[1]) / 2).toFixed(1)}`; }).join(' ');
      el.setAttribute('d', `M${L[0][0].toFixed(1)},${L[0][1].toFixed(1)} ${smooth(L)} L${R[0][0].toFixed(1)},${R[0][1].toFixed(1)} ${smooth(R)} Z`);
    });
  }
  /** Gentle organic sway (trees, grass, hanging signs, a character's idle breathing): rotates around transform-origin. */
  function sway(targets, { amp = 3, speed = 0.4, seed = 0, y = 0 } = {}) {
    const els = $$(targets);
    return every((t) => els.forEach((el, i) => {
      el.style.rotate = `${noise(t * speed * 2 + i * 3.1, seed + i) * amp}deg`;
      if (y) el.style.translate = `0 ${noise(t * speed + i, seed + 40 + i) * y}px`;
    }));
  }
  /**
   * Particles drawn from time: petals | snow | sparks | dust | rain | bubbles | stars | embers.
   * particles('#fx', {kind:'petals', count:40, wind:120, from:0, to:8, color:'#ffc2d9', size:[10,22]})
   * wind: px per second sideways (number or function of t). The container should be full-frame.
   */
  function particles(container, { kind = 'dust', count = 40, wind = 0, fall, from = 0, to = 1e9, color, size, seed = 7, opacity = 1 } = {}) {
    const box = $(container);
    const K = {
      petals: { color: '#ffc2d9', size: [10, 22], fall: 70, shape: 'petal' },
      snow: { color: '#ffffff', size: [3, 9], fall: 60, shape: 'dot' },
      sparks: { color: '#ffd27a', size: [2, 5], fall: -120, shape: 'dot', glow: 1 },
      embers: { color: '#ff7a3c', size: [2, 6], fall: -60, shape: 'dot', glow: 1 },
      dust: { color: '#ffffff', size: [1.5, 4], fall: 8, shape: 'dot' },
      rain: { color: '#bcd7ff', size: [1, 2], fall: 900, shape: 'streak' },
      bubbles: { color: '#bfefff', size: [6, 18], fall: -50, shape: 'ring' },
      stars: { color: '#ffffff', size: [1.5, 4], fall: 0, shape: 'star', twinkle: 1 },
    }[kind] || {};
    const col = color || K.color, sz = size || K.size || [2, 6], vy = fall ?? K.fall ?? 0;
    const items = [];
    for (let i = 0; i < count; i++) {
      const el = document.createElement('div');
      const s = lerp(sz[0], sz[1], rand(i, seed));
      el.style.cssText = `position:absolute;left:0;top:0;pointer-events:none;will-change:transform;width:${s}px;height:${s}px;background:${col}`;
      if (K.shape === 'petal') { el.style.borderRadius = '80% 0 80% 0'; el.style.height = `${s * 0.7}px`; el.style.background = `linear-gradient(135deg, ${col}, color-mix(in oklab, ${col} 70%, #ff6fa5))`; }
      else if (K.shape === 'streak') { el.style.height = `${s * 18}px`; el.style.opacity = .6; }
      else if (K.shape === 'ring') { el.style.background = 'transparent'; el.style.border = `1.5px solid ${col}`; el.style.borderRadius = '50%'; }
      else { el.style.borderRadius = '50%'; }
      if (K.glow) el.style.boxShadow = `0 0 ${s * 3}px ${col}`;
      box.appendChild(el); items.push({ el, s, i });
    }
    return every((t) => {
      const on = t >= from && t <= to;
      const vis = on ? Math.min(1, (t - from) / 0.4, (to - t) / 0.4) * opacity : 0;
      const tt = t - from, w = W(), h = H(), span = w + 200, spanY = h + 200;
      for (const { el, s, i } of items) {
        if (!vis) { el.style.opacity = 0; continue; }
        const r1 = rand(i, seed + 1), r2 = rand(i, seed + 2), r3 = rand(i, seed + 3);
        const speed = 0.6 + r3 * 0.8;
        const drift = typeof wind === 'function' ? wind(t) * tt : wind * tt;
        let xx = r1 * span + drift * speed + noise(tt * 0.6 + i, seed) * 40;
        let yy = r2 * spanY + vy * speed * tt + noise(tt * 0.5 + i * 2, seed + 5) * 30;
        xx = ((xx % span) + span) % span - 100; yy = ((yy % spanY) + spanY) % spanY - 100;
        let tf = `translate(${xx.toFixed(1)}px,${yy.toFixed(1)}px)`;
        if (K.shape === 'petal') tf += ` rotate(${(tt * (60 + r1 * 120) + r2 * 360).toFixed(1)}deg) rotateY(${(tt * (140 + r3 * 200)).toFixed(0)}deg)`;
        if (K.shape === 'streak') tf += ' rotate(12deg)';
        el.style.transform = tf;
        el.style.opacity = (K.twinkle ? 0.4 + 0.6 * Math.abs(Math.sin(tt * (2 + r1 * 3) + i)) : 1) * vis * (K.shape === 'streak' ? .6 : 1);
      }
    });
  }
  /** Anime speed lines bursting toward a centre point, flickering on 12 fps ("on twos"). */
  function speedLines(container, { from, to, count = 70, color = '#ffffff', cx = 0.5, cy = 0.5, hole = 0.22, thickness = [2, 9], opacity = 0.85 } = {}) {
    const box = $(container);
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none');
    box.appendChild(svg);
    let last = -1;
    return every((t) => {
      const on = t >= from && t <= to;
      svg.style.opacity = on ? Math.min(1, (t - from) / 0.08, (to - t) / 0.12) * opacity : 0;
      const f = Math.floor(t * 12);
      if (!on || f === last) return; last = f;
      const w = W(), h = H(), X = cx * w, Y = cy * h, R = Math.hypot(w, h), r0 = hole * Math.min(w, h);
      let d = '';
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + (rand(i, f) - 0.5) * 0.12;
        const inner = r0 * (0.8 + rand(i, f + 1) * 0.9), th = lerp(thickness[0], thickness[1], rand(i, f + 2)) / 2;
        const ox = Math.cos(a + Math.PI / 2) * th, oy = Math.sin(a + Math.PI / 2) * th;
        const ex = X + Math.cos(a) * R, ey = Y + Math.sin(a) * R, ix = X + Math.cos(a) * inner, iy = Y + Math.sin(a) * inner;
        d += `M${(ex + ox).toFixed(0)},${(ey + oy).toFixed(0)}L${ix.toFixed(0)},${iy.toFixed(0)}L${(ex - ox).toFixed(0)},${(ey - oy).toFixed(0)}Z`;
      }
      svg.innerHTML = `<path d="${d}" fill="${color}"/>`;
    });
  }
  /** A soft light that pulses/flickers (sunset glow, magic aura): changes the element's opacity and scale. */
  function glow(targets, { base = 0.8, amp = 0.2, speed = 1.5, scale = 0.04, seed = 11 } = {}) {
    const els = $$(targets);
    return every((t) => els.forEach((el, i) => {
      const n = noise(t * speed + i * 5, seed + i);
      el.style.opacity = clamp(base + n * amp); el.style.scale = 1 + n * scale;
    }));
  }

  // ── the film ───────────────────────────────────────────────────────────────
  function film({ duration, setup, build, frame }) {
    const stage = $('#stage') || document.body;
    const tl = A ? A.createTimeline({ autoplay: false, defaults: { ease: 'outExpo', duration: 700 } }) : null;
    const kit = window.kit;
    const ready = (async () => {
      if (document.fonts) await document.fonts.ready;
      if (setup) await setup(stage, kit);
      if (build) { if (!tl) throw new Error('anime.js is missing: video/anime.min.js must load before kit.js'); build(tl, kit, stage); }
    })();
    const draw = (t) => {
      if (tl) tl.seek(Math.min(ms(t), Math.max(0, tl.duration)));
      if (overlay) overlay.style.opacity = 0;
      for (const fx of effects) fx(t);
      if (frame) frame(t, kit, stage);
    };
    window.__duration = duration;
    window.__ready = ready;
    window.__seek = async (t) => { await ready; draw(t); };
    ready.then(() => draw(0), (e) => { console.error(e); });
    return { tl, stage };
  }
  /** The v1 API (update(t) only), still supported. */
  function run({ duration, setup, update }) {
    return film({ duration, setup, frame: (t, k, stage) => update(t, k, stage) });
  }

  window.kit = {
    film, run, ms, every,
    clamp, lerp, map, ease, at, ramp, rand, noise,
    split, reveal, show, count, type,
    camera, parallax, shake, shots, flash,
    ribbon, sway, particles, speedLines, glow,
    get W() { return W(); }, get H() { return H(); },
  };
})();

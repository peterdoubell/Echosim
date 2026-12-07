// verify-imaging.mjs — B-mode image-physics audit (review 13, render group).
//
// Renders the real EchoView pipeline headless (tools/bmode.mjs) and measures
// properties of the IMAGE: how speckle behaves from frame to frame (carried by
// moving tissue, fixed in stationary tissue, re-drawn in blood), what the render
// costs per stage and where the Auto sampler settles, how laminar colour aliases,
// near-field clutter in fundamental and harmonic imaging, the shape of the pleural
// line, and the apical drop-out of the fossa ovalis.
//
// Usage: node tools/verify-imaging.mjs [--verbose] [--only <section,...>]
//        (exit 0 = every row passes; KNOWN-FAIL rows are printed but not counted)
import { renderBmode, renderDoppler, stablePath } from './bmode.mjs';
import { TISSUE, classify, geometryAt } from '../js/cardiac-model.js';
import { TTE_VIEWS, EXTRA_VIEWS, TEE_VIEWS, sectorHalfOf } from '../js/views.js';

const VERBOSE = process.argv.includes('--verbose');
const oi = process.argv.indexOf('--only');
const ONLY = oi > 0 ? new Set(process.argv[oi + 1].split(',')) : null;
const want = (s) => !ONLY || ONLY.has(s);

const rows = [];
let KNOWN = false;
function check(group, name, val, range, unit = '', note = '') {
  const ok = val != null && Number.isFinite(val) && val >= range[0] && val <= range[1];
  rows.push({ known: KNOWN, group, name, val, range, unit, ok, note });
  if (VERBOSE) console.log(`  ${ok ? 'PASS' : 'FAIL'} ${group}: ${name} = ${val} ${note}`);
  return ok;
}
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const medOf = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const snap = (R) => ({ spk: Float32Array.from(R.spk), grey: Float32Array.from(R.grey), kind: Uint8Array.from(R.kind),
  mask: Uint8Array.from(R.mask), depth: Float32Array.from(R.depth), SW: R.SW, SH: R.SH, ppc: R.pxPerCm });
const nearField = (v) => (v === 'SUBCOSTAL' ? 1.6 : /^A\dC$/.test(v) ? 1.4 : TEE_VIEWS[v] ? 0.3 : 2.0);

// ============================================================================
// 1. Speckle from frame to frame (WI27, PHY-1)
// ============================================================================
// Normalised cross-correlation of the post-PSF speckle envelope in square patches
// that lie wholly in one population, between two renders 0.04 of a cycle (33 ms at
// 72 bpm) apart: at zero shift, and at the best integer shift within +-SR px (the
// myocardium moves up to ~3 mm, 7 px, between such frames at the base in systole).
function ncc(fa, fb, W, cx, cy, dx, dy, h) {
  let ma = 0, mb = 0, n = 0;
  for (let y = -h; y <= h; y++) for (let x = -h; x <= h; x++) { ma += fa[(cy + y) * W + cx + x]; mb += fb[(cy + y + dy) * W + cx + x + dx]; n++; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let y = -h; y <= h; y++) for (let x = -h; x <= h; x++) {
    const a = fa[(cy + y) * W + cx + x] - ma, b = fb[(cy + y + dy) * W + cx + x + dx] - mb;
    sab += a * b; saa += a * a; sbb += b * b;
  }
  return sab / Math.sqrt(saa * sbb + 1e-12);
}
function bestNcc(fa, fb, W, H, cx, cy, h, sr) {
  let m = -1;
  for (let dy = -sr; dy <= sr; dy++) for (let dx = -sr; dx <= sr; dx++) {
    if (cy + dy - h < 0 || cy + dy + h >= H || cx + dx - h < 0 || cx + dx + h >= W) continue;
    const v = ncc(fa, fb, W, cx, cy, dx, dy, h); if (v > m) m = v;
  }
  return m;
}
function patches(A, B, sel, h, max = 40) {
  const W = A.SW, H = A.SH, out = [];
  for (let y = h + 10; y < H - h - 10; y += 4) for (let x = h + 10; x < W - h - 10; x += 4) {
    let ok = true;
    for (let yy = -h; yy <= h && ok; yy++) for (let xx = -h; xx <= h; xx++) {
      const q = (y + yy) * W + x + xx;
      if (!A.mask[q] || !B.mask[q] || !sel(q)) { ok = false; break; }
    }
    if (ok) out.push([x, y]);
  }
  const k = Math.max(1, Math.floor(out.length / max));
  return out.filter((_, i) => i % k === 0).slice(0, max);
}
const STATIC_K = new Set([TISSUE.OUTSIDE, TISSUE.LUNG, TISSUE.LIVER]);
if (want('speckle')) {
  const g = 'Speckle (WI27)';
  for (const [view, pa, pb, myo] of [['PLAX', 0.20, 0.24, true], ['PLAX', 0.70, 0.74, true], ['A4C', 0.20, 0.24, true], ['A4C', 0.70, 0.74, true], ['PSAX', 0.20, 0.24, false]]) {
    const A = snap(renderBmode(view, pa, {}, 1, 7));
    const C = snap(renderBmode(view, pa, {}, 1, 8));      // same phase, next frame (only the blood seed changes)
    const B = snap(renderBmode(view, pb, {}, 1, 8));
    const W = A.SW, H = A.SH, nf = nearField(view);
    const tag = `${view} ${pa.toFixed(2)}->${pb.toFixed(2)}`;
    if (!myo || pa === 0.20) {
      // stationary tissue beyond the body wall: a fixed pattern (zero shift)
      const ps = patches(A, B, (q) => STATIC_K.has(A.kind[q]) && STATIC_K.has(B.kind[q]) && A.depth[q] >= nf, 6);
      check(g, `${tag}: stationary extracardiac speckle NCC (zero shift)`, ps.length ? mean(ps.map(([x, y]) => ncc(A.spk, B.spk, W, x, y, 0, 0, 6))) : null, [0.95, 1], '', `${ps.length} patches`);
      // the body wall under the transducer
      const pc = patches(A, B, (q) => STATIC_K.has(A.kind[q]) && STATIC_K.has(B.kind[q]) && A.depth[q] < nf && A.depth[q] > 0.3, 3);
      check(g, `${tag}: chest-wall speckle NCC (zero shift)`, pc.length ? mean(pc.map(([x, y]) => ncc(A.spk, B.spk, W, x, y, 0, 0, 3))) : null, [0.95, 1], '', `${pc.length} patches (7 x 7 px)`);
    }
    if (myo) {
      const pm = patches(A, B, (q) => A.kind[q] === TISSUE.MYO, 6);
      const v = pm.map(([x, y]) => bestNcc(A.spk, B.spk, W, H, x, y, 6, 8));
      check(g, `${tag}: myocardial speckle NCC (best integer shift, +-8 px)`, mean(v), [0.7, 1], '', `${pm.length} patches; zero shift ${mean(pm.map(([x, y]) => ncc(A.spk, B.spk, W, x, y, 0, 0, 6)))?.toFixed(2)}`);
      // (blood: the review's 15 x 15 px patches and +-5 px search, whose chance level is ~0.3)
      const pl = patches(A, B, (q) => A.kind[q] === TISSUE.LV, 7);
      check(g, `${tag}: LV blood speckle NCC (best integer shift, +-5 px)`, mean(pl.map(([x, y]) => bestNcc(A.spk, B.spk, W, H, x, y, 7, 5))), [-1, 0.35], '', `${pl.length} patches`);
      const pt = patches(A, C, (q) => A.kind[q] === TISSUE.MYO || STATIC_K.has(A.kind[q]), 6);
      check(g, `${view} ${pa.toFixed(2)}: same-phase re-render, tissue speckle NCC (zero shift)`, mean(pt.map(([x, y]) => ncc(A.spk, C.spk, W, x, y, 0, 0, 6))), [0.99, 1], '', `${pt.length} patches`);
    }
  }
}

// ============================================================================
// 2. Laminar colour aliasing (WI29, PHY-2)
// ============================================================================
// Every colour pixel of one laminar stream, against its TRUE line-of-sight velocity
// (velocityAt at the pixel's in-plane point, as the renderer reads it): the share
// drawn in the wrapped hue (red / blue opposite to the true direction) by |v.beam| /
// Nyquist, over 8 frames (the estimator noise is re-drawn each frame); and the
// unwrapped islands inside the aliased core (pixels at 1.1-1.9 x Nyquist that keep
// the true hue: a mosaic), as connected regions (8-neighbour) in mm2.
const FLOWS = (await import('../js/cardiac-model.js')).FLOW;
const { FLOW_POOLS } = await import('../js/echo.js');
const { velocityAt } = await import('../js/cardiac-model.js');
function colourTruth(R, path, tag, kindOnly = -1) {
  const W = R.SW, H = R.SH, nyq = R.box.nyq, P = R.probe.pos, d = R.probe.dir, l = R.probe.lat;
  const a = new Float32Array(W * H).fill(-1), wrapped = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const q = j * W + i; if (!(R.alpha[q] > 0) || (kindOnly >= 0 && R.kind[q] !== kindOnly)) continue;
    const t = Math.atan2(i - R.cx, j - R.apexY), dep = Math.hypot(i - R.cx, j - R.apexY) / R.pxPerCm;
    const bx = Math.cos(t) * d[0] + Math.sin(t) * l[0], by = Math.cos(t) * d[1] + Math.sin(t) * l[1], bz = Math.cos(t) * d[2] + Math.sin(t) * l[2];
    const k = R.kind[q]; let mask = 0; for (const [fl, m] of Object.entries(FLOW_POOLS)) if (m & (1 << k)) mask |= 1 << fl;
    const v = velocityAt(P[0] + dep * bx, P[1] + dep * by, P[2] + dep * bz, R.G, path, mask);
    if (!v || v.flow !== FLOWS[tag] || (v.variance || 0) > 0.02) continue;
    const los = v.vx * bx + v.vy * by + v.vz * bz;
    a[q] = Math.abs(los) / nyq;
    wrapped[q] = (R.rgb[q * 3] > R.rgb[q * 3 + 2]) !== (los < 0) ? 1 : 0;
  }
  return { a, wrapped, W, H };
}
function components(W, H, sel) {
  const lab = new Int32Array(W * H), sizes = [], st = [];
  for (let q = 0; q < W * H; q++) {
    if (lab[q] || !sel(q)) continue;
    let n = 0; lab[q] = 1; st.push(q);
    while (st.length) {
      const c = st.pop(); n++;
      const ci = c % W, cj = (c / W) | 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ni = ci + di, nj = cj + dj; if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nq = nj * W + ni; if (!lab[nq] && sel(nq)) { lab[nq] = 1; st.push(nq); }
      }
    }
    sizes.push(n);
  }
  return sizes.sort((x, y) => y - x);
}
if (want('alias')) {
  const g = 'Colour aliasing (WI29)';
  for (const [view, ph, tag] of [['A4C', 0.60, 'MITRAL_IN'], ['A5C', 0.15, 'LVOT'], ['PSAX_AV', 0.2, 'RVOT']]) {
    let nCore = 0, wCore = 0, nLow = 0, wLow = 0, island = 0, nIsl = 0, px2 = 0;
    for (let f = 0; f < 8; f++) {
      const R = renderDoppler(view, ph, {}), T = colourTruth(R, {}, tag);
      px2 = 100 / (R.pxPerCm * R.pxPerCm);                        // mm2 per pixel
      for (let q = 0; q < T.W * T.H; q++) {
        const a = T.a[q]; if (a < 0) continue;
        if (a >= 1.1 && a <= 1.9) { nCore++; wCore += T.wrapped[q]; }
        else if (a < 0.95) { nLow++; wLow += T.wrapped[q]; }
      }
      const isl = components(T.W, T.H, (q) => T.a[q] >= 1.1 && T.a[q] <= 1.9 && !T.wrapped[q]);
      nIsl += isl.length; if (isl.length && isl[0] > island) island = isl[0];
    }
    const nm = `normal ${view} ${ph.toFixed(2)} (${tag})`;
    check(g, `${nm}: colour pixels wrapped at 1.1-1.9 x Nyquist (8 frames)`, nCore ? wCore / nCore : null, [0.95, 1], '', `${nCore} px`);
    check(g, `${nm}: colour pixels wrapped below 0.95 x Nyquist`, nLow ? wLow / nLow : null, [0, 0.01], '', `${nLow} px`);
    check(g, `${nm}: largest unwrapped island inside the aliased core`, island * px2, [0, 1], 'mm2', `${(nIsl / 8).toFixed(1)} islands per frame`);
  }
  // MS PISA dome (A4C 0.62): the laminar convergence in the LA wraps as one
  // cap whose border is a thin band: the full width of the band of 'wrong' pixels
  // (wrapped below 1 x Nyquist, or not wrapped above it), from each one's distance
  // to the 1 x Nyquist isovelocity contour (|a - 1| / |grad a|, in mm), 95th percentile
  {
    const path = { mitralStenosis: true, grade: 'severe' };
    const dist = [], comps = [];
    for (let f = 0; f < 6; f++) {
      const R = renderDoppler('A4C', 0.62, path), T = colourTruth(R, path, 'MITRAL_IN', TISSUE.LA), W = T.W;
      const mmPx = 10 / R.pxPerCm;
      for (let q = W + 1; q < W * (T.H - 1) - 1; q++) {
        const a = T.a[q]; if (a < 0.5 || a > 1.5) continue;           // (the first alias contour; at 2 x Nyquist a laminar estimate wraps back)
        if ((a < 1) === !T.wrapped[q]) continue;                   // right side of the contour
        const ax = T.a[q + 1] >= 0 && T.a[q - 1] >= 0 ? (T.a[q + 1] - T.a[q - 1]) / 2 : 0;
        const ay = T.a[q + W] >= 0 && T.a[q - W] >= 0 ? (T.a[q + W] - T.a[q - W]) / 2 : 0;
        const gr = Math.hypot(ax, ay); if (gr < 1e-4) continue;
        dist.push(Math.abs(a - 1) / gr * mmPx);
      }
      const mm2 = (10 / R.pxPerCm) ** 2;
      comps.push(components(W, T.H, (q) => T.a[q] >= 0 && T.wrapped[q]).filter((n) => n * mm2 >= 0.5).length);
    }
    dist.sort((x, y) => x - y);
    check(g, 'severe MS A4C 0.62 PISA dome: alias band full width (95th percentile of the wrong-hue pixels)', dist.length ? 2 * dist[Math.floor(0.95 * dist.length)] : 0, [0, 2], 'mm', `${dist.length} wrong-hue px over 6 frames`);
    check(g, 'severe MS A4C 0.62 PISA dome: wrapped regions >= 0.5 mm2 (most in one frame)', Math.max(...comps), [1, 1], '', `per frame ${comps.join(' ')}`);
  }
}

// ============================================================================
// 3. Near-field clutter, fundamental against harmonic (WI30, PHY-9)
// ============================================================================
// Cavity blood at least 3 mm from any other tissue (an eroded mask, so the walls'
// PSF skirts do not count): in fundamental imaging the first centimetres past the
// chest wall carry reverberation clutter (the apical LV in A4C, the RV in the
// parasternal views); tissue-harmonic imaging clears it.
function erodedPx(R, K, rcm) {
  const W = R.SW, r = Math.max(1, Math.round(rcm * R.pxPerCm)), out = [];
  for (let j = r; j < R.SH - r; j++) for (let i = r; i < W - r; i++) {
    const q = j * W + i; if (!R.mask[q] || R.kind[q] !== K) continue;
    let ok = true;
    for (let dj = -r; dj <= r && ok; dj++) for (let di = -r; di <= r; di++) {
      if (di * di + dj * dj > r * r) continue;
      const p = q + dj * W + di; if (!R.mask[p] || R.kind[p] !== K) { ok = false; break; }
    }
    if (ok) out.push(q);
  }
  return out;
}
const greyIn = (R, qs, d0 = 0, d1 = 99) => { let s = 0, n = 0; for (const q of qs) if (R.depth[q] >= d0 && R.depth[q] <= d1) { s += R.grey[q]; n++; } return n ? s / n : null; };
if (want('nearfield')) {
  const g = 'Near field (WI30)';
  for (const harm of [false, true]) {
    const R = renderBmode('A4C', 0, {}, 1, 1000, { harmonic: harm }), lv = erodedPx(R, TISSUE.LV, 0.3);
    const a = greyIn(R, lv, 2.5, 5), m = greyIn(R, lv, 6, 9);
    check(g, `A4C ED ${harm ? 'harmonic' : 'fundamental'}: LV blood at 2.5-5 cm minus mid-cavity (6-9 cm), eroded 3 mm`, a != null && m != null ? a - m : null,
      harm ? [-255, 5] : [15, 255], 'grey', `${a?.toFixed(1)} vs ${m?.toFixed(1)}`);
  }
  for (const v of ['PLAX', 'PSAX']) {
    const R = renderBmode(v, 0, {}, 1, 1000), rv = erodedPx(R, TISSUE.RV, 0.3);
    check(g, `${v} ED fundamental: RV blood (eroded 3 mm), mean grey`, greyIn(R, rv), [8, 255], 'grey', `${rv.length} px`);
  }
  // overlays: nothing drawn inside the sector but the labels (the depth ruler, its
  // ticks and the focal caret stay at the image's right-hand edge); the path points
  // of every stroke and fill _overlays makes, against the sector of a fitted image
  {
    const R0 = renderBmode('A4C', 0, {}), ev = renderDoppler('A4C', 0, {}).echo, pts = [];
    let cur = [];
    const rec = { save() {}, restore() {}, beginPath() { cur = []; }, closePath() {}, moveTo(x, y) { cur.push([x, y]); }, lineTo(x, y) { cur.push([x, y]); },
      arc(x, y, r, a0, a1) { for (let k = 0; k <= 32; k++) { const a = a0 + (a1 - a0) * k / 32; cur.push([x + r * Math.cos(a), y + r * Math.sin(a)]); } },
      stroke() { pts.push(...cur); }, fill() { pts.push(...cur); }, fillText() {}, strokeText() {},
      fillRect(x, y, w, h) { pts.push([x, y], [x + w, y + h]); }, strokeRect(x, y, w, h) { pts.push([x, y], [x + w, y + h]); } };
    const scale = 1.5, ox = 12, oy = 8, ppc = R0.pxPerCm;
    ev._overlays(rec, { ox, oy, scale, cx: R0.cx, apexY: R0.apexY, pxPerCm: ppc, half: ev.sectorHalf });
    let inside = 0;
    for (const [x, y] of pts) {
      const bx = (x - ox) / scale - R0.cx, by = (y - oy) / scale - R0.apexY, d = Math.hypot(bx, by) / ppc;
      if (d > 0.1 && d < ev.depthCm - 0.05 && Math.abs(Math.atan2(bx, by)) < ev.sectorHalf - 0.01) inside++;
    }
    check(g, 'A4C: overlay path points inside the sector (labels excepted)', inside, [0, 0], '', `${pts.length} points drawn`);
  }
}

// ============================================================================
// 4. Render cost and the Auto sampler (WI28, PHY-8)
// ============================================================================
// (a) The Auto controller, on synthetic costs: a frame costs F (the stages that do
// not scale with sampling) + S / stride^2 (sampling), +-15 % noise, 3000 frames
// from stride 1. It must settle at the finest stride whose cost fits 85 % of the
// 33 ms budget (stride 3 when none does) and not change stride after frame 1500.
// (b) Wall time of A4C with colour on, stable path (the app's), lower quartile of
// 16 frames (other processes on the machine only ever add time: the quartile
// keeps a busy machine from reading as a slow renderer), in REVIEW-MACHINE ms:
// each frame's time is scaled by a fixed CPU
// workload timed just before it (benchMs: the renderer's mix of typed-array
// loops, hashing, exp/sqrt; BENCH_REF ms on the review core, calibrated against
// b262fd2's 158-164 ms at stride 3), so the rows do not depend on how loaded the
// machine is. On b262fd2: stride 3 ~160 ms, stride 2 ~222 ms, the stride-
// independent stages ~85 ms.
export function benchMs() {
  const N = 1 << 18, a = new Float32Array(N), b = new Float32Array(N);
  const t0 = performance.now();
  let h = 0x9e3779b9 | 0, acc = 0;
  for (let r = 0; r < 12; r++) {
    for (let i = 0; i < N; i++) {
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) + i | 0;
      const u = (h >>> 8) * (1 / 16777216);
      a[i] = Math.exp(-u * 3) + Math.sqrt(u + b[i]);
    }
    for (let i = 1; i < N - 1; i++) b[i] = 0.25 * (a[i - 1] + 2 * a[i] + a[i + 1]);
    acc += b[r * 997];
  }
  return performance.now() - t0 + (acc === 1.2345 ? 1e-9 : 0);
}
const BENCH_REF = 42;
if (want('timing')) {
  const g = 'Render cost and the Auto sampler (WI28)';
  const { EchoView } = await import('../js/echo.js');
  const auto = EchoView.prototype._autoStride;
  const BUDGET = 33;
  let wrong = 0, late = 0, total = 0;
  const cases = [[20, 200], [10, 60], [5, 20], [15, 50], [12, 100], [3, 120], [25, 40], [8, 160], [30, 10], [6, 80]];
  for (const [F, S] of cases) {
    const o = { _stride: 1 }; let h = 12345, prev = 1;
    for (let f = 0; f < 3000; f++) {
      h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) + 7 | 0;
      const nz = 1 + 0.3 * ((h >>> 8) / 16777216 - 0.5);
      const st = o._stride, samp = S / (st * st) * nz;
      auto.call(o, F * nz + samp, samp);
      if (o._stride !== prev) { total++; if (f >= 1500) late++; prev = o._stride; }
    }
    let want_ = 3; for (const st of [2, 1]) if (F + S / (st * st) <= 0.85 * BUDGET) want_ = st;
    if (o._stride !== want_) wrong++;
  }
  check(g, `Auto, ${cases.length} synthetic cost splits: cases not settled at the projected stride`, wrong, [0, 0], '', `${total} stride changes in all`);
  check(g, `Auto: stride changes after frame 1500 (oscillation)`, late, [0, 0]);
  const noop = () => {};
  const ctx = () => new Proxy({ createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    measureText: () => ({ width: 0 }), getImageData: (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    createLinearGradient: () => ({ addColorStop: noop }) }, { get: (t, k) => (k in t ? t[k] : noop), set: () => true });
  const canvas = (w, h) => ({ width: w, height: h, getContext: () => ctx(), style: {} });
  const vw = TTE_VIEWS.A4C, path = stablePath({});
  const res = {};
  for (const st of [3, 2]) {
    const e = new EchoView(canvas(800, 800), canvas(440, 120));
    e._pinStride = st; e._stride = st; e.viewName = 'A4C'; e.colorOn = true; e.showLabels = false;
    e.dopplerSite = null; e.dopplerMode = 'auto'; e.nyquist = 0.62; e.cboxSize = 0.45;
    e.freqMHz = 2.7; e.elevFocus = 8.0; e.elevMin = 0.09; e.elevDiv = 0.025; e.nearFieldCm = 1.4;
    e.depthCm = vw.depth || 16; e.sectorHalf = sectorHalfOf(vw);
    const tot = [], fixed = [];
    for (let k = 0; k < 18; k++) {
      const sc = BENCH_REF / benchMs();
      const G = geometryAt((k * 0.07) % 1, path), base = vw.probe();
      const o = vw.track ? vw.track(G.A) : [0, 0, 0];
      e.render(G, path, { ...base, pos: base.pos.map((v, i) => v + o[i]), target: base.target && base.target.map((v, i) => v + o[i]) }, 0);
      if (k < 2) continue;                   // (warm-up: JIT, the fan geometry and spectral caches)
      const m = e.metrics.stageMs;
      tot.push(m.total * sc); fixed.push((m.total - m.sample) * sc);
    }
    const q25 = (a) => [...a].sort((x, y) => x - y)[a.length >> 2];
    res[st] = { tot: q25(tot), fixed: q25(fixed) };
  }
  KNOWN = true;
  check(g, 'A4C colour, stride 3: frame time (review-machine ms)', res[3].tot, [0, 75], 'ms',
    'KNOWN-FAIL: sampling (classify-bound) alone is ~60 ms at stride 3; a Worker/WebGL path is deferred (PHY-8)');
  check(g, 'A4C colour, stride 2: frame time (review-machine ms)', res[2].tot, [0, 120], 'ms',
    'KNOWN-FAIL: sampling alone is ~125-135 ms at stride 2; a Worker/WebGL path is deferred (PHY-8)');
  KNOWN = false;
  check(g, 'A4C colour, stride 3: stride-independent stages (total - sampling)', res[3].fixed, [0, 35], 'ms');
  // WI27's tissue-carried speckle may cost at most 15 % at stride 1 (B-mode, the
  // whole render() call): b262fd2 reads 496-506 ms in this row (its own render()
  // run through the same harness), so <= 575.
  {
    const e = new EchoView(canvas(800, 800), canvas(440, 120));
    e._pinStride = 1; e._stride = 1; e.viewName = 'A4C'; e.colorOn = false; e.showLabels = false;
    e.dopplerSite = null; e.dopplerMode = 'auto'; e.nyquist = 0.62; e.cboxSize = 0.45;
    e.freqMHz = 2.7; e.elevFocus = 8.0; e.elevMin = 0.09; e.elevDiv = 0.025; e.nearFieldCm = 1.4;
    e.depthCm = vw.depth || 16; e.sectorHalf = sectorHalfOf(vw);
    const tt = [];
    for (let k = 0; k < 8; k++) {
      const sc = BENCH_REF / benchMs();
      const G = geometryAt((k * 0.07) % 1, path), base = vw.probe();
      const o = vw.track ? vw.track(G.A) : [0, 0, 0];
      const t0 = performance.now();
      e.render(G, path, { ...base, pos: base.pos.map((v, i) => v + o[i]), target: base.target && base.target.map((v, i) => v + o[i]) }, 0);
      if (k >= 2) tt.push((performance.now() - t0) * sc);
    }
    check(g, 'A4C B-mode, stride 1: frame time (review-machine ms; b262fd2 ~500)', [...tt].sort((x, y) => x - y)[tt.length >> 2], [0, 575], 'ms');
  }
}

// ============================================================================
// 5. The pleural line (WI31, PHY-7, TEE-10)
// ============================================================================
// The per-beam pleural depth (EchoView._lungDepth after _marchArtifacts) is cut
// into segments wherever neighbouring beams differ by more than 0.5 cm (the lung
// margin runs along the beam there and the line ends with its taper). Away from
// each segment's ends (4 beams): no cusp - |second difference| <= 0.1 cm, and
// successive depth extrema (0.1 cm hysteresis) at least 1.5 cm apart along the
// line; and no radial streak - no beam (3 beams or more from where the lung
// stops) whose mean grey 0.4-1.4 cm beyond the pleura (the whole window inside
// the sector) exceeds the larger of its two flanks' medians (4 beams on each
// side) by more than 2x.
// The worst of ED and ES. (A step of the lung margin is not a cusp: the A4C
// lung edge met tangentially is drawn, as a segment of its own.)
export function pleuraShape(R) {
  const L = R.lungD, NA = R.NA, dTh = 2 * R.half / NA;
  const segs = []; let cur = null;
  for (let a = 0; a < NA; a++) {
    if (L[a] > 1e8) { cur = null; continue; }
    if (!cur || Math.abs(L[a] - L[a - 1]) > 0.5) { cur = []; segs.push(cur); }
    cur.push(a);
  }
  let d2 = 0, minSep = 99, nInt = 0;
  for (const s of segs) {
    for (let k = 4; k < s.length - 4; k++) { const a = s[k]; nInt++; d2 = Math.max(d2, Math.abs(L[a - 1] - 2 * L[a] + L[a + 1])); }
    const ex = []; let dir = 0, ref = null;
    for (let k = 4; k < s.length - 4; k++) {
      const a = s[k];
      if (ref == null) { ref = a; continue; }
      if (dir >= 0 && L[a] >= L[ref]) { if (dir === 0 && L[a] - L[ref] > 0.1) dir = 1; if (dir === 1) ref = a; continue; }
      if (dir <= 0 && L[a] <= L[ref]) { if (dir === 0 && L[ref] - L[a] > 0.1) dir = -1; if (dir === -1) ref = a; continue; }
      if (Math.abs(L[a] - L[ref]) > 0.1) { ex.push(ref); dir = -dir || (L[a] > L[ref] ? 1 : -1); ref = a; }
    }
    for (let k = 1; k < ex.length; k++) minSep = Math.min(minSep, (ex[k] - ex[k - 1]) * dTh * 0.5 * (L[ex[k]] + L[ex[k - 1]]));
  }
  const g = new Float64Array(NA).fill(NaN);
  for (let a = 0; a < NA; a++) {
    if (L[a] > 1e8) continue;
    const th = -R.half + (a + 0.5) * dTh;
    let sg = 0, n = 0;
    for (let d = L[a] + 0.4; d <= L[a] + 1.4; d += 0.02) {
      const x = Math.round(R.cx + Math.sin(th) * d * R.pxPerCm), y = Math.round(R.apexY + Math.cos(th) * d * R.pxPerCm);
      if (x < 0 || y < 0 || x >= R.SW || y >= R.SH) continue;
      const q = y * R.SW + x; if (!R.mask[q]) continue; sg += R.grey[q]; n++;
    }
    if (n >= 40) g[a] = sg / n;
  }
  let streak = 0, nStreak = 0;
  for (let a = 0; a < NA; a++) {
    if (!(g[a] > 0)) continue;
    let nearEnd = false;
    for (let k = -3; k <= 3; k++) { const b = a + k; if (b >= 0 && b < NA && L[b] > 1e8) nearEnd = true; }
    if (nearEnd) continue;
    // a streak is brighter than the beams on BOTH sides (a step between two
    // segments of different brightness is not): the larger of the two flanks'
    // medians (4 beams each)
    const fl = [-1, 1].map((sg) => { const v = []; for (let k = 1; k <= 4; k++) { const b = a + sg * k; if (b >= 0 && b < NA && g[b] >= 0) v.push(g[b]); } v.sort((x, y) => x - y); return v.length >= 2 ? v[v.length >> 1] : null; });
    if (fl[0] == null || fl[1] == null) continue;
    const r = g[a] / Math.max(fl[0], fl[1], 3);
    streak = Math.max(streak, r); nStreak++;
  }
  return { segs: segs.length, nInt, d2, minSep, streak, nStreak };
}
if (want('pleura')) {
  const g = 'Pleural line (WI31)';
  const { hemoSummary } = await import('../js/hemodynamics.js');
  const ES = hemoSummary({}).tMinVol;
  for (const v of ['TGSAX', 'TGRVIN', 'UEARCHSAX', 'ME4C', 'ME2C', 'DTG5C', 'A4C', 'PLAX']) {
    const M = [0, ES].map((ph) => pleuraShape(renderBmode(v, ph, {}, 1, 1000)));
    const nInt = Math.min(M[0].nInt, M[1].nInt);
    check(g, `${v} ED/ES: max |second difference| of the pleural depth away from segment ends`, nInt ? Math.max(M[0].d2, M[1].d2) : null, [0, 0.1], 'cm',
      `${M[0].nInt}/${M[1].nInt} interior beams, ${M[0].segs}/${M[1].segs} segments`);
    check(g, `${v} ED/ES: closest successive extrema of the pleural depth (99 = none)`, nInt ? Math.min(M[0].minSep, M[1].minSep) : null, [1.5, 99], 'cm');
    // (PLAX: the pleura lies within 1.4 cm of the far arc, so no beam has the
    // window; its line is one smooth curve, the first two rows)
    if (v !== 'PLAX') check(g, `${v} ED/ES: brightest beam 0.4-1.4 cm beyond the pleura / its brighter flank's median`, Math.max(M[0].streak, M[1].streak), [0, 2], 'x',
      `${M[0].nStreak}/${M[1].nStreak} beams`);
  }
}

// ============================================================================
// 6. Fossa ovalis (WI32, PHY-10)
// ============================================================================
// The fossa membrane band: pixels within 0.1 cm of the septal plane (G.A.ias)
// and within rFossa of the fossa centre, binned at 0.5 mm along the septal trace
// in the image plane (bins of >= 2 px). The mean grey per bin; the longest run of
// adjacent bins at <= 40 grey (the apical drop-out), and the median bin (the
// membrane seen where it faces the beam); 'cos' is the in-plane cosine of the
// incidence on the septal normal (A4C ~0.2: the beam runs along the membrane;
// SUBCOSTAL ~0.85, MEBICAVAL ~0.8).
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function fossaProfile(R) {
  const S = R.G.A.ias, P = R.probe, N = cross3(P.dir, P.lat);
  let tr = cross3(S.n, N); const tl = Math.hypot(...tr); tr = tr.map((v) => v / tl);
  const nl = [dot3(S.n, P.lat), dot3(S.n, P.dir)], nh = Math.hypot(...nl) || 1;
  const bins = new Map();
  for (let j = 0; j < R.SH; j++) for (let i = 0; i < R.SW; i++) {
    const q = j * R.SW + i; if (!R.mask[q]) continue;
    const x = (i - R.cx) / R.pxPerCm, y = (j - R.apexY) / R.pxPerCm;
    const w = [0, 1, 2].map((k) => P.pos[k] + P.dir[k] * y + P.lat[k] * x);
    if (Math.abs(dot3([0, 1, 2].map((k) => w[k] - S.p[k]), S.n)) > 0.1) continue;
    const f = [0, 1, 2].map((k) => w[k] - S.fc[k]);
    const fn = dot3(f, S.n);
    if (Math.sqrt(Math.max(0, dot3(f, f) - fn * fn)) > S.rFossa) continue;
    const t = Math.round(dot3(f, tr) / 0.05), bl = Math.hypot(x, y) || 1;
    const b = bins.get(t) || { s: 0, n: 0, c: 0 };
    b.s += R.grey[q]; b.n++; b.c += Math.abs((nl[0] * x + nl[1] * y) / (nh * bl)); bins.set(t, b);
  }
  const prof = [...bins.keys()].sort((a, b) => a - b).filter((t) => bins.get(t).n >= 2)
    .map((t) => [t * 0.05, bins.get(t).s / bins.get(t).n, bins.get(t).c / bins.get(t).n]);
  let run = 0, best = 0, prevT = null;
  for (const [t, g] of prof) {
    run = g <= 40 ? (prevT != null && t - prevT < 0.051 && run > 0 ? run + 0.05 : 0.05) : 0;
    prevT = t; best = Math.max(best, run);
  }
  return { n: prof.length, dropMm: best * 10, med: medOf(prof.map((p) => p[1])), cos: mean(prof.map((p) => p[2])) };
}
if (want('fossa')) {
  const g = 'Fossa ovalis (WI32)';
  const { hemoSummary } = await import('../js/hemodynamics.js');
  const ES = hemoSummary({}).tMinVol;
  for (const [pn, ph] of [['ED', 0], ['ES', ES]]) {
    const m = fossaProfile(renderBmode('A4C', ph, {}, 1, 1000));
    check(g, `A4C ${pn}: longest fossa run at <= 40 grey (apical drop-out)`, m.dropMm, [4, 99], 'mm', `${m.n} bins, median ${m.med?.toFixed(0)}, cos ${m.cos?.toFixed(2)}`);
  }
  for (const v of ['SUBCOSTAL', 'MEBICAVAL']) for (const [pn, ph] of [['ED', 0], ['ES', ES]]) {
    const m = fossaProfile(renderBmode(v, ph, {}, 1, 1000));
    check(g, `${v} ${pn}: fossa membrane median grey (facing the beam)`, m.med, [60, 255], 'grey', `${m.n} bins, cos ${m.cos?.toFixed(2)}`);
  }
}

// ---- report ------------------------------------------------------------------
const fmt = (v) => (typeof v === 'number' ? v.toFixed(2) : String(v));
let pass = 0, known = 0, fail = 0, lastGroup = '';
for (const r of rows) {
  if (r.ok) pass++; else if (r.known) known++; else fail++;
  if (r.group !== lastGroup) { console.log(`\n${r.group}`); lastGroup = r.group; }
  const st = r.ok ? 'PASS' : r.known ? 'KNOWN-FAIL' : 'FAIL';
  console.log(`  ${st.padEnd(10)}  ${r.name.padEnd(74)} ${fmt(r.val).padStart(7)} [${r.range[0]}-${r.range[1]}] ${r.unit}${r.note ? '   ' + r.note : ''}`);
}
console.log(`\n${pass}/${rows.length} imaging checks pass${known ? `, ${known} KNOWN-FAIL (open defects, not counted)` : ''}`);
process.exit(fail === 0 ? 0 : 1);

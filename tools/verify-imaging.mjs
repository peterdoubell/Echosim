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

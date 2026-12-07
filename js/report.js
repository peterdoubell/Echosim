// Structured echocardiography report.
//
// Builds a BSE-style transthoracic report from the simulated heart: the
// measurements a sonographer would take (made on the model with the same
// calipers as tools/verify-anatomy.mjs, so the report and the anatomy audit
// agree), indexed to the patient's body surface area or height, graded against
// the BSE 2020 reference intervals in js/references.js, and written up as
// findings per structure plus a conclusion. Per-pathology templates give the
// learner a scaffold for writing the report themselves.
//
// Everything here is pure: measureModel() samples the model (a few hundred ms,
// cached per pathology), buildReport() grades and words it, and reportText()
// renders plain text for copying. The DOM side lives in js/main.js.

import { geometryAt, classify, TISSUE, hemoSummary, hemodynamics, eaRatio, longitudinalStrain, regionalStrain, gradeOf, shuntLabel } from './cardiac-model.js';
import { MS_AREA } from './hemodynamics.js';
import { lumenDist, LM, rapEstimate, buildRwma } from './anatomy.js';
import { TTE_VIEWS } from './views.js';
import {
  REF_SOURCE, bsa, gradeGraded, gradeNormal, gradeLimit, gradeLvef, gradeLavi, lvGeometry,
  gradeAs, gradeMs, gradeRegurgQuant, phProbability, effusionSize, asBands, GLS_NORMAL, EA_NORMAL, IVC_NORMAL_MAX,
  MR_QUANT, TR_QUANT, PH_SIGNS, AS_LOW_FLOW_SVI, AS_GRADES, NORMAL,
} from './references.js';

// ---- small vector helpers -----------------------------------------------------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const inPlane = (v, n) => unit(sub(v, mul(n, dot(v, n))));
const Y = [0, 1, 0];

// Caliper: [entry, exit] distances of the first run along unit d whose samples
// satisfy `is` (step 0.01 cm). `gap` lets a caliper cross a short interruption.
function run(G, p0, d, is, maxLen = 16, start = 0, gap = 0, path = {}) {
  let inRun = false, a = 0, lastIn = 0;
  for (let t = start; t <= maxLen; t += 0.01) {
    const p = add(p0, mul(d, t));
    const c = classify(p[0], p[1], p[2], G, path);
    const k = is(c.tissue, p, c.echo);
    if (k && !inRun) { inRun = true; a = t; }
    if (k) lastIn = t;
    if (!k && inRun && t - lastIn > gap) return [a, lastIn + 0.01];
  }
  return inRun ? [a, lastIn] : null;
}
const isT = (...ks) => (t) => ks.includes(t);
const len = (r) => (r ? r[1] - r[0] : null);
// inside a caval tube beyond its RA orifice (excluded from the RA area trace)
function inCapsule(q, v) {
  const ab = sub(v.b, v.a), t = dot(sub(q, v.a), ab) / dot(ab, ab);
  if (t <= 0 || t >= 1) return false;
  return Math.hypot(...sub(q, add(v.a, mul(ab, t)))) < v.r;
}

// ---- model measurements ----------------------------------------------------------
// Returns raw values in clinical units (mm, mL, cm2, m/s, mmHg, %), unindexed.
// LV linear dimensions (PLAX, 1.3 cm below the leaflet tips, perpendicular to the
// long axis) at end-diastole and the circulation's end-systole: { ed, es } runs
// in cm ({ lvid, ivs, pw }). Cheap enough for the live panel (lvLinear), which
// shows the same numbers as the report.
const _linCache = new Map();
function lvLinearRuns(path = {}, GED = null, GES = null) {
  const key = JSON.stringify(path);
  if (_linCache.has(key)) return _linCache.get(key);
  GED = GED || geometryAt(0, path);
  GES = GES || geometryAt(hemoSummary(path).tMinVol, path);
  const plax = TTE_VIEWS.PLAX.probe();
  const perpAx = inPlane(plax.dir, Y);
  const lvLine = (G) => {
    const p0 = sub([0, G.A.lv.M[1] - 1.3, 0], mul(perpAx, 7));
    const lvRun = run(G, p0, perpAx, isT(TISSUE.LV, TISSUE.VALVE), 16, 0, 0, path);
    if (!lvRun) return null;
    let s0 = lvRun[0];
    while (s0 > 0) { const p = add(p0, mul(perpAx, s0 - 0.01)); if (classify(p[0], p[1], p[2], G, path).tissue !== TISSUE.MYO) break; s0 -= 0.01; }
    const pw = run(G, p0, perpAx, isT(TISSUE.MYO), 16, lvRun[1], 0, path);
    return { lvid: len(lvRun), ivs: lvRun[0] - s0, pw: pw && Math.abs(pw[0] - lvRun[1]) < 0.05 ? len(pw) : null };
  };
  const r = { ed: lvLine(GED), es: lvLine(GES) };
  _linCache.set(key, r);
  return r;
}
// LVIDd / LVIDs in cm (the report's caliper) for the Measurements panel
export function lvLinear(path = {}) {
  const { ed, es } = lvLinearRuns(path);
  return { lvidd: ed ? ed.lvid : null, lvids: es ? es.lvid : null };
}

// Pericardial effusion depth as a learner calipers it: in the end-diastolic PLAX
// image, the echo-free distance from the epicardium to the parietal line measured
// perpendicular to the LV posterior wall, at its maximum over the posterior arc
// (basal to mid LV wall: 1.5-5 cm below the mitral annulus, apical to the fluid
// pocket of the AV groove).
// The perpendicular thickness of the layer at a point is the diameter of the
// largest circle inscribed in the fluid there, so the depth is twice the largest
// in-plane distance from a fluid sample to the nearest non-fluid sample.
// The depth is then the shortest edge-to-edge caliper through that point.
// Returns { depth (cm), along, lat (PLAX image cm of the centre), dir } or null.
const _effCache = new Map();
export function effusionDepth(path = {}, G = null) {
  if (!path.effusion) return null;
  const key = JSON.stringify(path);
  if (!G && _effCache.has(key)) return _effCache.get(key);
  G = G || geometryAt(0, path);
  const pr = TTE_VIEWS.PLAX.probe();
  const at = (a, l) => [0, 1, 2].map((d) => pr.pos[d] + pr.dir[d] * a + pr.lat[d] * l);
  const a0 = dot(sub(G.A.lv.c, pr.pos), pr.dir);       // LV centre depth in the image
  const h = 0.05, A0 = a0, A1 = a0 + 8, L0 = -7, L1 = 5;
  const na = Math.round((A1 - A0) / h) + 1, nl = Math.round((L1 - L0) / h) + 1;
  const F = new Uint8Array(na * nl), yMv = G.A.valves.mitral.c[1];
  for (let i = 0; i < na; i++) for (let j = 0; j < nl; j++) {
    const q = at(A0 + i * h, L0 + j * h);
    F[i * nl + j] = classify(q[0], q[1], q[2], G, path).tissue === TISSUE.PERICARDIUM ? 1 : 0;
  }
  const R = 30;                                          // search radius (1.5 cm)
  let best = 0, bi = -1, bj = -1;
  for (let i = R; i < na - R; i++) for (let j = R; j < nl - R; j++) {
    if (!F[i * nl + j]) continue;
    const y = at(A0 + i * h, L0 + j * h)[1];
    if (y > yMv - 1.5 || y < yMv - 5) continue;
    let d2 = R * R;
    for (let di = -R; di <= R; di++) for (let dj = -R; dj <= R; dj++) {
      const e = di * di + dj * dj;
      if (e < d2 && !F[(i + di) * nl + j + dj]) d2 = e;
    }
    if (d2 > best) { best = d2; bi = i; bj = j; }
  }
  let r = null;
  if (bi >= 0) {
    // the caliper itself: the shortest edge-to-edge line through that deepest
    // point (perpendicular to the layer), marched finely in the image plane
    const a = A0 + bi * h, l = L0 + bj * h;
    const fl = (da, dl) => { const q = at(a + da, l + dl); return classify(q[0], q[1], q[2], G, path).tissue === TISSUE.PERICARDIUM; };
    const reach = (u) => { let t = 0; while (t < 4 && fl(u[0] * t, u[1] * t)) t += 0.005; return t; };
    let depth = Infinity, dir = null;
    for (let k = 0; k < 90; k++) {
      const u = [Math.cos(k * Math.PI / 90), Math.sin(k * Math.PI / 90)], c = reach(u) + reach([-u[0], -u[1]]);
      if (c < depth) { depth = c; dir = u; }
    }
    r = { depth, along: a, lat: l, dir };
  }
  _effCache.set(key, r);
  return r;
}

const _cache = new Map();
export function measureModel(path = {}) {
  const key = JSON.stringify(path);
  if (_cache.has(key)) return _cache.get(key);
  const sum = hemoSummary(path);
  const ES = sum.tMinVol, ED = 0;
  const GED = geometryAt(ED, path), GES = geometryAt(ES, path);
  // the RV's own end-systole (maximum RV contraction) for TAPSE and FAC
  let rvEs = ES, kMax = -1;
  for (let ph = 0.38; ph <= 0.56; ph += 0.01) { const k = geometryAt(ph, path).kRV; if (k > kMax + 1e-6) { kMax = k; rvEs = ph; } }
  const GRES = geometryAt(rvEs, path);
  const m = {};

  // LV linear dimensions: PLAX, at the leaflet tips, perpendicular to the long axis
  const plax = TTE_VIEWS.PLAX.probe();
  const perpAx = inPlane(plax.dir, Y);
  const { ed, es } = lvLinearRuns(path, GED, GES);
  if (ed) { m.lvidd = ed.lvid * 10; m.ivsd = ed.ivs * 10; m.pwd = ed.pw != null ? ed.pw * 10 : null; }
  if (es) m.lvids = es.lvid * 10;
  // LV mass (ASE linear cube formula, g) and relative wall thickness
  if (ed && ed.pw != null) {
    const D = ed.lvid, S = ed.ivs, P = ed.pw;
    m.lvmass = 0.8 * (1.04 * ((D + S + P) ** 3 - D ** 3)) + 0.6;
    m.rwt = (2 * P) / D;
  }

  // LV volumes and EF: biplane-equivalent volumes from the circulation the
  // cavity geometry is driven by (the model's ground truth)
  m.lvedv = sum.EDV; m.lvesv = sum.ESV; m.lvef = sum.EF;
  m.gls = longitudinalStrain(path);
  m.ea = eaRatio(path);
  m.mapse = (GED.A.valves.mitral.c[1] - GES.A.valves.mitral.c[1]) * 10;

  // aortic root (PLAX, perpendicular to the root axis, inner edge, end-diastole)
  const U = LM.U_AO, perpAo = inPlane(plax.dir, U);
  const aoRun = (G, h) => {
    const c = add(G.A.valves.aortic.c, mul(U, h));
    return len(run(G, sub(c, mul(perpAo, 3)), perpAo, (t, p) => lumenDist(p[0], p[1], p[2], G.A, 'AOROOT') < 0, 6));
  };
  m.sov = Math.max(aoRun(GED, 0.7) || 0, aoRun(GED, 0.85) || 0, aoRun(GED, 1.0) || 0) * 10 || null;
  m.stj = (aoRun(GED, 2.1) || 0) * 10 || null;
  {
    const asc = GED.A.ao.asc, ua = unit(sub(asc.b, asc.a));
    const c = add(asc.a, mul(ua, 1.4));
    const pa = unit(sub(perpAo, mul(ua, dot(perpAo, ua))));
    const r = run(GED, sub(c, mul(pa, 3)), pa, (t, p) => lumenDist(p[0], p[1], p[2], GED.A, 'AOROOT') < 0, 6);
    m.asc = r ? len(r) * 10 : null;
  }

  // LA volume at end-systole (voxel integration of the LA blood pool)
  {
    let n = 0; const h = 0.2;
    for (let x = -3; x <= 5; x += h) for (let y = -3; y <= 7; y += h) for (let z = -5; z <= 4; z += h) {
      if (lumenDist(x, y, z, GES.A, 'LA') < 0) n++;
    }
    m.lavol = n * h * h * h;
  }

  // A4C plane: RA area (ES), RV basal diameter and areas (ED / RV end-systole)
  const a4c = TTE_VIEWS.A4C.probe();
  const onA4c = (G, track) => {
    const o = track ? TTE_VIEWS.A4C.track(G.A) : [0, 0, 0];
    return { pos: add(a4c.pos, o), lat: a4c.lat, dir: a4c.dir, normal: a4c.normal };
  };
  const areaIn = (G, code, c, excl) => {
    const P = onA4c(G, true); let n = 0; const h = 0.1;
    const c0 = sub(c, mul(P.normal, dot(sub(c, P.pos), P.normal)));
    for (let i = -6; i <= 6; i += h) for (let j = -6; j <= 6; j += h) {
      const p = add(add(c0, mul(P.lat, i)), mul(P.dir, j));
      if (excl && (inCapsule(p, G.A.svc) || inCapsule(p, G.A.ivc))) continue;
      if (classify(p[0], p[1], p[2], G, path).tissue === code) n++;
    }
    return n * h * h;
  };
  m.raArea = areaIn(GES, TISSUE.RA, GES.A.ra.c, true);
  m.rvedArea = areaIn(GED, TISSUE.RV, GED.A.rv.c);
  const rvesArea = areaIn(GRES, TISSUE.RV, GRES.A.rv.c);
  m.rvfac = m.rvedArea > 0 ? (1 - rvesArea / m.rvedArea) * 100 : null;
  {
    const P = onA4c(GED, true);
    const w = inPlane(sub(GED.A.valves.mitral.c, GED.A.valves.tricuspid.c), P.normal);
    const onP = (p) => sub(p, mul(P.normal, dot(sub(p, P.pos), P.normal)));
    const c = onP([-3.5, GED.A.valves.tricuspid.c[1] - 1.0, 0]);
    const r = run(GED, sub(c, mul(w, 5)), w, isT(TISSUE.RV, TISSUE.VALVE), 9, 0, 0, path);
    m.rvd1 = r ? len(r) * 10 : null;
    // LV basal diameter on the same line, across the septum (the RV/LV basal
    // ratio, a category-A PH sign)
    // (the longest LV run beyond the septum, bridging chordae / trabeculae
    // gaps under 3 mm)
    let best = 0;
    for (let t0 = r ? r[1] + 0.2 : 99; t0 < 14;) {
      const l = run(GED, sub(c, mul(w, 5)), w, isT(TISSUE.LV, TISSUE.VALVE), 16, t0, 0.3, path);
      if (!l) break;
      best = Math.max(best, len(l)); t0 = l[1] + 0.05;
    }
    m.lvBasal = best > 0 ? best * 10 : null;
  }
  // TAPSE: lateral tricuspid annular excursion at the RV's end-systole
  { const a = GED.A.valves.tricuspid.lat, b = GRES.A.valves.tricuspid.lat; m.tapse = Math.hypot(...sub(a, b)) * 10; }

  // Doppler and haemodynamics
  const H = GED.hemo;
  m.avVmax = H.vAoPeak;
  m.avPeakGrad = 4 * H.vAoPeak ** 2;
  // mean gradient: the mean LV-aortic pressure difference over ejection (what a
  // traced CW envelope's mean 4v^2 estimates); AVA by continuity (SV / VTI)
  {
    // (AS: the traced CW envelope is the Bernoulli velocity of the instantaneous
    // pressure drop, vAS(t) = sqrt(dP/4), so its VTI integrates that)
    let dp = 0, s1 = 0, n = 0;
    for (let i = 0; i < 240; i++) {
      const h = hemodynamics(i / 240, path);
      if (h.Qao > 1) {
        dp += Math.max(0, h.Plv - h.Pao); n++;
        s1 += path.aorticStenosis && H.vAoPeak > 0 ? Math.min(1, Math.sqrt(Math.max(0, h.Plv - h.Pao) / 4) / H.vAoPeak) : h.Qao / sum.QaoMax;
      }
    }
    if (n) {
      m.avMeanGrad = dp / n;
      const vti = H.vAoPeak * 100 * (s1 / n) * sum.ejectTime;   // cm
      m.ava = vti > 0 ? sum.forwardSV / vti : null;
    }
  }
  m.mvEVel = H.vMitPeak;
  // stroke volumes: total (EDV - ESV) and forward (through the LVOT, what an
  // LVOT VTI x area measures, and what SVi and the flow state are judged by)
  m.svTotal = sum.SV; m.svFwd = sum.forwardSV;
  m.sbp = sum.PaoSys; m.dbp = sum.PaoDia; m.hr = sum.hr;
  // mitral stenosis: the valve area by the two echo methods, labelled by method:
  // planimetry (the modelled anatomic orifice, which the PSAX-MV image draws)
  // and pressure half-time (220 / PHT of the solved transmitral flow)
  if (path.mitralStenosis) {
    m.mvaPlan = MS_AREA[gradeOf(path)] || MS_AREA.severe;
    m.pht = sum.pht ? sum.pht * 1000 : null;
    m.mvaPht = m.pht ? 220 / m.pht : null;
    m.mvMeanGrad = sum.meanGradMV;
  }
  if (path.mr || sum.regurgVol > 1) {
    m.mrRf = sum.regurgFraction * 100; m.mrRvol = sum.regurgVol;
    // EROA = peak regurgitant flow / peak MR velocity (PISA at the jet's peak)
    const vMr = Math.sqrt(Math.max(0, sum.mrGradMax) / 4);
    m.mrEroa = vMr > 0 ? sum.QmrMax / (vMr * 100) : null;
    m.mrVmax = vMr || null;
  }
  m.trVmax = H.vTRPeak || null;
  m.ivc = 2 * (GED.A.ivc.rMax || GED.A.ivc.r) * 10;
  m.ivcCollapse = GED.A.ivc.collapse != null ? GED.A.ivc.collapse * 100 : null;
  m.rap = rapEstimate(GED.A.ivc);
  if (m.trVmax) m.pasp = 4 * m.trVmax ** 2 + m.rap;
  // tricuspid regurgitation, quantified as the image draws it: the colour vena
  // contracta is the regurgitant orifice's diameter, 2 sqrt(Atr / pi), clamped
  // to 2.4-9 mm as the TR colour jet in cardiac-model.js velocityAt is; EROA =
  // Atr; RVol and RF from the solved RV; the hepatic-vein (systemic venous
  // return) flow over systole: forward, blunted or reversed
  if (sum.trRegurgVol > 1) {
    m.trEroa = sum.Atr || null;
    m.trVc = sum.Atr > 0 ? 2 * Math.min(0.45, Math.max(0.12, Math.sqrt(sum.Atr / Math.PI))) * 10 : null;
    m.trRvol = sum.trRegurgVol;
    m.trRf = sum.RVSV > 0 ? sum.trRegurgVol / sum.RVSV * 100 : null;
    let qs = 0, n = 0, qd = 0, nd = 0;
    for (let ph = 0.10; ph <= 0.45; ph += 0.01) { qs += hemodynamics(ph, path).Qvr; n++; }
    for (let ph = 0.55; ph <= 0.75; ph += 0.01) { qd += hemodynamics(ph, path).Qvr; nd++; }
    qs /= n; qd /= nd;
    m.hvSystolic = qs < 0 ? 'reversed' : qs < qd ? 'blunted' : 'forward';
  }
  // restrictive VSD: peak velocity, LV-RV gradient and the RV systolic pressure
  // it implies (systolic arterial pressure - 4V^2, no LVOT obstruction)
  if (path.vsd && sum.vVsdPeak > 0) {
    m.vsdVmax = sum.vVsdPeak;
    m.vsdGrad = 4 * sum.vVsdPeak ** 2;
    m.rvspVsd = m.sbp - m.vsdGrad;
  }
  // secundum ASD: the modelled defect's two diameters (mm), short then long
  if (path.asd && LM.IAS && LM.IAS.asdR) m.asdSize = [2 * LM.IAS.asdR * 10, 2 * LM.IAS.asdRb * 10];

  // pericardial effusion: end-diastolic PLAX depth behind the LV posterior wall,
  // perpendicular to the wall (effusionDepth: the one number the panel, the
  // report and the teaching text quote)
  if (path.effusion) {
    const e = effusionDepth(path, GED);
    m.effusion = e ? e.depth : null;
    m.effusionAt = e;
  }
  // tamponade: the right-heart collapse and respiratory inflow variation of the
  // solved circulation (inspiratory vs expiratory steady states)
  if (path.tamponade) {
    const s = hemoSummary(path);
    m.tamponade = { raInv: s.raInvFrac, rvColl: s.rvCollapseFrac, mvResp: s.mvEResp, tvResp: s.tvEResp };
  }
  m.shunt = shuntLabel(path);
  // pulmonary-to-systemic flow ratio of a shunt (RVOT vs LVOT stroke volume)
  m.qpqs = m.shunt ? hemoSummary(path).QpQs : null;
  m.rwma = path.rwma || null;
  // regional wall motion (graded from the segmental strain) and, for a chronic
  // infarct, the end-diastolic thickness of the scar against the opposite wall:
  // radial calipers from the LV long axis at the mid-ventricular level through
  // the most affected mid segment and the segment opposite it
  m.wallMotion = wallMotion(path);
  if (m.wallMotion) {
    const mid = regionalStrain(path).segments.filter((s) => s.level === 1).reduce((a, s) => (s.strain > a.strain ? s : a));
    const A = GED.A, y = A.lv.apexY + 0.5 * (A.lv.M[1] - A.lv.apexY);
    const wallAt = (ang) => {
      const c = Math.cos(ang), s = Math.sin(ang);
      let endo = null;
      for (let t = 0.3; t < 7; t += 0.01) {
        if (endo == null) { if (lumenDist(c * t, y, s * t, A, 'LV') > 0) endo = t; } else if (lumenDist(c * t, y, s * t, A, 'LV_EPI') > 0) return (t - endo) * 10;
      }
      return null;
    };
    // (the thinnest wall over the segment's width; the remote wall opposite it)
    let scar = Infinity;
    for (let da = -0.6; da <= 0.61; da += 0.1) { const w = wallAt(mid.angle + da); if (w != null) scar = Math.min(scar, w); }
    m.scarWall = Number.isFinite(scar) ? scar : null; m.remoteWall = wallAt(mid.angle + Math.PI);
  }
  m.grade = gradeOf(path);
  m.esPhase = ES; m.rvEsPhase = rvEs;
  // linear measurements are reported (and graded) in whole millimetres, as a
  // sonographer reads them off the caliper
  for (const k of ['lvidd', 'lvids', 'ivsd', 'pwd', 'sov', 'stj', 'asc', 'rvd1', 'lvBasal', 'tapse', 'mapse', 'ivc', 'trVc', 'scarWall', 'remoteWall']) if (m[k] != null) m[k] = Math.round(m[k]);
  _cache.set(key, m);
  return m;
}

// ---- report model ------------------------------------------------------------------
const f0 = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(0));
const f1 = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(1));
const f2 = (v) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(2));

// ---- regional wall motion ------------------------------------------------------------
// One grade per AHA segment, from the model's segmental longitudinal strain
// (cardiac-model.js regionalStrain: the bullseye's own values) on the bullseye's
// colour scale: akinetic > -6 % (blue), hypokinetic -6 to -13 % (pale to pink),
// normal <= -13 % (red); systolic lengthening (> 0 %) is dyskinetic. The report,
// the bullseye readout and the teaching text all use this one grading.
export const WALL_MOTION_CUTS = { akinetic: -6, normal: -13 };
export function segmentMotion(strain) {
  if (strain > 0) return 'dyskinetic';
  return strain > WALL_MOTION_CUTS.akinetic ? 'akinetic' : strain > WALL_MOTION_CUTS.normal ? 'hypokinetic' : 'normal';
}
const RWMA_TERRITORY = {
  septal: 'LAD', anteroseptal: 'LAD', anterior: 'LAD', apical: 'LAD',
  lateral: 'circumflex', inferolateral: 'circumflex', posterior: 'circumflex', inferior: 'RCA',
};
const WM_NOUN = { dyskinetic: 'dyskinesis', akinetic: 'akinesis', hypokinetic: 'hypokinesis' };
const andList = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
// Segment names ('basal anteroseptal', ..., 'apex') -> 'the basal and mid
// anteroseptal segments, the apical septal segment and the apex' (levels that
// share the same walls are named together).
export function segmentPhrase(names) {
  const groups = [];
  for (const lv of ['basal', 'mid', 'apical']) {
    const walls = names.filter((n) => n.startsWith(lv + ' ')).map((n) => n.slice(lv.length + 1));
    if (!walls.length) continue;
    const gp = groups.find((x) => x.key === walls.join());
    if (gp) gp.levels.push(lv); else groups.push({ key: walls.join(), walls, levels: [lv] });
  }
  const parts = groups.map((gp) => {
    const n = gp.walls.length * gp.levels.length;
    const what = gp.levels.length === 1 && gp.levels[0] === 'apical' && gp.walls.length === 4 ? 'four apical' : `${andList(gp.levels)} ${andList(gp.walls)}`;
    return `the ${what} segment${n > 1 ? 's' : ''}`;
  });
  if (names.includes('apex')) parts.push('the apex');
  return andList(parts);
}
// The graded wall motion of an RWMA case: { region, territory, chronic, grade
// (segment name -> grade), akinetic/hypokinetic/dyskinetic (segment names),
// text: 'Akinesis of ...; hypokinesis of ... (LAD territory)' }, or null.
export function wallMotion(path = {}) {
  const rw = buildRwma(path);
  if (!rw) return null;
  const out = { region: rw.region, territory: RWMA_TERRITORY[rw.region] || 'LAD', chronic: rw.chronic, grade: {}, dyskinetic: [], akinetic: [], hypokinetic: [] };
  for (const s of regionalStrain(path).segments) {
    const gr = segmentMotion(s.strain);
    out.grade[s.name] = gr;
    if (gr !== 'normal') out[gr].push(s.name);
  }
  const SCORE = { normal: 1, hypokinetic: 2, akinetic: 3, dyskinetic: 4 };
  out.wmsi = Object.values(out.grade).reduce((a, gr) => a + SCORE[gr], 0) / Object.keys(out.grade).length;
  out.segments = ['dyskinetic', 'akinetic', 'hypokinetic'].filter((k) => out[k].length).map((k) => `${WM_NOUN[k]} of ${segmentPhrase(out[k])}`).join('; ');
  out.text = `${cap(out.segments)} (${out.territory} territory)`;
  return out;
}

// Patient defaults: the model is one idealised adult, 175 cm / 75 kg.
export const DEFAULT_PATIENT = { sex: 'male', age: 45, height: 175, weight: 75 };

// Grades every measurement and returns { patient, rows (grouped tables),
// findings (sentences per section), conclusion (list), learner } for the UI.
export function buildReport(path, patient = DEFAULT_PATIENT, learner = {}) {
  const m = measureModel(path);
  const sx = patient.sex === 'female' ? 'female' : 'male';
  const B = bsa(patient.height, patient.weight), Hm = patient.height / 100;
  const ix = (v) => (v == null ? null : v / B);
  const row = (label, value, unit, g, idx) => ({ label, value, unit, idx, ref: g ? g.range : '', level: g ? g.level : 'na', word: g ? g.word : '' });

  const lvedvi = ix(m.lvedv), lvesvi = ix(m.lvesv), lvmi = ix(m.lvmass), lavi = ix(m.lavol);
  const g = {
    lvidd: gradeGraded('lvidd', m.lvidd, sx), lvids: gradeGraded('lvids', m.lvids, sx),
    lvedvi: gradeGraded('lvedvi', lvedvi, sx), lvesvi: gradeGraded('lvesvi', lvesvi, sx),
    lvmi: gradeGraded('lvmi', lvmi, sx), ivsd: gradeNormal('ivsd', m.ivsd, sx), pwd: gradeNormal('pwd', m.pwd, sx),
    lvef: gradeLvef(m.lvef), lavi: gradeLavi(lavi),
    sovh: gradeNormal('sovh', m.sov / Hm, sx), stjh: gradeNormal('stjh', m.stj / Hm, sx), asch: gradeNormal('asch', m.asc / Hm, sx),
    rvd1: gradeNormal('rvd1', m.rvd1, sx), tapse: gradeLimit('tapse', m.tapse, sx), rvfac: gradeLimit('rvfac', m.rvfac, sx),
    rvedai: gradeLimit('rvedai', ix(m.rvedArea), sx), raArea: gradeLimit('raArea', m.raArea, sx), raAreai: gradeLimit('raAreai', ix(m.raArea), sx),
  };
  const geom = lvGeometry(m.rwt, lvmi, sx);
  const svi = ix(m.svFwd), lowFlow = svi != null && svi < AS_LOW_FLOW_SVI;
  const as = path.aorticStenosis ? gradeAs(m.avVmax, m.avMeanGrad, m.ava) : null;
  const asB = as ? asBands(m.avVmax, m.avMeanGrad, m.ava) : null;
  // MS graded by planimetry (the reference method); the PHT area beside it
  const ms = path.mitralStenosis ? gradeMs(m.mvaPlan) : null;
  const msPht = path.mitralStenosis && m.mvaPht != null ? gradeMs(m.mvaPht) : null;
  // regurgitation: integrated quantitative grade (the band two of three agree on)
  const mr = m.mrRf != null ? gradeRegurgQuant(MR_QUANT, { eroa: m.mrEroa, rvol: m.mrRvol, rf: m.mrRf }) : null;
  const tr = m.trRvol != null ? gradeRegurgQuant(TR_QUANT, { vc: m.trVc != null ? m.trVc / 10 : null, eroa: m.trEroa, rvol: m.trRvol }) : null;
  const trPrimary = path.tr && !path.rvpo;
  // PH probability: TR Vmax with the other echo PH signs by category (ESC/ERS 2022)
  const rvLv = m.rvd1 != null && m.lvBasal ? m.rvd1 / m.lvBasal : null;
  const tapseSpap = m.pasp && m.tapse != null ? m.tapse / m.pasp : null;
  const ivcPleth = m.ivc > PH_SIGNS.ivc && m.ivcCollapse != null && m.ivcCollapse < 50;
  const signs = [];
  if (rvLv != null && rvLv > PH_SIGNS.rvLvRatio) signs.push(['A', `RV/LV basal ratio ${f1(rvLv)}`]);
  if (tapseSpap != null && tapseSpap < PH_SIGNS.tapseSpap) signs.push(['B', `TAPSE/PASP ${f2(tapseSpap)} mm/mmHg`]);
  if (m.raArea != null && m.raArea > PH_SIGNS.raArea) signs.push(['C', `RA area ${f0(m.raArea)} cm²`]);
  if (ivcPleth) signs.push(['C', `IVC ${f0(m.ivc)} mm with < 50% collapse`]);
  const ph = m.trVmax ? phProbability(m.trVmax, { A: signs.some((s) => s[0] === 'A'), B: signs.some((s) => s[0] === 'B'), C: signs.some((s) => s[0] === 'C') }) : null;
  const signText = ph && ph.signCategories >= 2 ? `; supporting signs: ${signs.map((s) => s[1]).join(', ')}` : '';
  const trUnder = trPrimary && tr && tr.level === 'severe' ? ', which may underestimate in severe TR' : '';
  const eff = m.effusion != null ? effusionSize(m.effusion) : null;
  const glsOk = m.gls != null && m.gls <= GLS_NORMAL;
  const eaOk = m.ea != null && m.ea >= EA_NORMAL[0] && m.ea <= EA_NORMAL[1];
  const hr = Math.round(m.hr || 72);
  const svOk = !lowFlow;

  const rows = [
    { title: 'Left ventricle', rows: [
      row('IVSd', f0(m.ivsd), 'mm', g.ivsd), row('LVIDd', f0(m.lvidd), 'mm', g.lvidd),
      row('PWd', f0(m.pwd), 'mm', g.pwd), row('LVIDs', f0(m.lvids), 'mm', g.lvids),
      row('LVEDV', f0(m.lvedv), 'mL', g.lvedvi, `${f0(lvedvi)} mL/m²`), row('LVESV', f0(m.lvesv), 'mL', g.lvesvi, `${f0(lvesvi)} mL/m²`),
      row('LVEF', f0(m.lvef), '%', g.lvef),
      // forward stroke volume (LVOT): the flow state; total SV = EDV - ESV when a
      // regurgitation or shunt makes the two differ
      row('SV (forward, LVOT)', f0(m.svFwd), 'mL', { range: `SVi ≥ ${AS_LOW_FLOW_SVI}`, level: svOk ? 'normal' : 'abnormal', word: svOk ? 'normal flow' : 'low flow' }, `${f0(svi)} mL/m²`),
      ...(Math.abs(m.svTotal - m.svFwd) > 2 ? [row('SV (total, EDV − ESV)', f0(m.svTotal), 'mL', null, `${f0(ix(m.svTotal))} mL/m²`)] : []),
      row('LV mass', f0(m.lvmass), 'g', g.lvmi, `${f0(lvmi)} g/m²`),
      row('RWT', f2(m.rwt), '', { range: '≤ 0.42', level: m.rwt > 0.42 ? 'mild' : 'normal', word: geom || '' }),
      row('GLS', f1(m.gls), '%', { range: `≤ ${GLS_NORMAL}`, level: glsOk ? 'normal' : 'abnormal', word: glsOk ? 'normal' : 'reduced' }),
      // (ASE/EACVI 2015 wall motion score index: 1 normal, 2 hypokinetic,
      // 3 akinetic, 4 dyskinetic, averaged over the 17 segments)
      ...(m.wallMotion ? [row('Wall motion score index', f2(m.wallMotion.wmsi), '', { range: '1.00', level: m.wallMotion.wmsi > 1 ? 'abnormal' : 'normal', word: `${m.wallMotion.akinetic.length} akinetic, ${m.wallMotion.hypokinetic.length} hypokinetic` })] : []),
      row('MAPSE', f0(m.mapse), 'mm', { range: '≥ 10', level: m.mapse >= 10 ? 'normal' : 'abnormal', word: m.mapse >= 10 ? 'normal' : 'reduced' }),
      // (in mitral stenosis the inflow E/A reflects the valve, not LV filling)
      ...(path.mitralStenosis ? [] : [row('E/A', f1(m.ea), '', { range: `${EA_NORMAL[0]}–${EA_NORMAL[1]}`, level: eaOk ? 'normal' : 'abnormal', word: eaOk ? 'normal' : (m.ea < EA_NORMAL[0] ? 'low' : 'high') })]),
    ] },
    { title: 'Atria', rows: [
      row('LA volume', f0(m.lavol), 'mL', g.lavi, `${f0(lavi)} mL/m²`),
      row('RA area', f1(m.raArea), 'cm²', g.raArea, `${f1(ix(m.raArea))} cm²/m²`),
    ] },
    { title: 'Right ventricle', rows: [
      row('RVD1 (base)', f0(m.rvd1), 'mm', g.rvd1),
      row('RV/LV basal ratio', f2(rvLv), '', { range: '≤ 1.0', level: rvLv != null && rvLv > 1 ? 'abnormal' : 'normal', word: rvLv != null && rvLv > 1 ? 'RV dominant' : 'normal' }),
      row('RVED area', f1(m.rvedArea), 'cm²', g.rvedai, `${f1(ix(m.rvedArea))} cm²/m²`),
      row('RV FAC', f0(m.rvfac), '%', g.rvfac), row('TAPSE', f0(m.tapse), 'mm', g.tapse),
    ] },
    { title: 'Aorta', rows: [
      row('Sinus of Valsalva', f0(m.sov), 'mm', g.sovh, `${f1(m.sov / Hm)} mm/m`),
      row('Sino-tubular junction', f0(m.stj), 'mm', g.stjh, `${f1(m.stj / Hm)} mm/m`),
      row('Proximal ascending', f0(m.asc), 'mm', g.asch, `${f1(m.asc / Hm)} mm/m`),
    ] },
    { title: 'Doppler', rows: [
      row('AV Vmax', f1(m.avVmax), 'm/s', { range: '< 2.5', level: as ? as.level : (m.avVmax < 2.5 ? 'normal' : 'mild'), word: as ? as.word : '' }),
      row('AV mean gradient', f0(m.avMeanGrad), 'mmHg', as ? { range: '< 20', level: AS_GRADES[asB.mean].level, word: asB.mean >= 3 ? 'severe range' : asB.mean === 2 ? 'moderate range' : 'mild range' } : null),
      row('AVA (continuity)', f2(m.ava), 'cm²', as ? { range: '> 1.5', level: AS_GRADES[asB.ava].level, word: asB.ava >= 3 ? 'severe range' : asB.ava === 2 ? 'moderate range' : 'mild range' } : null),
      row('MV E velocity', f1(m.mvEVel), 'm/s', null),
      ...(m.mvaPlan != null ? [
        row('MVA (planimetry)', f2(m.mvaPlan), 'cm²', ms ? { range: '> 1.5', level: ms.level, word: ms.word } : null),
        row('MVA (pressure half-time, 220/PHT)', f2(m.mvaPht), 'cm²', msPht ? { range: '> 1.5', level: msPht.level, word: msPht.word } : null, m.pht != null ? `PHT ${f0(m.pht)} ms` : ''),
        row('MV mean gradient', f1(m.mvMeanGrad), 'mmHg', null, `HR ${hr} bpm`)] : []),
      ...(mr ? [
        row('MR EROA (PISA)', f2(m.mrEroa), 'cm²', mr.parts.eroa ? { range: '< 0.20', level: MR_QUANT.levels[mr.parts.eroa.band], word: mr.parts.eroa.word } : null),
        row('MR regurgitant volume', f0(m.mrRvol), 'mL', { range: '< 30', level: MR_QUANT.levels[mr.parts.rvol.band], word: mr.parts.rvol.word }),
        row('MR regurgitant fraction', f0(m.mrRf), '%', { range: '< 30', level: MR_QUANT.levels[mr.parts.rf.band], word: mr.parts.rf.word })] : []),
      ...(tr ? [
        row('TR vena contracta', f0(m.trVc), 'mm', tr.parts.vc ? { range: '< 3', level: TR_QUANT.levels[tr.parts.vc.band], word: tr.parts.vc.word } : null),
        row('TR EROA', f2(m.trEroa), 'cm²', tr.parts.eroa ? { range: '< 0.20', level: TR_QUANT.levels[tr.parts.eroa.band], word: tr.parts.eroa.word } : null),
        row('TR regurgitant volume', f0(m.trRvol), 'mL', { range: '< 30', level: TR_QUANT.levels[tr.parts.rvol.band], word: tr.parts.rvol.word }),
        row('Hepatic-vein systolic flow', m.hvSystolic || '—', '', { range: 'forward', level: m.hvSystolic === 'forward' ? 'normal' : 'abnormal', word: m.hvSystolic === 'reversed' ? 'severe TR sign' : m.hvSystolic === 'blunted' ? 'blunted' : 'normal' })] : []),
      ...(m.trVmax ? [row('TR Vmax', f1(m.trVmax), 'm/s', { range: '≤ 2.8', level: ph.level, word: `${ph.word} probability of PH` }),
        row('Est. PASP', f0(m.pasp), 'mmHg', null)] : []),
      ...(m.vsdVmax ? [row('VSD Vmax (LV→RV)', f1(m.vsdVmax), 'm/s', { range: '≥ 4 restrictive', level: 'mild', word: m.vsdVmax >= 4 ? 'restrictive' : 'non-restrictive' }, `gradient ${f0(m.vsdGrad)} mmHg`),
        row('Est. RVSP (SBP − 4V²)', f0(m.rvspVsd), 'mmHg', null, `SBP ${f0(m.sbp)} mmHg`)] : []),
      row('IVC', f0(m.ivc), 'mm', { range: `≤ ${IVC_NORMAL_MAX * 10}`, level: m.ivc <= IVC_NORMAL_MAX * 10 ? 'normal' : 'abnormal', word: `RAP ~${m.rap} mmHg` }),
    ] },
  ];
  if (eff) rows.push({ title: 'Pericardium', rows: [row('Effusion depth (PLAX)', f1(m.effusion), 'cm', { range: 'none', level: eff.level, word: eff.word })] });

  // ---- findings (BSE order: LV, RV, atria, valves, aorta, pericardium, IVC) ----
  const F = [];
  const lvSize = g.lvidd.level === 'normal' && g.lvedvi.level === 'normal' ? 'Normal LV size' : `LV ${g.lvedvi.level !== 'normal' ? g.lvedvi.word : g.lvidd.word} (LVEDVi ${f0(lvedvi)} mL/m², LVIDd ${f0(m.lvidd)} mm)`;
  // (a chronic infarct: the akinetic wall is a thinned, echo-bright scar)
  const wm = m.wallMotion, scar = wm && wm.chronic && m.scarWall != null;
  const wall = g.ivsd.level === 'normal' && g.pwd.level === 'normal' ? `normal wall thickness${scar ? ' outside the infarct scar' : ''}` : `increased wall thickness (IVSd ${f0(m.ivsd)} mm, PWd ${f0(m.pwd)} mm)`;
  const scarText = scar ? ` The akinetic wall is thinned (${f0(m.scarWall)} mm at end-diastole, ${f0(m.remoteWall)} mm opposite) and echo-bright: an old (healed) transmural infarct.` : '';
  F.push({ section: 'Left ventricle', text: `${lvSize} with ${wall}${geom && geom !== 'normal geometry' ? `; ${geom}` : ''}. LVEF ${f0(m.lvef)}% (${g.lvef.word})${m.gls != null ? `, GLS ${f1(m.gls)}%` : ''}. ${wm ? `Regional wall motion: ${wm.segments} (${wm.territory} territory), wall motion score index ${f2(wm.wmsi)}.${scarText}` : 'No regional wall motion abnormality.'} Forward stroke volume ${f0(m.svFwd)} mL (SVi ${f0(svi)} mL/m²${lowFlow ? ', low flow' : ''}).${path.mitralStenosis ? '' : ` Mitral inflow E/A ${f1(m.ea)}.`}` });
  // (an RV below the normal basal diameter — compressed and underfilled, as in
  // tamponade — is small, not dilated: like a small LV, not a conclusion item)
  const rvOk = g.rvd1.level !== 'high' && g.tapse.level === 'normal' && g.rvfac.level === 'normal';
  const rvSize = g.rvd1.level === 'high' ? 'dilated' : g.rvd1.level === 'low' ? 'small' : 'normal size';
  F.push({ section: 'Right ventricle', text: rvOk && g.rvd1.level !== 'low' ? `Normal RV size and systolic function (RVD1 ${f0(m.rvd1)} mm, TAPSE ${f0(m.tapse)} mm, FAC ${f0(m.rvfac)}%).`
    : `RV ${rvSize} (RVD1 ${f0(m.rvd1)} mm, RV/LV ${f1(rvLv)}); TAPSE ${f0(m.tapse)} mm, FAC ${f0(m.rvfac)}%${g.tapse.level !== 'normal' || g.rvfac.level !== 'normal' ? ' — impaired RV systolic function' : ' — preserved RV systolic function'}.` });
  const asdSz = m.asdSize ? ` (${f0(m.asdSize[0])} × ${f0(m.asdSize[1])} mm)` : '';
  F.push({ section: 'Atria', text: `LA ${g.lavi.word} (LAVi ${f0(lavi)} mL/m²). RA ${g.raArea.level === 'normal' ? 'normal size' : 'dilated'} (area ${f1(m.raArea)} cm²).${m.shunt && path.asd ? ` ${cap(m.shunt.label)}${asdSz} with left-to-right shunt across the interatrial septum${m.qpqs ? ` (Qp:Qs ${f1(m.qpqs)})` : ''}.` : ''}` });
  const flowWords = `${lowFlow ? 'low' : 'normal'} flow (SVi ${f0(svi)} mL/m², LVEF ${f0(m.lvef)}%)`;
  const asDiscord = as && asB.ava >= 3 && as.level !== 'severe';
  F.push({ section: 'Aortic valve', text: as ? `${cap(as.word)}: Vmax ${f1(m.avVmax)} m/s, mean gradient ${f0(m.avMeanGrad)} mmHg, AVA ${f2(m.ava)} cm² (continuity); ${flowWords}.${asDiscord ? ` The AVA is in the severe range but the gradient is not: ${lowFlow ? 'with low flow and preserved LVEF, paradoxical low-flow, low-gradient severe AS is possible — check the LVOT diameter and consider CT calcium scoring' : 'check the LVOT diameter'}.` : ''}` : `Trileaflet, opens well. Vmax ${f1(m.avVmax)} m/s. No aortic stenosis or regurgitation.` });
  const mvParts = [];
  if (ms) mvParts.push(`${cap(ms.word)}: MVA ${f2(m.mvaPlan)} cm² by planimetry, ${f2(m.mvaPht)} cm² by pressure half-time (PHT ${f0(m.pht)} ms); mean gradient ${f1(m.mvMeanGrad)} mmHg at ${hr} bpm`);
  const mrLabel = mr ? `${cap(mr.word)}${path.mr ? '' : ' functional'} mitral regurgitation` : '';
  const mrNote = mr && lowFlow && mr.parts.rf && mr.parts.rf.band > mr.band ? `; the RF is raised by the low forward flow, SVi ${f0(svi)} mL/m²` : '';
  if (mr) mvParts.push(`${mrLabel} (EROA ${f2(m.mrEroa)} cm², regurgitant volume ${f0(m.mrRvol)} mL, regurgitant fraction ${f0(m.mrRf)}%${mrNote})`);
  F.push({ section: 'Mitral valve', text: mvParts.length ? `${mvParts.join('. ')}.` : 'Structurally normal; no significant regurgitation or stenosis.' });
  const hvText = m.hvSystolic === 'reversed' ? 'systolic hepatic-vein flow reversal' : m.hvSystolic === 'blunted' ? 'blunted systolic hepatic-vein flow' : 'systolic-dominant hepatic-vein flow';
  const trQuant = tr ? `vena contracta ${f0(m.trVc)} mm, EROA ${f2(m.trEroa)} cm², regurgitant volume ${f0(m.trRvol)} mL` : '';
  const trWord = tr ? `${cap(tr.word)} ${trPrimary ? '' : 'functional '}tricuspid regurgitation (${trQuant}; ${hvText})` : path.tr ? `${path.rvpo ? 'Functional' : cap(m.grade)} tricuspid regurgitation` : 'Tricuspid regurgitation';
  F.push({ section: 'Tricuspid & pulmonary valves', text: m.trVmax ? `${trWord}. TR Vmax ${f1(m.trVmax)} m/s; estimated PASP ${f0(m.pasp)} mmHg (RAP ${m.rap} mmHg)${trUnder}. ${cap(ph.word)} echocardiographic probability of pulmonary hypertension${signText}.` : 'Normal tricuspid and pulmonary valves; insufficient TR to estimate PASP.' });
  if (m.shunt && path.vsd) F.push({ section: 'Ventricular septum', text: `${cap(m.shunt.label)} with left-to-right flow${m.vsdVmax ? `: peak velocity ${f1(m.vsdVmax)} m/s (LV–RV gradient ${f0(m.vsdGrad)} mmHg), estimated RVSP ${f0(m.rvspVsd)} mmHg (SBP ${f0(m.sbp)} − 4V²)` : ''}${m.qpqs ? `; Qp:Qs ${f1(m.qpqs)}` : ''}.` });
  // aorta: each segment against its height-indexed upper limit; a dilated
  // segment goes into the conclusion ("mildly" below 45 mm, the diameter at
  // which concomitant replacement is considered at valve surgery)
  const aoSeg = [['sinuses', m.sov, g.sovh, 'sovh'], ['sino-tubular junction', m.stj, g.stjh, 'stjh'], ['proximal ascending aorta', m.asc, g.asch, 'asch']];
  const aoUp = aoSeg.filter((s) => s[2].level === 'high');
  const aoOk = !aoUp.length && [g.sovh, g.stjh, g.asch].every((x) => x.level === 'normal');
  const uln = (k) => NORMAL[k][sx][1];
  F.push({ section: 'Aorta', text: aoOk ? `Normal aortic root and proximal ascending aorta (sinus ${f0(m.sov)} mm, STJ ${f0(m.stj)} mm, ascending ${f0(m.asc)} mm).`
    : cap(`${aoSeg.map((s) => `${s[0]} ${f0(s[1])} mm (${f1(s[1] / Hm)} mm/m)${s[2].level === 'high' ? `, dilated (upper limit ${uln(s[3])} mm/m)` : s[2].level === 'low' ? ', below normal' : ', normal'}`).join('; ')}.`) });
  const tp = m.tamponade;
  const tpText = tp ? ` Features of tamponade: RA free-wall inversion for ${f0(tp.raInv * 100)}% of the cycle, RV early-diastolic collapse, plethoric IVC; respiratory variation of mitral E ${f0(tp.mvResp)}% and tricuspid E ${f0(tp.tvResp)}%.` : '';
  F.push({ section: 'Pericardium', text: eff ? `${cap(eff.word)} pericardial effusion (${f1(m.effusion)} cm posteriorly in PLAX).${tpText}` : 'No pericardial effusion.' });
  F.push({ section: 'IVC', text: `IVC ${f0(m.ivc)} mm${m.ivcCollapse != null ? ` with ${f0(m.ivcCollapse)}% inspiratory collapse` : ''}; estimated RA pressure ${m.rap} mmHg.` });

  // ---- conclusion: abnormal findings first, most important first ----
  // (the primary lesion leads: valve lesions, then a shunt or TR or tamponade is
  // moved to the top; the chamber changes it causes follow as its consequences)
  const C = [];
  if (as) {
    const pattern = as.level === 'severe' ? `${lowFlow ? 'low-flow' : 'normal-flow'} high-gradient` : '';
    C.push(asDiscord
      ? `${cap(as.word)} by Vmax ${f1(m.avVmax)} m/s and mean gradient ${f0(m.avMeanGrad)} mmHg, but AVA ${f2(m.ava)} cm² is in the severe range: discordant grading with ${flowWords}. Check the LVOT diameter; ${lowFlow ? 'paradoxical low-flow, low-gradient severe AS is possible (consider CT calcium scoring).' : 'state the discordance.'}`
      : `${cap(as.word)}${pattern ? `, ${pattern}` : ''} (Vmax ${f1(m.avVmax)} m/s, mean gradient ${f0(m.avMeanGrad)} mmHg, AVA ${f2(m.ava)} cm²; ${pattern ? '' : `${lowFlow ? 'low' : 'normal'} flow, `}SVi ${f0(svi)} mL/m², LVEF ${f0(m.lvef)}%).`);
  }
  if (ms) C.push(`${cap(ms.word)} (MVA ${f2(m.mvaPlan)} cm² by planimetry, ${f2(m.mvaPht)} cm² by pressure half-time; mean gradient ${f1(m.mvMeanGrad)} mmHg at ${hr} bpm).`);
  if (mr && path.mr) C.push(`${mrLabel} (EROA ${f2(m.mrEroa)} cm², RVol ${f0(m.mrRvol)} mL, RF ${f0(m.mrRf)}%).`);
  if (wm) C.push(`Regional wall motion abnormality in the ${wm.territory} territory: ${wm.segments}.${scar ? ` The akinetic wall is thinned (${f0(m.scarWall)} mm) and echo-bright: old (healed) transmural infarction.` : ''}`);
  if (g.lvef.level !== 'normal') C.push(`${cap(g.lvef.word)} LV systolic function, LVEF ${f0(m.lvef)}%.`);
  const load = path.vsd && m.shunt ? ', volume load from the shunt' : '';
  if (g.lvedvi.level !== 'normal' && g.lvedvi.level !== 'low') C.push(`${cap(g.lvedvi.word)} LV (LVEDVi ${f0(lvedvi)} mL/m²${load}).`);
  if (geom && geom !== 'normal geometry') C.push(`LV ${geom}.`);
  if (mr && !path.mr) C.push(`${mrLabel} (EROA ${f2(m.mrEroa)} cm², RVol ${f0(m.mrRvol)} mL, RF ${f0(m.mrRf)}%${mrNote}).`);
  if (g.lavi.level !== 'normal') C.push(`${cap(g.lavi.word)} left atrium (LAVi ${f0(lavi)} mL/m²${load}).`);
  const phItem = ph && (ph.level !== 'normal' || trUnder) ? `${cap(ph.word)} echocardiographic probability of pulmonary hypertension (TR Vmax ${f1(m.trVmax)} m/s, PASP ~${f0(m.pasp)} mmHg${trUnder}${signText}).` : null;
  if (phItem && !path.asd) C.push(phItem);
  if (!rvOk) {
    const rvBits = [];
    if (g.rvd1.level === 'high') rvBits.push(`RV dilatation (RVD1 ${f0(m.rvd1)} mm)`);
    if (g.tapse.level !== 'normal' || g.rvfac.level !== 'normal') rvBits.push(`impaired RV systolic function (TAPSE ${f0(m.tapse)} mm, FAC ${f0(m.rvfac)}%)`);
    else if (g.rvd1.level === 'high') rvBits.push(`preserved systolic function (TAPSE ${f0(m.tapse)} mm, FAC ${f0(m.rvfac)}%)`);
    C.push(`${cap(rvBits.join(' with '))}${path.asd && m.shunt ? ', volume load from the shunt' : ''}.`);
  }
  if (aoUp.length) {
    const maxMm = Math.max(...aoUp.map((s) => s[1]));
    C.push(`${maxMm < 45 ? 'Mildly dilated' : 'Dilated'} ${aoUp.map((s) => `${s[0]}, ${f0(s[1])} mm (${f1(s[1] / Hm)} mm/m)`).join('; ')}${path.aorticStenosis ? ': with aortic stenosis, look for a bicuspid valve and follow it up' : ''}.`);
  }
  if (m.shunt && path.vsd) {
    C.unshift(`${cap(m.shunt.label)}, left-to-right${m.vsdVmax ? ` (peak velocity ${f1(m.vsdVmax)} m/s, LV–RV gradient ~${f0(m.vsdGrad)} mmHg; estimated RVSP ~${f0(m.rvspVsd)} mmHg from SBP ${f0(m.sbp)} − 4V²)` : ''}${m.qpqs ? `, Qp:Qs ${f1(m.qpqs)}` : ''}.`);
  } else if (m.shunt && path.asd) {
    const pa = m.pasp ? `estimated PASP ~${f0(m.pasp)} mmHg (TR Vmax ${f1(m.trVmax)} m/s; ${ph.word} echocardiographic probability of pulmonary hypertension)` : 'PASP not estimable (insufficient TR)';
    C.unshift(`${cap(m.shunt.label)}${asdSz}, left-to-right shunt${m.qpqs ? `, Qp:Qs ${f1(m.qpqs)}` : ''}; ${pa}.`);
  } else if (m.shunt) C.push(`${cap(m.shunt.label)}${m.qpqs ? ` (Qp:Qs ${f1(m.qpqs)})` : ''}.`);
  if (trPrimary && tr) {
    const sup = [];
    if (g.raArea.level !== 'normal') sup.push(`a dilated RA (${f0(m.raArea)} cm²)`);
    if (m.ivc > IVC_NORMAL_MAX * 10) sup.push(`a dilated IVC (${f0(m.ivc)} mm${m.ivcCollapse != null && m.ivcCollapse < 50 ? ', < 50% collapse' : ''})`);
    C.unshift(`${cap(tr.word)} tricuspid regurgitation (${trQuant}${m.hvSystolic !== 'forward' ? `, ${hvText}` : ''})${sup.length ? `, with ${sup.join(' and ')}` : ''}.`);
  } else if (path.tr && !path.rvpo) C.unshift(`${cap(m.grade)} tricuspid regurgitation.`);
  if (eff && tp) C.unshift(`${cap(eff.word)} pericardial effusion (${f1(m.effusion)} cm) with echocardiographic features of tamponade (RA inversion, RV diastolic collapse, plethoric IVC, mitral E variation ${f0(tp.mvResp)}%, tricuspid E ${f0(tp.tvResp)}%). Tamponade is a clinical diagnosis.`);
  else if (eff) C.push(`${cap(eff.word)} pericardial effusion (${f1(m.effusion)} cm).`);
  if (!C.length) C.push('Structurally normal heart. Normal biventricular size and systolic function. No significant valve disease.');

  // learner measurements, compared with the model's own values
  const L = [];
  if (learner.ef != null && Number.isFinite(learner.ef)) L.push({ label: 'Your Simpson EF', value: `${f0(learner.ef)}%`, truth: `${f0(m.lvef)}%`, diff: learner.ef - m.lvef, tol: 6 });
  if (learner.distCm != null && Number.isFinite(learner.distCm)) L.push({ label: 'Your caliper', value: `${f1(learner.distCm * 10)} mm`, truth: '', diff: null });

  return { patient: { ...patient, bsa: B }, rows, findings: F, conclusion: C, learner: L, source: REF_SOURCE, m };
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ---- templates ---------------------------------------------------------------------
// Report scaffolds a learner completes in their own words. {KEY} placeholders
// are filled from the measurements; [square brackets] mark judgements the
// learner must make from the images (left for them on purpose).
export const TEMPLATES = {
  blank: { name: 'Blank structured report', text:
`Indication: [ ]
Rhythm: [ ]   Image quality: [ ]

Left ventricle: [size], [wall thickness]. LVEF {LVEF}% by [method]. [Regional wall motion]. [Diastolic function].
Right ventricle: [size]. TAPSE {TAPSE} mm, FAC {RVFAC}%.
Atria: LAVi {LAVI} mL/m². RA area {RAAREA} cm².
Aortic valve: [morphology]. Vmax {AVVMAX} m/s.
Mitral valve: [morphology], [regurgitation/stenosis].
Tricuspid / pulmonary: [ ]. TR Vmax [ ] m/s.
Aorta: sinus {SOV} mm, STJ {STJ} mm, ascending {ASC} mm.
Pericardium: [ ].   IVC: {IVC} mm, [collapse].

Conclusion:
1. [ ]` },
  normal: { name: 'Normal study', text:
`Left ventricle: normal size (LVIDd {LVIDD} mm, LVEDVi {LVEDVI} mL/m²) and wall thickness (IVSd {IVSD} mm, PWd {PWD} mm). LVEF {LVEF}% (Simpson's biplane). No regional wall motion abnormality. Normal diastolic function (E/A {EA}).
Right ventricle: normal size and systolic function (TAPSE {TAPSE} mm, FAC {RVFAC}%).
Atria: normal LA (LAVi {LAVI} mL/m²) and RA size.
Valves: structurally and functionally normal. No significant regurgitation or stenosis.
Aorta: normal root and proximal ascending aorta (sinus {SOV} mm).
Pericardium: no effusion. IVC {IVC} mm with > 50% collapse (RAP ~3 mmHg).

Conclusion:
1. Structurally normal heart with normal biventricular size and systolic function (LVEF {LVEF}%).` },
  as: { name: 'Aortic stenosis', text:
`Aortic valve: [calcified / restricted cusps, number of cusps]. Vmax {AVVMAX} m/s, mean gradient {AVMEAN} mmHg, AVA {AVA} cm² (continuity, LVOT [ ] mm).
Left ventricle: wall thickness IVSd {IVSD} mm, PWd {PWD} mm — [geometry]. LVEF {LVEF}%.
Check: [low-flow state? SVi = SV / BSA]  [aortic regurgitation]  [ascending aorta {ASC} mm].

Conclusion:
1. [Grade] aortic stenosis (Vmax {AVVMAX} m/s, mean gradient {AVMEAN} mmHg, AVA {AVA} cm²).
2. LV [geometry], LVEF {LVEF}%.` },
  mr: { name: 'Mitral regurgitation', text:
`Mitral valve: [leaflet morphology: prolapse / flail / restriction, which scallop]. Jet [central / eccentric, direction].
Quantification: regurgitant fraction {MRRF}%, regurgitant volume {MRRVOL} mL. [Vena contracta, PISA EROA, pulmonary-vein flow].
Left ventricle: LVEDVi {LVEDVI} mL/m², LVESVi {LVESVI} mL/m², LVEF {LVEF}%.
Left atrium: LAVi {LAVI} mL/m².

Conclusion:
1. [Grade] [primary / secondary] mitral regurgitation (RF {MRRF}%, RVol {MRRVOL} mL).
2. LV [size], LVEF {LVEF}%; LA [size].` },
  ms: { name: 'Mitral stenosis', text:
`Mitral valve: [rheumatic thickening, commissural fusion, doming anterior leaflet, subvalvular involvement].
MVA {MVA} cm² (planimetry), {MVAPHT} cm² (pressure half-time, PHT {PHT} ms); mean gradient {MVMEAN} mmHg at HR {HR} bpm.
Left atrium: LAVi {LAVI} mL/m². [LAA thrombus?]
Pulmonary pressure: TR Vmax [ ] m/s, PASP [ ] mmHg.

Conclusion:
1. [Grade] rheumatic mitral stenosis (MVA {MVA} cm², mean gradient {MVMEAN} mmHg).
2. [LA dilatation]  [pulmonary hypertension probability].` },
  dcm: { name: 'Dilated cardiomyopathy', text:
`Left ventricle: [dilated], LVIDd {LVIDD} mm, LVEDVi {LVEDVI} mL/m². Global hypokinesis. LVEF {LVEF}% (Simpson's biplane), GLS {GLS}%.
Wall thickness IVSd {IVSD} mm, PWd {PWD} mm. [Thrombus at apex?]
Mitral valve: [functional MR from annular dilatation / tenting], RF {MRRF}%.
Right ventricle: TAPSE {TAPSE} mm, FAC {RVFAC}%.
Atria: LAVi {LAVI} mL/m².

Conclusion:
1. [Dilated] LV with [severely impaired] systolic function, LVEF {LVEF}%.
2. [Grade] functional mitral regurgitation.  3. [RV function]` },
  rwma: { name: 'Regional wall motion abnormality', text:
`Left ventricle: normal size. Regional wall motion: [segments, AHA 17-segment model, hypokinetic / akinetic / dyskinetic] — [coronary territory].
LVEF {LVEF}% (Simpson's biplane). GLS {GLS}% [pattern on bullseye].
[Complications: thrombus, aneurysm, VSD, MR, effusion]

Conclusion:
1. Regional wall motion abnormality in the [ ] territory, LVEF {LVEF}%.` },
  effusion: { name: 'Pericardial effusion', text:
`Pericardium: [global / localised] pericardial effusion, maximal diastolic depth {EFFUSION} cm [location].
Haemodynamics: [RA / RV diastolic collapse]  [respiratory variation in mitral / tricuspid inflow]  IVC {IVC} mm [plethoric?].
[Fibrin strands / echogenic content]

Conclusion:
1. [Size] pericardial effusion ({EFFUSION} cm), [with / without] echocardiographic features of tamponade.` },
  vsd: { name: 'Ventricular septal defect', text:
`Ventricular septum: [location: perimembranous / muscular] defect, [size] mm, left-to-right flow, peak velocity [ ] m/s (LV–RV gradient [ ] mmHg).
Left ventricle: LVEDVi {LVEDVI} mL/m² [volume load?]. LVEF {LVEF}%.
Right ventricle / pulmonary pressure: [ ].

Conclusion:
1. [Restrictive] [type] VSD with left-to-right shunt.` },
  asd: { name: 'Atrial septal defect', text:
`Interatrial septum: [secundum / primum / sinus venosus] defect, [size] mm, [rims], left-to-right flow on colour Doppler.
Right heart: RVD1 {RVD1} mm, RVED area {RVEDAREA} cm², RA area {RAAREA} cm² [volume load?]. TAPSE {TAPSE} mm.
Pulmonary pressure: TR Vmax [ ] m/s.

Conclusion:
1. [Type] atrial septal defect with left-to-right shunt.  2. [RV dilatation]` },
  tr: { name: 'Tricuspid regurgitation', text:
`Tricuspid valve: [leaflet morphology, annular diameter]. TR [grade] (vena contracta [ ] mm, hepatic-vein flow [ ]).
TR Vmax {TRVMAX} m/s; estimated PASP {PASP} mmHg (RAP from IVC {IVC} mm).
Right heart: RVD1 {RVD1} mm, RA area {RAAREA} cm², TAPSE {TAPSE} mm.

Conclusion:
1. [Grade] tricuspid regurgitation. TR Vmax {TRVMAX} m/s — [probability] of pulmonary hypertension.` },
  phtn: { name: 'Pulmonary hypertension', text:
`Right ventricle: [dilated], RVD1 {RVD1} mm, RVED area {RVEDAREA} cm². [Septal flattening / D-shaped LV in PSAX]. TAPSE {TAPSE} mm, FAC {RVFAC}%.
TR Vmax {TRVMAX} m/s; estimated PASP {PASP} mmHg (RAP {RAP} mmHg).
Additional PH signs: [RV/LV basal ratio > 1, PA diameter > 25 mm, RVOT acceleration time < 105 ms, IVC > 21 mm].
RA area {RAAREA} cm².

Conclusion:
1. [High] echocardiographic probability of pulmonary hypertension (TR Vmax {TRVMAX} m/s, PASP ~{PASP} mmHg).
2. [RV dilatation and systolic function].` },
};
// the template that matches each pathology key in the UI
export const TEMPLATE_FOR = { normal: 'normal', as: 'as', mr: 'mr', ms: 'ms', dcm: 'dcm', rwma: 'rwma', effusion: 'effusion', tamponade: 'effusion', vsd: 'vsd', asd: 'asd', tr: 'tr', phtn: 'phtn' };

export function fillTemplate(key, rep) {
  const t = TEMPLATES[key] || TEMPLATES.blank, m = rep.m, B = rep.patient.bsa;
  const V = {
    LVEF: f0(m.lvef), LVIDD: f0(m.lvidd), IVSD: f0(m.ivsd), PWD: f0(m.pwd), LVEDVI: f0(m.lvedv / B), LVESVI: f0(m.lvesv / B),
    EA: f1(m.ea), GLS: f1(m.gls), TAPSE: f0(m.tapse), RVFAC: f0(m.rvfac), RVD1: f0(m.rvd1), RVEDAREA: f1(m.rvedArea),
    LAVI: f0(m.lavol / B), RAAREA: f1(m.raArea), AVVMAX: f1(m.avVmax), AVMEAN: f0(m.avMeanGrad), AVA: f2(m.ava),
    MVA: f2(m.mvaPlan), MVAPHT: f2(m.mvaPht), PHT: f0(m.pht), HR: f0(m.hr), SVI: f0(m.svFwd / B), MVMEAN: f1(m.mvMeanGrad), MRRF: f0(m.mrRf), MRRVOL: f0(m.mrRvol), TRVMAX: f1(m.trVmax), PASP: f0(m.pasp),
    RAP: f0(m.rap), IVC: f0(m.ivc), SOV: f0(m.sov), STJ: f0(m.stj), ASC: f0(m.asc), EFFUSION: f1(m.effusion),
  };
  return t.text.replace(/\{([A-Z0-9]+)\}/g, (s, k) => (k in V ? V[k] : s));
}

// ---- plain-text rendering (for copy / download) --------------------------------------
export function reportText(rep, writeUp = '') {
  const p = rep.patient, out = [];
  out.push('TRANSTHORACIC ECHOCARDIOGRAM — EchoSim teaching report (simulated patient, not for clinical use)');
  out.push(`Patient: ${p.sex}, ${p.age} y, ${p.height} cm, ${p.weight} kg, BSA ${p.bsa.toFixed(2)} m²`);
  out.push(`Reference intervals: ${rep.source}`);
  out.push('');
  for (const grp of rep.rows) {
    out.push(grp.title.toUpperCase());
    for (const r of grp.rows) {
      const v = `${r.value}${r.unit ? ' ' + r.unit : ''}`;
      out.push(`  ${r.label.padEnd(26)}${v.padEnd(12)}${(r.idx || '').padEnd(16)}${r.ref ? `ref ${r.ref}`.padEnd(14) : ''.padEnd(14)}${r.word || ''}`);
    }
    out.push('');
  }
  out.push('FINDINGS');
  for (const f of rep.findings) out.push(`  ${f.section}: ${f.text}`);
  out.push('');
  out.push('CONCLUSION');
  rep.conclusion.forEach((c, i) => out.push(`  ${i + 1}. ${c}`));
  if (rep.learner.length) {
    out.push('');
    out.push('LEARNER MEASUREMENTS');
    for (const l of rep.learner) out.push(`  ${l.label}: ${l.value}${l.truth ? ` (model ${l.truth})` : ''}`);
  }
  if (writeUp && writeUp.trim()) { out.push(''); out.push('LEARNER REPORT'); out.push(writeUp.trim()); }
  return out.join('\n');
}

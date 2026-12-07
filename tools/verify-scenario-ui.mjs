// Scenario/control integration checks. Run with `node tools/verify-scenario-ui.mjs`.
// CHROME_PATH selects an installed browser; otherwise Playwright's browser is used.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hemoSummary } from '../js/cardiac-model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.review/scenario-ui');
fs.mkdirSync(OUT, { recursive: true });
const rows = [];
const check = (name, ok, detail = '') => {
  rows.push({ name, ok: !!ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const name = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, name === '/' ? 'index.html' : name);
  fs.readFile(file, (err, data) => {
    res.writeHead(err ? 404 : 200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(err ? 'not found' : data);
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/opt/pw-browsers/chromium',
      '/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
    ].find((p) => fs.existsSync(p)),
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => { if (msg.type() === 'error' && !/favicon/.test(msg.text())) errors.push(msg.text()); });
  page.on('dialog', (dialog) => dialog.accept());
  await page.addInitScript(() => {
    localStorage.setItem('echosim_seen', '1');
    localStorage.setItem('echosim_panels_v1', JSON.stringify({ Training: false }));
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.echosim?.echo.metrics.ef != null);

  async function phase(value) {
    await page.$eval('#scrub', (el, value) => { el.value = String(value); el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  async function settledAnatomy() {
    await page.locator('#rebuildOverlay').waitFor({ state: 'hidden', timeout: 60000 });
    // The bake binds frames before hiding its overlay; let the live renderer
    // paint those frames before capturing proof of the completed result.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  const snapshot = () => page.evaluate(() => ({
    path: { ...window.echosim.state.path },
    ef: Number.parseFloat(document.getElementById('mEf').textContent),
    hemoEf: Number.parseFloat(document.getElementById('hEf').textContent),
    gls: document.getElementById('sGls').textContent,
    pattern: document.getElementById('sPattern').textContent,
    bull: document.getElementById('bullseye').toDataURL(),
    pv: document.getElementById('pvLoop').toDataURL(),
    ecg: document.getElementById('twelveLead').toDataURL(),
  }));

  // Every cardiac phase must occupy the same header slot at desktop/tablet/mobile widths.
  for (const width of [1440, 1200, 1100, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = [];
    for (const p of [0, 200, 460, 580, 740, 900]) {
      await phase(p);
      boxes.push(await page.evaluate(() => {
        const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
        const name = document.getElementById('phaseName');
        // A fixed-width span can still hide text motion caused by right or
        // centre alignment. Measure the rendered glyphs, not just their slot.
        const range = document.createRange();
        range.selectNodeContents(name);
        const text = range.getBoundingClientRect();
        return { ecg: box('ecg'), button: box('twelveBtn'), name: box('phaseName'), textX: text.x, label: name.textContent };
      }));
    }
    const stable = boxes.every((b) => ['ecg', 'button', 'name'].every((key) => b[key].every((v, i) => Math.abs(v - boxes[0][key][i]) < 1)));
    const textStartStable = boxes.every((b) => Math.abs(b.textX - boxes[0].textX) < 1 && Math.abs(b.textX - b.name[0]) < 1);
    const fits = await page.evaluate(() => document.querySelector('.topbar').scrollWidth <= document.documentElement.clientWidth);
    check(`${width}px header does not move across all six phase labels`, stable, boxes.map((b) => `${b.label}: ${b.button[0].toFixed(1)}`).join(', '));
    check(`${width}px phase text keeps a fixed left-aligned starting position`, textStartStable, boxes.map((b) => `${b.label}: ${b.textX.toFixed(1)}`).join(', '));
    check(`${width}px header fits the viewport`, fits);
  }
  await page.screenshot({ path: path.join(OUT, 'mobile-header.png'), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Preset changes must change the solved model AND each cached display.
  await page.selectOption('#pathology', 'dcm');
  check('DCM exposes EF selector and hides region selector', await page.locator('#dcmSeverity').isVisible() && !(await page.locator('#rwmaRegion').isVisible()));
  const dcms = [];
  for (const severity of ['severe', 'impaired', 'borderline', 'severe']) {
    await page.selectOption('#dcmSeverity', severity);
    await phase(250);
    const s = await snapshot(), expected = Math.round(hemoSummary({ dilated: true, dcmSeverity: severity }).EF);
    check(`DCM ${severity}: model, measured EF and haemodynamics agree`, s.path.dcmSeverity === severity && Math.abs(s.ef - expected) <= 1 && s.hemoEf === expected, `echo ${s.ef}%, haemodynamics ${s.hemoEf}%, model ${expected}%`);
    dcms.push(s);
  }
  check('DCM severity changes the pressure-volume loop and strain bullseye', new Set(dcms.slice(0, 3).map((s) => s.pv)).size === 3 && new Set(dcms.slice(0, 3).map((s) => s.bull)).size === 3);
  check('returning to severe DCM restores its EF and regional strain', dcms[0].ef === dcms[3].ef && dcms[0].bull === dcms[3].bull);
  await settledAnatomy();
  await page.screenshot({ path: path.join(OUT, 'dcm-severity.png') });

  await page.selectOption('#pathology', 'rwma');
  check('RWMA exposes region selector and hides EF selector', await page.locator('#rwmaRegion').isVisible() && !(await page.locator('#dcmSeverity').isVisible()));
  await page.click('#twelveBtn');
  const regions = [];
  for (const region of ['septal', 'anteroseptal', 'anterior', 'lateral', 'inferior', 'inferolateral']) {
    // The open ECG dialog covers the controls: close, change, and reopen it.
    await page.click('#twelveClose');
    await page.selectOption('#rwmaRegion', region);
    await phase(250);
    await page.click('#twelveBtn');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const s = await snapshot();
    check(`RWMA ${region}: selected region reaches the model`, s.path.rwma === region);
    regions.push(s);
  }
  check('all six RWMA presets produce distinct strain bullseyes', new Set(regions.map((s) => s.bull)).size === 6);
  check('all six RWMA presets refresh the matching 12-lead ECG while paused', new Set(regions.map((s) => s.ecg)).size === 6);
  await page.screenshot({ path: path.join(OUT, 'regional-ecg.png') });
  await page.click('#twelveClose');
  await settledAnatomy();
  await page.screenshot({ path: path.join(OUT, 'regional-control.png') });

  // Unknown-case workflows must hide added diagnostic controls and restore the prior preset.
  for (const [key, selector, value, field] of [
    ['rwma', '#rwmaRegion', 'inferior', 'rwma'],
    ['dcm', '#dcmSeverity', 'impaired', 'dcmSeverity'],
  ]) {
    await page.selectOption('#pathology', key);
    await page.selectOption(selector, value);
    await page.click('#pathwayBtn');
    await page.click('#pwNav [data-nav="lvfunc"]');
    await page.click('#pwMain [data-mtab="test"]');
    await page.click('#pwStartModule');
    let reachedCase = false;
    for (let i = 0; i < 12; i++) {
      if (await page.locator('#pwWatch').count()) { reachedCase = true; break; }
      if (!(await page.locator('#pwMain .pw-opt').count())) break;
      await page.locator('#pwMain .pw-opt').first().click();
      await page.click('#pwNext');
    }
    check(`${key}: pathway test reaches a case question`, reachedCase);
    if (reachedCase) {
      const controlsHidden = await page.evaluate(() => ['rwmaRegion', 'dcmSeverity'].every((id) => !document.getElementById(id).checkVisibility()));
      check(`${key}: pathway case hides both diagnostic selectors`, controlsHidden);
    }
    await page.click('#pwNav [data-nav="overview"]');
    await page.click('#pathwayClose');
    const restored = await page.evaluate((field) => window.echosim.state.path[field], field);
    check(`${key}: leaving pathway test restores selected subtype`, restored === value && await page.locator(selector).inputValue() === value, `${field}=${restored}`);
  }
  await page.click('#challengeBtn');
  check('challenge hides region and EF selectors', !(await page.locator('#rwmaRegion').isVisible()) && !(await page.locator('#dcmSeverity').isVisible()));
  await page.click('#challengeBtn');
  await page.selectOption('#pathology', 'normal');
  check('normal heart hides both scenario selectors', !(await page.locator('#rwmaRegion').isVisible()) && !(await page.locator('#dcmSeverity').isVisible()));
  // TEE orientation aids (review 12): manipulating the probe flags the plane as
  // modified and the view tag carries the live omniplane angle (and the preset the
  // one ME probe now matches: ME4C turned to ~60 deg reads ME commissural)
  {
    const tag = () => page.evaluate(() => ({ flag: document.getElementById('planeFlag').textContent, tag: document.getElementById('viewTag').textContent }));
    const setIn = (id, v) => page.$eval(id, (el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
    await page.evaluate(() => window.echosim.setView('ME4C'));
    const t0 = await tag();
    check('TEE ME4C preset: no modified flag, plain view tag', t0.flag === '' && !/omni/.test(t0.tag), `${t0.flag} | ${t0.tag}`);
    const om0 = await page.$eval('#omni', (el) => +el.value);
    await setIn('#omni', om0 + 60);
    const t1 = await tag();
    check('TEE: omniplane turned 60 deg -> "modified" flag and live omniplane angle in the view tag', /modified/.test(t1.flag) && new RegExp(`omni ${om0 + 60}`).test(t1.tag), `${t1.flag} | ${t1.tag}`);
    check('TEE: ME4C + 60 deg is named after the preset it matches (ME commissural)', /commissural/.test(t1.tag), t1.tag);
    for (const [id, v] of [['#adv', 30], ['#rot', 15], ['#flex', 12]]) {
      await page.evaluate(() => window.echosim.setView('ME4C'));
      await setIn(id, v);
      const t = await tag();
      check(`TEE: ${id.slice(1)} -> "modified" flag and live omniplane angle in the view tag`, /modified/.test(t.flag) && /omni \d+/.test(t.tag), `${t.flag} | ${t.tag}`);
    }
    // the TEE spectral-site selector: the pulmonary-vein PW from the ME LAA and the
    // LVOT PW / AV CW continuity pair from the deep TG 5C are traces the learner records
    const spec = () => page.evaluate(() => { const s = window.echosim.echo.spectralData; return { site: s && s.site, mode: s && s.mode, cols: s ? s.cols : 0, label: document.getElementById('spLabel').textContent }; });
    for (const [view, key, re] of [['MELAA', 'pvPw', /Pulmonary vein/], ['DTG5C', 'lvot', /LVOT/], ['DTG5C', 'avCw', /Aortic valve CW/]]) {
      await page.evaluate((v) => window.echosim.setView(v), view);
      const opts = await page.$$eval('#teeSite option', (os) => os.map((o) => o.value));
      check(`TEE ${view}: spectral-site selector offers ${key}`, opts.includes(key) && await page.locator('#teeSite').isVisible(), opts.join(','));
      await page.selectOption('#teeSite', key);
      await page.waitForFunction((k) => { const s = window.echosim.echo.spectralData; return !!(s && s.site === k && s.cols > 0); }, key, { timeout: 20000 }).catch(() => null);
      const s = await spec();
      check(`TEE ${view}: picking ${key} records its trace (spectral site, mode, label)`, s.site === key && s.cols > 0 && re.test(s.label), `${s.site} ${s.mode} ${s.cols} cols | ${s.label}`);
    }
    await page.evaluate(() => window.echosim.setView('PLAX'));
    check('TTE view: no TEE spectral-site selector, standard-site label', !(await page.locator('#teeSite').isVisible()) && /standard site/.test((await spec()).label));
  }
  // ---- review 13 WI35: one source per panel number, PV loop on fixed axes ----
  {
    const CASES = ['normal', 'as', 'mr', 'ms', 'dcm', 'rwma', 'effusion', 'tamponade', 'vsd', 'asd', 'tr', 'phtn'];
    const pvBox = () => page.evaluate(() => {
      const c = document.getElementById('pvLoop'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
      const padL = 40, padB = 26, padT = 8;
      let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1, grey = 0, gutter = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = 4 * (y * W + x), r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
        if (a > 120 && r > 150 && g < 100 && b < 90) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        if (a > 90 && x > padL + 2 && y < H - padB - 2 && y > padT && Math.abs(r - g) < 20 && Math.abs(g - b) < 25 && r > 110 && r < 220) grey++;
        if (a > 90 && (x < padL - 4 || (y > H - padB + 3 && y < H - 12))) gutter++;
      }
      return { x0: x0 - padL, x1: x1 - padL, top: H - padB - y0, grey, gutter };
    });
    const pv = {}, panel = {};
    for (const key of CASES) {
      await page.selectOption('#pathology', key);
      await settledAnatomy();
      await page.waitForFunction(() => { const e = window.echosim.echo; return e.modelMeasures && e.modelMeasures.path === window.echosim.state.path; }, null, { timeout: 60000 });
      await phase(0);
      await phase(1);
      const r = await page.evaluate(async () => {
        const { measureModel } = await import('./js/report.js');
        const { effusionSize } = await import('./js/references.js');
        const t = (id) => document.getElementById(id)?.textContent || '';
        const m = measureModel(window.echosim.state.path);
        return { lvidd: parseFloat(t('mLvidd')), lvids: parseFloat(t('mLvids')), eff: t('mEff'), effWord: t('mEffBadge'),
          rLvidd: m.lvidd, rLvids: m.lvids, rEff: m.effusion, rEffWord: m.effusion != null ? effusionSize(m.effusion).word : '',
          sv: t('hSv'), svTot: t('hSvTot'), svTotShown: getComputedStyle(document.getElementById('hSvTotRow')).display !== 'none' };
      });
      panel[key] = r;
      pv[key] = await pvBox();
      check(`WI35 ${key}: panel LVIDd/LVIDs equal the report's caliper within 1 mm`, Math.abs(r.lvidd * 10 - r.rLvidd) <= 1 && Math.abs(r.lvids * 10 - r.rLvids) <= 1,
        `panel ${r.lvidd}/${r.lvids} cm, report ${r.rLvidd.toFixed(1)}/${r.rLvids.toFixed(1)} mm`);
      if (key === 'effusion' || key === 'tamponade') {
        check(`WI35 ${key}: panel effusion = report effusion (0.1 cm), same grade word`, Math.abs(parseFloat(r.eff) - r.rEff) <= 0.1 && r.effWord === r.rEffWord && r.rEffWord === 'large',
          `panel ${r.eff} ${r.effWord}, report ${r.rEff.toFixed(2)} cm ${r.rEffWord}`);
      }
    }
    // TR: Peak V is the jet's cycle peak (labelled) at any phase
    await page.selectOption('#pathology', 'tr');
    await settledAnatomy();
    for (const ph of [60, 430, 700]) {
      await phase(ph); await phase(ph);
      const v = await page.evaluate(() => ({ v: parseFloat(document.getElementById('mVel').textContent), l: document.getElementById('mVelLabel').textContent }));
      check(`WI35 TR at phase ${(ph / 1000).toFixed(2)}: Peak V 2.4-2.5 m/s, labelled the TR jet's cycle peak`, v.v >= 2.4 && v.v <= 2.5 && /TR jet, cycle peak/.test(v.l), `${v.v} m/s ${v.l}`);
    }
    // a case without a lesion jet labels its per-frame value
    await page.selectOption('#pathology', 'normal');
    await settledAnatomy();
    await phase(250); await phase(250);
    const nl = await page.evaluate(() => document.getElementById('mVelLabel').textContent);
    check('WI35 normal: a per-frame Peak V says "this frame"', /this frame/.test(nl), nl);
    const mr = panel.mr;
    check('WI35 MR: Forward SV 56 mL and Total SV 122 mL', mr.sv === '56 mL' && mr.svTot === '122 mL' && mr.svTotShown, `${mr.sv} / ${mr.svTot}`);
    check('WI35 Total SV row shown for MR, DCM and VSD only', ['mr', 'dcm', 'vsd'].every((k) => panel[k].svTotShown) && CASES.filter((k) => !['mr', 'dcm', 'vsd'].includes(k)).every((k) => !panel[k].svTotShown),
      CASES.filter((k) => panel[k].svTotShown).join(','));
    const n = pv.normal;
    check('WI35 PV loop: tick labels drawn in the axis gutters', CASES.every((k) => pv[k].gutter > 150), `${Math.min(...CASES.map((k) => pv[k].gutter))} px minimum`);
    // the grey loop is visible behind every case, except where the case's own loop lies on it (within 6 px of the normal loop's box)
    const onNormal = (k) => Math.abs(pv[k].x0 - n.x0) <= 6 && Math.abs(pv[k].x1 - n.x1) <= 6 && Math.abs(pv[k].top - n.top) <= 6;
    check('WI35 PV loop: the grey normal reference loop shows behind every case whose loop leaves the normal one', CASES.filter((k) => k !== 'normal').every((k) => pv[k].grey > 60 || onNormal(k)),
      CASES.filter((k) => k !== 'normal').map((k) => `${k} ${pv[k].grey}${onNormal(k) ? ' (on normal)' : ''}`).join(', '));
    check('WI35 PV loop: DCM end-diastolic corner >= 1.8x further right than normal (same axes)', pv.dcm.x1 >= 1.8 * n.x1, `${pv.dcm.x1} vs ${n.x1} px`);
    check('WI35 PV loop: AS peak >= 1.4x higher than normal', pv.as.top >= 1.4 * n.top, `${pv.as.top} vs ${n.top} px`);
    check('WI35 PV loop: MS loop narrower than and left of normal', (pv.ms.x1 - pv.ms.x0) < (n.x1 - n.x0) && pv.ms.x1 < n.x1, `MS ${pv.ms.x0}-${pv.ms.x1}, normal ${n.x0}-${n.x1} px`);
  }
  check('no browser runtime errors', errors.length === 0, errors.slice(0, 4).join(' | '));
} catch (error) {
  check('test run completes', false, error.stack || error.message);
} finally {
  if (browser) await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(rows, null, 2));
const failures = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length - failures} passed, ${failures} failed. Screenshots: ${OUT}`);
process.exitCode = failures ? 1 : 0;

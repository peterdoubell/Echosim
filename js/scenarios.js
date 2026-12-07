// Shared teaching-case definitions. The wall territory is used by anatomy.js;
// the infarct vector is projected through the same VCG→12-lead transform as all
// other ECG morphology. Every loadable case is a chronic (healed) transmural
// infarct: a thinned, echo-bright, akinetic scar, with pathological Q waves and
// persistent ST elevation over it in the territory leads (`leads`: ST elevation;
// `qLeads`: Q waves). These are representative examples, not a claim that every
// RWMA produces these ECG changes (see docs/SCENARIOS.md).
export const RWMA_SCENARIOS = {
  septal: {
    label: 'Septal', view: 'A4C', leads: ['V1', 'V2'], qLeads: ['V1', 'V2'],
    ecgText: 'Old (healed) septal infarction · Q waves with persistent ST elevation in V1–V2',
    cue: 'The septum and apex are a thinned, echo-bright, akinetic scar (no systolic thickening or inward motion); compare them with the thickening lateral wall.',
    stVec: [-0.25, -0.12, -0.50],
  },
  anteroseptal: {
    label: 'Anteroseptal', view: 'PSAX', leads: ['V1', 'V2', 'V3', 'V4'], qLeads: ['V1', 'V2', 'V3', 'V4'],
    ecgText: 'Old (healed) anteroseptal infarction · Q waves with persistent ST elevation in V1–V4',
    cue: 'Follow the thinned, akinetic anteroseptal scar toward the apex; the opposite inferior and lateral walls keep thickening.',
    stVec: [0.15, -0.12, -0.55],
  },
  anterior: {
    label: 'Anterior', view: 'A2C', leads: ['V3', 'V4'], qLeads: ['V3', 'V4'],
    ecgText: 'Old (healed) anterior infarction · Q waves with persistent ST elevation in V3–V4',
    cue: 'Compare the thinned, akinetic anterior wall with the thickening inferior wall in the two-chamber view.',
    stVec: [0.35, -0.10, -0.35],
  },
  lateral: {
    label: 'Lateral', view: 'A4C', leads: ['I', 'aVL', 'V5', 'V6'], qLeads: ['I', 'aVL', 'V5', 'V6'],
    ecgText: 'Old (healed) lateral infarction · Q waves with persistent ST elevation in I, aVL, V5–V6; inferior reciprocal depression',
    cue: 'Compare the thinned, akinetic lateral wall with the thickening septum.',
    stVec: [0.50, -0.15, 0.30],
  },
  inferior: {
    label: 'Inferior', view: 'A2C', leads: ['II', 'III', 'aVF'], qLeads: ['II', 'III', 'aVF'],
    ecgText: 'Old (healed) inferior infarction · Q waves with persistent ST elevation in II, III, aVF; reciprocal depression in I/aVL',
    cue: 'Compare the thinned, akinetic inferior wall with the thickening anterior wall.',
    stVec: [-0.12, 0.45, 0.04],
  },
  inferolateral: {
    label: 'Inferolateral', view: 'PLAX', leads: ['II', 'III', 'aVF', 'I', 'V5', 'V6'], qLeads: ['II', 'III', 'aVF', 'V5', 'V6'],
    ecgText: 'Old (healed) inferolateral infarction · inferior and lateral Q waves with persistent ST elevation; reciprocal depression in V1–V2',
    cue: 'Inspect the thinned, akinetic inferolateral wall in PLAX and PSAX; the opposing anteroseptal wall keeps thickening.',
    stVec: [0.50, 0.55, 0.40],
  },
};

// Use the same BSE 2020 terms as the report rather than importing a competing
// mild/moderate/severe EF scale. Targets describe the solved, illustrative cases.
export const DCM_SEVERITIES = {
  borderline: { label: 'Borderline low · EF ≈52%', targetEF: 52, minEF: 50, maxEF: 54, wallMul: 0.96 },
  impaired: { label: 'Impaired · EF ≈42%', targetEF: 42, minEF: 36, maxEF: 49, wallMul: 0.90 },
  severe: { label: 'Severely impaired · EF ≈27%', targetEF: 27, minEF: 0, maxEF: 35, wallMul: 0.82 },
};

export function dcmSeverityOf(path = {}) {
  return Object.hasOwn(DCM_SEVERITIES, path.dcmSeverity) ? path.dcmSeverity : 'severe';
}

export function rwmaScenario(path = {}) {
  if (!path.rwma) return null;
  const region = typeof path.rwma === 'object' ? path.rwma.region : path.rwma;
  return RWMA_SCENARIOS[region === 'posterior' ? 'inferolateral' : region] || RWMA_SCENARIOS.septal;
}

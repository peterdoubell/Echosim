// vessels3d.js — the great vessels, coronaries and coronary sinus of the 3D
// panel, as distance fields for the marching-cubes mesher (marching.js). Kept
// free of Three.js so the node audits can mesh and count them.
//
// Colour follows the panel's legend: oxygenated (aorta, its arch and head and
// neck branches, the descending aorta) red, the coronary arteries a lighter red;
// deoxygenated (pulmonary trunk and branches, coronary sinus, both venae cavae
// and the left brachiocephalic vein) venous blue.

import { lumenDist } from './anatomy.js';

export const ARTERIAL = 0xc0392b;      // = the LV / 'Oxygenated / left' legend swatch
export const CORONARY = 0xffb199;      // light arterial red (small epicardial arteries)
// The coronaries are thin tubes under a translucent muscle-red shell: drawn
// opaque, after the myocardium, self-lit and a little inflated they trace the
// grooves on the epicardium instead of dissolving into it (review 12).
export const CORONARY_3D = { opacity: 1, inflate: 0.2, emissive: 0x7a2416, emissiveIntensity: 0.55, renderOrder: 5 };
export const VENOUS = 0x2b6cb0;        // = the RV / 'Deoxygenated / right' legend swatch
export const VENOUS_DEEP = 0x203f79;   // cavae and coronary sinus: the RA's deeper venous tint

// The heart box (heart3d BBOX) holds the moving structures; the arch, its
// branches, the descending aorta and the cavae run beyond it, so the static
// vessels are meshed once in a taller box (body superior is mostly heart +z).
// The box contains the whole arch, isthmus and left subclavian (world +x is
// patient-left and posterior: max x 5.6 used to cut the isthmus open, review
// 13) and the top of the SVC/BCV; only the descending aorta and the IVC leave
// it, through the inferior (-z) face below the diaphragm.
export const VESSEL_BOX = { min: [-8.8, -5.0, -10.5], max: [7.0, 9.6, 12.0] };
export const VESSEL_CELL = 0.4;
// Static meshes are intersected with the box inset by VESSEL_CAP, so a vessel
// that leaves the box (the -z exits) ends in a flat closed cap instead of an
// open rim: naive surface nets build no surface where the field is negative on
// the grid boundary.
export const VESSEL_CAP = 0.6;
export function cappedField(fn, B = VESSEL_BOX, cap = VESSEL_CAP) {
  return (x, y, z) => {
    const inset = Math.max(B.min[0] + cap - x, x - B.max[0] + cap, B.min[1] + cap - y, y - B.max[1] + cap, B.min[2] + cap - z, z - B.max[2] + cap);
    return Math.max(fn(x, y, z), inset);
  };
}

// moving: re-meshed per cardiac-phase keyframe with the chambers (heart box);
// static: meshed once from the end-diastolic anatomy (VESSEL_BOX). The small
// coronaries and the CS are drawn a little fatter than their lumens so the
// heart-box voxel grid resolves them.
export const VESSELS = [
  { key: 'aorticRoot', color: ARTERIAL, moving: true, fn: (x, y, z, A) => lumenDist(x, y, z, A, 'AOROOT') },
  { key: 'PA', color: VENOUS, moving: true, fn: (x, y, z, A) => lumenDist(x, y, z, A, 'PA') },
  { key: 'coronary', color: CORONARY, moving: true, fn: (x, y, z, A) => lumenDist(x, y, z, A, 'CORONARY') - CORONARY_3D.inflate },
  { key: 'CS', color: VENOUS_DEEP, moving: true, fn: (x, y, z, A) => lumenDist(x, y, z, A, 'CS') - 0.08 },
  { key: 'arch', color: ARTERIAL, moving: false, fn: (x, y, z, A) => lumenDist(x, y, z, A, 'ARCH') },
  { key: 'desc', color: ARTERIAL, moving: false, fn: (x, y, z, A) => lumenDist(x, y, z, A, 'DESC') },
  { key: 'SVC', color: VENOUS_DEEP, moving: false, fn: (x, y, z, A) => Math.min(lumenDist(x, y, z, A, 'SVC'), lumenDist(x, y, z, A, 'BCV')) },
  { key: 'IVC', color: VENOUS_DEEP, moving: false, fn: (x, y, z, A) => lumenDist(x, y, z, A, 'IVC') },
];

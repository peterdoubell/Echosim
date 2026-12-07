# EchoSim — Anatomical Model and Verification

This document describes how the heart is built, how it is checked, and what an
internal expert-style review found. The numbers below come from
`node tools/verify-anatomy.mjs` at the commit that added this file.

## Construction

The heart is a signed-distance field assembled from **landmarks** (`LM` in
`js/anatomy.js`) placed at adult ASE/EACVI 2015 dimensions. Every standard view
(`js/views.js`) is derived from the same landmarks and displayed in the ASE
orientation, so geometry and views cannot drift apart.

Motion comes from a lumped-parameter circulation (`js/hemodynamics.js`):
time-varying elastance for both ventricles, and flow-driven valve opening.
Contraction is apex-anchored, so the base descends (MAPSE / TAPSE). The atria
fill as reservoirs, empty in conduit and booster phases, and hang between their
moving annuli and roofs.

Key modelling choices, each made to match what a sonographer sees:

| Structure | Model |
|---|---|
| LV | Half-prolate body with basal shoulder, mitral and LVOT funnels, apical thinning and trabeculation; remodelling from the modelled EDV |
| RV | Crescentic body with inflow, RVOT and apex taper; moderator band across the apical third (its free-wall end follows the free wall toward the apex in systole); anterior papillary muscle running through the band to the anterior wall, posterior papillary muscle on the diaphragmatic wall, chordae from both muscles and from the septum; coarse trabecular columns on the apical and inflow free wall, smooth outflow |
| Atria | Ellipsoids on their annuli, stretched to one shared **interatrial septum** (limbus ~3 mm, fossa ovalis ~1 mm; secundum ASD = real defect); LAA on the anterior LA wall (seen in A2C), broad-based RAA, pulmonary veins, SVC/IVC, crista, Eustachian valve, coronary sinus |
| Mitral / tricuspid | Hinged leaflets on a D-shaped, saddle-shaped annulus: coaptation ~0.45 cm below the hinge line with ~0.5 cm apposition; fish-mouth orifice in PSAX-MV; MS commissural fusion and doming; MR P2 prolapse graded with severity; chordae to the live free edges |
| Tricuspid annulus | Hinges: lateral rim moves by TAPSE, septal rim ~45 % of it |
| Aortic valve / root | Three cusps in their sinuses (RCC anterior, LCC left, NCC toward the septum), hammock-shaped when closed (Y closure in PSAX-AV), sinuses, STJ, ascending aorta, arch, descending aorta |
| Papillary muscles | Wall-attached bodies at ~4 and ~8 o'clock: filleted into the wall over their lower part, tied to it by trabecular webs above that, with short free heads (0.8–0.9 cm) under the commissures |
| Coronaries | LM, LAD, LCx, RCA and PDA as smooth tubes in their grooves |
| Pericardium & surroundings | Parietal pericardium (not between the atria), anterior epicardial fat pad, transverse sinus; a continuous diaphragm whose height field rises to meet the pericardial sac (one fused bright line on subcostal views); an ellipsoidal liver with IVC and hepatic veins; aerated lung with parasternal and apical windows; parasternal views look through ~1.6 cm of chest wall |

## Image formation (`js/echo.js`)

- Speckle comes from a complex scatterer field fixed to the tissue (material
  coordinates that undo the ventricular contraction and annular descent). It is
  convolved with the same PSF and envelope-detected, so the Rayleigh grain moves
  with the walls and is elongated laterally along the depth arcs. Blood
  scatterers are redrawn every frame.
- Ventricular myocardial backscatter depends on the fibre angle (~6 dB).
- Backscatter is specified per tissue in dB: blood −60, myocardium −28,
  valve −15, calcium −4, pericardium −10 plus a specular term. It is shown with
  log compression over 55 dB.
- Elevation slice thickness uses a stochastic slab that is resolved before the
  PSF, and TEE uses a thinner slab.
- The PSF is about 2.2 mm laterally at focus and wider elsewhere; axially it is
  about 0.7 mm.
- Attenuation accumulates by tissue along each beam and is offset by TGC, which
  produces posterior enhancement. Calcified valves cast acoustic shadows and
  normal valves never do.
- Specular interface echoes depend on incidence angle, so walls parallel to the
  beam drop out.
- Lung appears as a pleural line with A-lines.

## Quantitative audit — 1742 of 1829 checks pass, 87 tagged known open (review-13 merged tree)

Selected results (normal case, ED = phase 0, ES = minimum LV volume):

| Measurement | Model | Adult reference |
|---|---:|---|
| LVIDd / LVIDs (PLAX), FS | 4.88 / 3.53 cm, 27.7 % | 4.2–5.8 / 2.5–4.0, 25–45 % |
| IVSd / PWd | 0.89 / 0.87 cm | 0.6–1.0 |
| EDV / ESV / EF (voxel) | 114 / 49 mL / 56 % (circulation 121 / 47 / 61 %) | 62–150 / 21–61 / 52–72 |
| LV length, sphericity | 8.35 cm, 1.71 | 7.2–9.4, 1.5–2.2 |
| Aortic annulus / sinus / STJ | 2.41 / 3.03 / 2.94 cm | 2.0–2.9 / 2.9–3.7 / 2.4–3.2 |
| LA AP (PLAX) / LA volume | 3.32 cm / 67 mL | 3.0–4.0 / 30–70 |
| RA major / minor | 4.97 / 3.39 cm | 3.4–5.3 / 2.6–4.4 |
| RVD1 / RVD2 / RVD3 | 3.38 / 3.38 / 6.39 cm | 2.5–4.1 / 1.9–3.5 / 5.9–8.3 |
| MAPSE / TAPSE | 1.70 / 2.09 cm | 1.0–2.0 / 1.7–2.8 |
| Mitral tenting height (ES) | 0.46 cm | < 0.6 |
| Fossa ovalis thickness (ED / ES) | 0.10 / 0.11 cm | 0.1–0.2 |
| TV septal offset | 0.85 cm | 0.3–1.2 |
| Aortoseptal angle | 131° | 120–150 |
| First cardiac structure, parasternal | 1.6 cm | ≥ 1.5 |
| Echo-free gap liver → heart (subcostal) | 0.26 cm | ≤ 0.3 |

**Views (21):**
- TTE: PLAX, PSAX (mid), PSAX-MV, PSAX-AV, A4C, A5C, A2C, A3C, RV inflow,
  subcostal 4C, subcostal IVC and suprasternal arch (with the head-and-neck
  branches).
- TEE: ME 4C, ME 2C, ME LAX, ME AV SAX, ME bicaval, ME RV inflow–outflow, ME
  LAA, TG mid SAX and descending-aorta SAX.

All are derived from landmarks.

View checks cover orientation and content for PLAX, PSAX (papillary muscles at
4:00 and 8:00), PSAX-AV, PSAX-MV (no atria at any phase, leaflets in diastole),
A4C (not foreshortened, no LVOT), A2C, A5C, subcostal and TEE ME4C / ME LAX.

**Close to the limits:** LA minor 4.79 cm (upper limit 4.8), RVD2 3.38 cm
(upper limit 3.5) and LA volume 67 mL (upper limit 70). All pass, but a small
geometric change could push them out of range. The voxel LV volume is ~6 %
below the circulation's EDV, so the geometric EF (56 %) reads lower than the
circulation's (61 %).

## Internal expert-panel review

The model at commit `6a57fb8` went to a multi-agent expert panel (AI reviewers
role-playing a senior sonographer and an ultrasound physicist, each with
adversarial verification). This is **not** external validation. Two of the
planned eight lenses completed; the rest were cut off by a usage limit.

| Lens | Grade at 6a57fb8 | Main findings | Status now |
|---|---:|---|---|
| TTE views (sonographer) | 5 / 10 | Mitral/tricuspid tented 1.5–2.7 cm; aortic cusps rotated ~60°; no interatrial septum; PSAX-MV at AV-groove level; PLAX plane off the mitral centre; RA sweeping into mid-PSAX; moderator band out of plane; papillary muscles as detached rods; no chest wall; subcostal false-effusion gap; LAA not in any TTE view; aortic "brick"; SVC pseudo-mass | All addressed and covered by audit checks or visual checks |
| Image physics | 5 / 10 | No thin IAS; normal cusps shadowing; TEE dither hatch; plastic texture and too-fine lateral resolution; no attenuation / linear-ish grey map; outline artefacts; no lung; no chest wall; enhancement streaks; bright AV-groove fat | All addressed (see `js/echo.js`), including fibre anisotropy and tissue-locked speckle |

Neither lens has re-graded the current model. The grades above describe the
earlier snapshot, and nobody has independently confirmed that the fixes raise
them.

### Third review (commit `b9fa357`)

All six lenses completed, and each finding went to adversarial verifiers.
15 findings were confirmed and 5 were refuted. Grades out of 10:

| Lens | Grade |
|---|---:|
| TTE views | 7 |
| Motion / timing | 7 |
| 3D anatomy | 7 |
| Image physics | 6.5 |
| Pathology | 6.5 |
| TEE / subcostal | 6 |

The panel counts 8/10 as commercial clinical-training grade, so the model is
not there yet.

Fixed since that review (each is covered by an audit check or by the
haemodynamic summary):
- **A3C:** now in the apex–mitral–aortic plane, so the RV drops out.
- **PSAX-MV:** now at the leaflet tips, showing the fish-mouth orifice in the
  normal heart and in MS.
- **Grey scale:** a narrower, weaker specular lobe; mediastinal soft tissue
  darker than myocardium; posterior enhancement capped at 6 dB.
- **SSN:** a longer PA trunk and a raised arch, so the RPA crosses beneath the
  arch above the LA.
- **Aortic stenosis:** the mild, moderate and severe grades give 2.7, 3.5 and
  4.5 m/s, and the Doppler peak comes from the modelled gradient.
- **DCM:** now has functional MR (regurgitant fraction ~29 %).
- **Pulmonary hypertension:** the RV free wall is hypertrophied.
- **Atria:** the drawn atria empty physiologically (voxel LAEF 49 %,
  passive 33 %, booster 24 %).

Still open:
- **ME bicaval (critical):** the aortic root intrudes into the plane.
- ME LAA morphology (no LUPV / coumadin ridge).
- Subcostal IVC obliquity.
- LA outline lobulation.
- Right-heart valve timing identical to the left heart.
- The crux thickening in systole.

### Fourth review (commit `1ae49a7`) and the heart-position rework

Grades out of 10:

| Lens | Grade |
|---|---:|
| TTE views | 7 |
| Motion | 6.5 |
| 3D anatomy | 6 |
| Image physics | 6.5 |
| Pathology | 6.5 |
| TEE / subcostal | 6 |

A usage limit cut the adversarial verification short, so these findings are
unverified.

The 3D-anatomy lens marked the heart's rotation about its long axis as
critical. The heart is now rolled 45° into its true position:
- **Chambers:** the RA is level with the LA and anterior-right of it, and the
  RV is anterior.
- **Valves:** the pulmonary valve is anterior, superior and to the left of the
  aortic valve.
- **Great vessels:** the ascending aorta runs up just right of the sternum.
  The SVC is right-posterior of the ascending aorta, and the caval orifices sit
  on the posterior RA.

Body-referenced parts were made robust to the orientation:
- a near-horizontal diaphragm whose height comes from the heart, with a
  cleft-bridging lift;
- fat in the interatrial groove;
- pulmonary veins and the aortic-root frame that stay rigid with the heart.

Other fixes:
- **ME bicaval:** now passes through both caval orifices, with no aortic root.
- **A4C:** aimed just posterior to the crux, so the false crux "mass" is gone.
- **Lung:** gated per beam, giving a smooth pleural line with no dither
  ladder.
- **TEE near field:** the fixed reverberation bands are removed.
- **Mitral stenosis:** Doppler follows the grade.
- **Tricuspid septal offset:** now persists through systole.

### Fifth and sixth reviews (commits `53c64a6`, `0b4bddf`)

Grades out of 10:

| Lens | Review 5 | Review 6 |
|---|---:|---:|
| TTE views | 6.5 | 6.5 |
| Image physics | 6 | 6 |
| TEE / subcostal | 5.5 | 5.5 |
| Motion | 6.5 | 7 |
| 3D anatomy | 6 | 6.5 |
| Pathology | 6 | 6.5 |

A usage limit cut the adversarial verification short in both reviews, so
their findings are partly unverified.

Fixed since:
- **Atria:**
  - The atria empty by free-wall motion toward a fixed septum, so the IAS is
    thin at ED and ES; both phases are audited.
  - Groove fat appears only in the true interatrial groove.
  - Drawn LAEF is 49 %, and the RA keeps a chamber at ED.
- **Venous tubes:** the IVC and pulmonary veins keep their lumen, with no solid
  plugs. The RPA runs beneath the arch without being cut (audited).
- **Subcostal views:**
  - Subcostal 4C passes through the sub-xiphoid beam and the apex, with the
    septum across the beam.
  - Subcostal IVC runs across the image into the RA.
- **PSAX:** the standard orientation, with the papillary muscles at 4 and
  8 o'clock.
- **TEE:**
  - The probe sits against the LA wall.
  - The ME bicaval view shows the LA near field, the IAS and the RA with the
    SVC.
- **Pathology:**
  - Atrial remodelling: giant LA in MS (~120 mL), MR and DCM; dilated RA in
    TR, PH and ASD.
  - Nodular calcific AS cusps.
  - Domed MS leaflets.
  - Eccentric P2-prolapse MR jet.
  - The VSD is seen in both PSAX and A4C.
  - MS Doppler follows the grade.
- **Motion:** TAPSE 2.0 cm, above MAPSE.
- **B-mode:**
  - Lung reads as air.
  - Pericardium and vessel walls are dimmer (no angle-independent white
    outlines).

Still open:
- A too-fast aortic upstroke. Adding inertance destabilised the lumped model,
  so it was reverted.
- Liver visible in the parasternal far field.
- A boxy suprasternal arch.
- The TEE ME4C RA is small.
- No IVC plethora and no TR annular dilatation.
- The aortic-root frame is heart-rigid, so the root stays more horizontal than
  real.

### Seventh and eighth reviews (commits `e6751e1`, `70963c9`)

Grades out of 10:

| Lens | Review 7 | Review 8 |
|---|---:|---:|
| TTE views | 6.5 | 6.5 |
| Image physics | 6.5 | 7 |
| TEE / subcostal | 6 | 6 |
| Motion | 6.5 | 6.5 |
| 3D anatomy | 6.5 | 6 |
| Pathology | 7 | 7 |

Review 8 verified all 40 of its findings.

Fixed since:
- **Atria:**
  - Emptying is split between free-wall collapse toward the septum and roof
    descent toward the annulus. The ED atria stay rounded chambers, with no
    slit and no pericardial slab flashing inside the LA in A2C.
  - The RA body lies right-posterior of the aortic root; before, the root
    carved it into a crescent.
  - A dilating atrium balloons within the four-chamber plane.
- **Caval system:**
  - The sinus venarum joins the caval orifices, so SVC → RA → IVC is one
    channel.
  - The caval junctions are tethered to the mediastinum.
  - ME bicaval and subcostal IVC show the cavae entering the RA. (The RV
    inflow plane cuts only the mouth of the IVC, not a run of it: known open,
    see review 13.)
- **Planes:**
  - ME4C passes through both AV valves and the apex.
  - ME bicaval passes through both cavae and the fossa.
  - ME LAA passes through the LAA neck and the LSPV.
  - ME RV inflow–outflow passes through the TV and PV.
  - Every ME probe keeps the oesophageal wall in front of the LA.
  - PSAX-MV, PSAX-AV and ME AV SAX follow the annulus or root through the
    cycle.
- **Remodelling:** a dilated LV grows toward the apex, with the fibrous
  skeleton fixed. The apical windows follow the live apex. (Since review 13
  the base remodels with the cavity and only the annulus holds back: see
  below.)
- **Great vessels:**
  - Candy-cane arch with the RPA snug beneath it.
  - The RVOT moves as a unit with the pulmonary valve, so it stays in front
    of the root in systole.
- **Circulation:**
  - Aortic outflow has inertance and characteristic impedance: peak flow
    about 545 mL/s at about 85 ms, pressure 131/70 mmHg, LVET 288 ms.
  - The A wave ends at mitral closure: IVCT 64 ms, IVRT 77 ms, E/A 1.2.
- **B-mode:**
  - The pleural echo depends on incidence angle and is blurred by the pulse.
  - Near-field reverberation scales with the chest wall, so there is none in
    TEE.

### Fixes after review 8

These fixes have **not** been independently re-reviewed. The grades above
stand until a further panel review.

- **Audit:** `tools/verify-anatomy.mjs` now samples any view at any phase and
  pathology, prints a pass count per section, and tags eleven checks
  KNOWN-FAIL: open defects that are printed but do not break the exit code.
  `tools/verify-timing.mjs` covers heart-rate warping and valve timing.
- **Pericardium and liver:**
  - The pericardial layer is measured in true distance, so no thick slab
    appears where two parts of the heart meet.
  - The left liver lobe is a curved wedge with a gastric impression.
  - The diaphragm domes rise laterally.
  - The subcostal window is closer.
- **Caval and RV inflow:** hepatic-vein confluence in the subcostal IVC view,
  and the CS ostium and the IVC mouth in the RV inflow view (no run of IVC:
  known open, see review 13).
- **Motion:**
  - The mitral annulus displaces by angle, so the aorto-mitral curtain no
    longer lengthens.
  - The epicardial apex stays quasi-stationary, and the papillary muscles
    thicken.
  - Systolic intervals scale physiologically with heart rate, with diastole
    absorbing most of the change.
  - Right-heart valve timing is offset from the left.
- **Pathology:**
  - The effusion no longer surrounds the coronary sinus.
  - The VSD is labelled restrictive and the ASD secundum.
  - RWMA territories follow the coronary distribution.
  - One mitral valve area per grade drives both geometry and Doppler.
  - CW Doppler reads the modelled peak velocity.
  - A thin membranous septum marks the perimembranous VSD site.
- **TEE:**
  - The transgastric view sits on a gastric wall.
  - The descending-aorta view has lung behind the aorta and no LA in the
    sector.
  - The ME2C plane is rolled to include the LAA ostium.

Known open (tagged in the audit):
- The SVC reaches the RA only through the sinus venarum, and leaves the ME
  bicaval sector.
- The pericardium can touch LA blood at some phases in A4C, A2C and A3C.
- In DCM at ES, the tricuspid annulus still drops the normal amount while the
  mitral annulus barely moves.
- The ME4C RV is 0.65 cm short of the LV apex at ES (target 0.8).
- A marginal straight liver-edge stretch in PSAX-MV at ES.
- The LSPV is not a separate tube beside the LAA in the ME LAA view.
- Shunts (ASD, VSD) flow against a prescribed RA / RV pressure curve: the right
  heart is not lumped-modelled, so Qp:Qs comes from the left heart alone.
- Speckle and PSF stay horizontal rather than following the sector arcs.

### Review 13 (commit `b262fd2`): cardiac anatomy

These changes have **not** been independently re-reviewed. Values are from
`tools/verify-anatomy.mjs`; the value on `b262fd2` is in brackets.

- **Moderator band:** its free-wall end now moves toward the apex with the
  shortening free wall, by 0.4 of TAPSE (it moved toward the base, so in systole
  the band ran along the free wall and split the RV into two channels in A4C
  and ME4C). Both ends are seated on the four-chamber image plane as the A4C
  view holds it at each instant, and each end runs on along the band until it
  is 0.1 cm inside the wall. With a shifted septum or a dilated RV the ends
  used to stand 0.3–0.9 cm clear of the walls (1.9 cm in DCM), and the band was
  a free bar in the four-chamber views of the PH, TR and ASD cases.
  - Free-wall end apical to the lateral tricuspid rim, least over the cycle:
    2.10 cm (0.12).
  - End-diastole to end-systole apical excursion of that end: 0.98 cm (−0.97).
  - Depth over which RV blood lies on both sides of one muscle section in A4C
    and ME4C in systole: 0–0.45 cm (about 1.75).
- **Papillary muscles:** each body is filleted into the wall over its lower
  part, tied to the wall by a trabecular web above that, and flattened toward
  the wall, with a short free head. The posteromedial head sits further toward
  the inferior wall, out of the ME4C plane.
  - Free head length: 0.82 and 0.94 cm (2.04 and 2.21).
  - ME4C posteromedial section with LV blood on both sides: 0–0.15 cm² at
    seven phases (0.41–1.69); head 0.89 / 0.81 cm off the plane (0.38 / 0.36).
  - ME commissural: no double barrel and no cleft at six phases from 0.65 to
    0.20 (0.55–1.0 cm and 0.25–0.55 cm).
  - PSAX at end-diastole: no section fully ringed by blood (2); 21 % and 35 % of
    each section's perimeter touches the wall (0).
  - TG mid SAX keeps a partial blood cleft beside each muscle (18 % of the
    wall beneath it, 0.23–0.25 cm wide). The audit rows that required a
    complete ring of blood were replaced by partial-cleft rows.
- **RV inflow apparatus:** the round echo that floated in the RV inflow view
  was the moderator band cut across its middle. A search of 144 planes found
  none that spares the septum and misses the band, so the plane is unchanged
  and the anatomy carries the fix.
  - The anterior papillary muscle runs through the band where the plane
    crosses it and on to the anterior wall, so the view cuts it along its
    length with a chorda to the leaflet. Free myocardial islands over 20
    phases: 0.00 cm² in the normal, TR and PH cases (0.76, 0.77 and 0.55).
  - A posterior papillary muscle lies on the diaphragmatic wall, its tip
    within 0.2 cm of it and filleted to it. The tricuspid valve has nine
    chordae (two): from the anterior muscle, the posterior muscle and the
    septum.
  - A muscular web fills the angle between the band's septal part and the
    anterior muscle's root, out to the wall (the body of the septomarginal
    trabeculation). The subcostal view, which cut that root as a free oval of
    0.43–0.46 cm², now shows a muscle joined to the septum. The muscle's head
    above the band is 0.75 cm long, short of the papillary short-axis plane.
  - No RV muscle section floats in the subcostal, A4C, papillary short-axis
    or RV inflow view: free myocardium inside the RV over 20 phases is at most
    0.08 cm² in eleven cases. Tamponade keeps sections of its inverted free
    wall (0.2 cm², as on `b262fd2`).
  - Coarse trabecular columns cover the free wall of the apical third and of
    the inflow; the outflow, the mid lateral wall and the free wall under the
    open anterior leaflet stay smooth. Endocardial
    relief over a 3 cm arc in A4C: 0.36 cm (0.07).
- **Papillary muscles in a dilated LV:** the muscles follow the wall out
  (`PAP_FOLLOW` 1.4: the cleft is 0.4 of the dilatation narrower than in the
  normal heart). Their axis radii used to scale with the cavity, which left a
  cleft wider than the fillet and the web bridge, so both muscles were free
  balls in the PSAX and TG mid SAX of the DCM case and the anterolateral one in
  MR and VSD. Wall contact at end-diastole in PSAX, anterolateral /
  posteromedial share of the section's perimeter: DCM 25 / 33 % (0 / 0), MR
  24 / 33 % (0 / 15), VSD 22 / 34 % (0 / 30); no section is ringed by blood at
  any of eight phases. The normal and the under-filled LV are unchanged.
- **LV base:** the remodelling scale of a dilated or small LV now holds to
  0.6 cm below the annulus, and only the fibrous annulus holds back (a DCM
  annulus is 1.15 times normal). The mitral and outflow funnels follow the
  cavity, and the basal septum round the outflow tract thickens in systole.
  - Report LVIDd / LVIDs (mm): DCM 64 / 55 (52 / 45), MR 60 / 38 (51 / 34),
    VSD 55 / 38 (50 / 36), tamponade 42 / 30 (47 / 33), normal 49 / 33
    (unchanged).
  - Teichholz volume of the report LVIDd against the circulation EDV: 0.91–1.16
    in those cases (0.56–1.50).
  - Septal thickening on a cursor perpendicular to the long axis, 2.4 and
    2.8 cm below the mitral centre: 36 % and 35 % (0 % and 20 %).
  - The inlet septum is the exception: the sector of the base that faces the
    tricuspid annulus (within 22° of it, fading out by 50°) keeps the annular
    hold down to 1.3–2.8 cm below the top of the body (`SEPT_*` beside
    `lvGrow`). The tricuspid ring does not move in the model, and a dilated LV
    that grew under it carried the septum 1.25 cm into the RV at the level of
    the basal RV diameter. Report RVD1 in the dilated cardiomyopathy: 55 mm
    with the hold, 43 mm without it (`b262fd2` 48 mm; solved RVEDV 201 mL), so
    the conclusion reads 'RV dilatation' again; severe MR 35 mm (33), VSD
    38 mm (36). The PLAX caliper's septal end lies 54° away and does not move.
    The basal short axis of a dilated LV is therefore slightly flattened on
    its inferoseptal side (0.5 cm in the DCM case); the papillary level is
    round.
- **Pulmonary hypertension:** the septum is flattened at end-diastole as well
  as in systole. Eccentricity index 1.24 at end-diastole (1.14) and 1.49 at
  end-systole; straight septal edge at end-systole 1.60 cm (1.30). The RV keeps
  its solved end-diastolic size, and its pressure-loaded free wall shortens
  less.
- **PSAX-AV tracking:** the view follows the root's descent by pivoting the
  plane about a fixed transducer. It used to slide the transducer, which
  carried the left sector edge into lung and laid a lung artefact over the RA
  from 0.33 to 0.55 of the cycle. No beam meets lung within 4 cm in any of the
  12 cases; RA / LA mean grey at most 1.10 (2.32).

- Repair round: the mitral inflow funnel of the LV lumen keeps its lower radius
  over the lower 0.6 of its axis and widens to the annulus only above
  (`MV_INFLOW_HOLD` in `js/anatomy.js`). The single frustum stood 0.2 cm proud
  of the contracted body at end-systole on a fixed cursor 2.4 cm below the
  end-diastolic mitral centre, so the posterior wall there thickened 30 %; it
  thickens 39 % now (9.2 to 12.8 mm). The end-diastolic shape and the report's
  numbers do not move.

Known open after this round (tagged in the audit):
- ME4C shows the RA at about half the LA's area (0.44 at end-diastole, 0.56 at
  end-systole), and does not show the RA dilatation of the TR, PH and ASD
  cases. A shaft turn of the ME station (`ME_TURN` in `js/views.js`, left at 0)
  brings the RA into the sector but breaks the ME4C long-axis, apex, ME
  commissural, ME2C and ME LAX rows; no station on the path reaches 0.7. A
  repair trial at 8, 10 and 12° reached RA / LA 0.59–0.65 at end-diastole and
  0.71–0.75 at end-systole, but the beam then misses the LV apex, which stands
  1.3–2.5 cm off the ME4C + 60 / 90 / 130° planes (0.1–0.35 cm unturned); no
  preset constant brings it back without undoing the turn, so it stays at 0.
- On the omniplane sweep from the ME4C at +45° to +60° without the preset's
  turn, both papillary muscles still stand partly free: three-channel depth
  0.25–0.40 cm (1.0–1.5), double barrel up to 1.0 cm at +60° (2.05), LV pool in
  one piece 0.86–0.93 (0.92).
- The RV inflow view cuts only the mouth of the IVC, and its window lies at
  the lung edge (first lung at 2.05 cm in five cases). In the ASD, VSD and
  tamponade cases a section other than the band is still cut free in that view
  (0.19–0.39 cm²).
- The papillary-level PSAX cuts the RV crescent at the sector edge.
- In the papillary-level PSAX the posteromedial section shrinks in systole
  (ES / ED area 0.43; 0.91 before the muscles were seated on the walls): its
  head lies on the inferior wall, where the tilted plane is higher, and at
  end-systole the plane passes 0.41 cm beyond its tip centre. Tracking the
  plane further (0.65 of the heads' descent instead of 0.3) gives 0.97 but
  brings liver and stomach into the sector (5 %) and moves the PH septum and
  VSD jet rows out of range.
- The apical five-chamber view shows almost no RA (0.35 cm²).

### Review 13: the other groups and the merged tree

The circulation, great-vessel, image-physics, TEE, Doppler and report fixes of
the same round were merged with the cardiac-anatomy fixes above on one branch.
They have **not** been independently re-reviewed either. Rows tagged known open
on the merged tree, beyond those listed above:

- Deferred by the plan: the ascending aorta stands 1.6 cm in front of the RPA
  and the SVC 3.4 cm behind the aorta (ANA-6); the pulmonary trunk crosses the
  A2C plane beside the LA (the LAA ostium leaves the A2C plane at end-systole,
  LAA in plane 2.1 cm² against 2.5); the ME AV SAX / AV LAX omniplane readouts
  follow the model's root orientation; the ME ascending SAX shows a 2.0 cm RPA
  run (3 cm wanted); the ME bicaval caval line and RA depth; the TG LAX beam
  meets the LVOT flow at 48°; the normal pulmonary-vein trace has no atrial
  reversal (S/D 0.64), because the veins are a plain resistance with no
  compliance; colour frame time at stride 2 and 3 (sampling alone is 60 and
  125–135 ms; a Worker or WebGL path is needed).
- Rows that pass on each group's branch but cannot hold together on the merged
  tree (each names both groups in the audit):
  - SUBCOSTAL pleural line, weakest end: the pleura lies on the parietal
    pericardium at the sector edge, and the renderer tapers the line to nothing
    there (vessels + render).
  - Descending aorta TEE: the A-line spacing row finds no flat pleural run and
    the mirror-image correlation is 0.30 against 0.3 (tee / vessels + render).
  - TG 2C: the straightest 3 cm of the lung border bends 0.14 (vessels + tee).
  - Severe MS: mid-grey B-mode planimetry 1.17 cm² against 1.15 (circ +
    render); the dark-orifice planimetry and the report's 0.85 cm² hold.
  - DCM functional MR in PLAX: narrowest colour width 0.60 cm, one pixel over
    (doppler + circ).
  - Tamponade report effusion depth: the small LV leaves a wedge-shaped layer,
    so the shortest caliper through its deepest point reads 2.56 cm against a
    2.32 cm inscribed thickness (heart + report).
  - RV inflow view: the right edge beams run in lung from the skin, so the
    first lung depth is 2.05 cm (wanted beyond 3 cm) in the normal, MS, AS,
    TR, RWMA and VSD cases (heart + vessels). VSD read 4.00 cm on the
    cardiac-anatomy branch only because the edge-beam lung ended at about
    2.45 cm; the merged lung reaches about 2.75 cm.
  - PSAX at the aortic valve: early-systolic blood speckle lifts 22.2 % of the
    RA above grey 40 at phase 0.20, against 20 % (heart + render; 21.3 % on the
    cardiac-anatomy branch, 20.4–21.6 % before).
  - Normal PLAX M-mode: the open anterior mitral leaflet stops 0.4 cm short of
    the M-mode line at 2.7 cm (6 of 120 diastolic columns, no A peak), and
    AV-groove fat lies between the posterior wall and the pericardium in 54
    late-systolic columns (doppler + heart).
- Other open rows: the MR jet is judged in PLAX because the orifice lies off the A4C
  plane; the left lower pulmonary vein ostium is 2.0 cm from the annulus; the
  A3C preset depth leaves 0.45 cm below the LA roof in the normal-size-LA cases
  (the SVC lies beyond it); the tamponade expiratory hepatic-vein reversal
  ratio is 1.31 against 2.

## Known limitations

- It is one idealised adult heart. There is no patient-to-patient variation,
  no sex, body-size or age scaling, and no congenital variants beyond the modelled
  pathologies.
- Speckle follows a simplified deformation (axial shortening and radial
  scaling), not true myocardial strain; out-of-plane motion decorrelation is
  not modelled.
- LAA morphology is simplified and not seen in PSAX-AV.
- The lung acoustic windows are fixed cones and do not respond to probe
  position or respiration.
- Pathology geometry (DCM, AS/LVH, MR, MS, PH, effusion, ASD, VSD, RWMA, TR)
  comes from parameters. It is not image-derived.
- External expert validation (VALIDATION.md §B) remains outstanding.

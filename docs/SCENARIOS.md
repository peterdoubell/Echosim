# Regional wall motion and DCM subcases

The regional selector changes the wall-motion territory, its regional-strain
plot, and the ECG infarct vector together. Each ECG is projected from the same
three-dimensional dipole as the rhythm strip and 12-lead display, preserving
the limb-lead identities and producing reciprocal changes.

Every case the app loads is a **chronic (healed) transmural infarct**
(`buildRwma`: severity 0.85, `chronic: true`): the territory core is a thinned
(about 6 mm at end-diastole against 9-10 mm in the remote walls), echo-bright
scar that does not thicken or move inward. The ECG matches that age: the scar
has no electrical forces, so the initial QRS vector points away from it
(pathological Q waves, 40 ms or wider, in the leads facing the territory), its R
forces are lost, and the ST elevation persists over the akinetic, aneurysmal
scar with a T wave that is not hyperacute. An `{ region, chronic: false }` spec
gives the acute injury pattern instead (normal QRS, ST elevation, hyperacute T).

| Wall-motion example | Q waves | ST elevation | Suggested echo view |
| --- | --- | --- | --- |
| Septal | V1–V2 | V1–V2 | A4C |
| Anteroseptal | V1–V4 | V1–V4 | PSAX |
| Anterior | V3–V4 | V3–V4 | A2C |
| Lateral | I, aVL, V5–V6 | I, aVL, V5–V6; inferior reciprocal depression | A4C |
| Inferior | II, III, aVF | II, III, aVF; reciprocal depression in I, aVL | A2C |
| Inferolateral | II, III, aVF, V5–V6 | II, III, aVF with I, V5–V6; reciprocal V1–V2 depression | PLAX/PSAX |

The wall motion is graded once, from the model's segmental strain (the
bullseye's own values; `report.js wallMotion`): akinetic above -6 % (blue on the
bullseye), hypokinetic from -6 to -13 % (pale to pink), normal at -13 % or below
(red). The report, the bullseye readout, the pathway question, the case
checklist and the challenge feedback all use that grade. For the default septal
(LAD) case it is akinesis of the basal and mid anteroseptal segments, the apical
septal segment and the apex, with hypokinesis of the mid inferoseptal segment
and the apical anterior, inferior and lateral segments (wall motion score index
1.71).

These are illustrative patterns. A wall-motion abnormality does not by itself
imply an infarction or ECG changes; it can also reflect ischaemia without ST
elevation, conduction abnormalities, or other disease, and an old infarct need
not leave persistent ST elevation (here it marks the akinetic, aneurysmal scar).
Coronary territories overlap and vary between individuals.
The simplified dipole is not a diagnostic ECG model, and neighbouring leads can
show changes as well as the principal group. The existing LAD wall deformation
includes apical involvement; the septal label is not an isolated basal-septal
lesion. See the [AHA/ACCF/HRS ECG standardization statement, part VI](https://www.jacc.org/doi/10.1016/j.jacc.2008.12.016)
and the [Fourth Universal Definition of Myocardial Infarction](https://www.jacc.org/doi/10.1016/j.jacc.2018.08.1038).

DCM uses the project's existing **BSE 2020** EF terminology:

| Selection | BSE LVEF band | Solved example LVEF |
| --- | --- | --- |
| Borderline low | 50–54% | 52.3% |
| Impaired | 36–49% | 41.9% |
| Severely impaired | ≤35% | 26.8% |

Contractility, ventricular remodelling, filling pressure and secondary MR vary
between these examples. The circulation still solves EDV and ESV, and EF is
calculated from them; the selector does not overwrite a displayed EF number.
Both the rendered ventricular shortening and the strain plot use that solved
model. These are illustrative degrees of LV dysfunction in a dilated ventricle,
not a statement that EF alone establishes DCM. The default retains the original
severe case used in the learning pathway. The reference intervals and wording
come from the [British Society of Echocardiography guideline](https://pmc.ncbi.nlm.nih.gov/articles/PMC7040881/).

Run `node tools/verify-scenarios.mjs` to verify lead groups, reciprocal changes,
the chronic Q waves (40 ms or wider in each Q-wave lead), regional wall deformation, immediate case switching, EF bands, geometry/EF
agreement and model-cache separation between DCM severities.

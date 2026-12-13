// Task-relative paths for the current pipeline.
// Models name their saved KRA source; PNG snapshots are derived data.
import { defineSnapshotChain } from './deformer/snapshot-chain.ts';
import { companionPngPath, kraFileNames, kraTaskPaths } from './kra-paths.ts';
export const headAngleModelStep = 'step03_angles/model';
export const headMouseMappingStep = 'step04_mouse-mapping';
export const headHairStep = 'step05_hair';
export const headAccessoriesStep = 'step06_head-accessories';
export const headJawStep = 'step07_jaw-line';
export const headPhysicsStep = 'step09_head-physics';
export const headRollStep = 'step08_head-roll';
export const finishingSteps = [headAccessoriesStep, headJawStep] as const;
export type FinishingStep = typeof finishingSteps[number];
export const headAngleSource = 'head-xy';
export const hairSource = 'hair-xy';
export const hairBindingId = 'hairXY';
export const legacyHairStep = 'step07_hair';
// Only these steps publish native model snapshots, in inheritance order.
const headChain = <const T extends string>(hair: T, id: string, source: string) => defineSnapshotChain('nine-axis', [
  { id: headAngleModelStep, forms: { headXY: headAngleSource } },
  { id: headMouseMappingStep, writes: ['vtube'] },
  { id: hair, forms: { [id]: source }, artwork: kraFileNames.characterNineAxis },
  { id: headAccessoriesStep, forms: { accessoriesXY: 'accessories-xy' }, artwork: kraFileNames.characterNineAxis, shadows: true },
  { id: headJawStep, forms: { jawXY: 'jaw-xy' }, artwork: kraFileNames.characterNineAxis, shadows: true },
  { id: headRollStep, forms: { headZ: 'head-z' }, writes: ['vtube'] },
  { id: headPhysicsStep, blendForm: 'physics', writes: ['physics'] },
]);
export const headModels = headChain(headHairStep, hairBindingId, hairSource);
export const legacyHairStage = headChain(legacyHairStep, 'hairX', 'hair-x').stage(legacyHairStep);
export const headModelSteps = headModels.ids;
export const headCouplingStep = 'step10_head-coupling';
export const nineAxisSteps = [
  'step01_video',
  'step02_frames',
  'step03_angles',
  headMouseMappingStep,
  headHairStep,
  ...finishingSteps,
  headRollStep,
  headPhysicsStep,
  headCouplingStep,
] as const;
export const nativeNineAxisSteps = ['step01_video', 'step02_frames', ...headModelSteps.map(id => id.split('/')[0])];
export const nineAxisAngleRounds = ['left', 'up', 'down'] as const;
export const nineAxisModelRounds = [...nineAxisAngleRounds, 'xy'] as const;
export const nineAxisLegacyCornerSteps = ['step03_angles/video', 'step04_frames', 'step05_angle-xy'] as const;
export const hairYawRounds = ['front', 'side', 'back', 'remaining'] as const;
export const nineAxisHairRounds = [...hairYawRounds, 'up', 'down', 'xy'] as const;
export const legacyHeadSteps = {
  [headHairStep]: legacyHairStep, 'step06_head-accessories': 'step08_head-accessories',
  'step07_jaw-line': 'step06_jaw-line', [headRollStep]: 'step11_head-roll',
  [headPhysicsStep]: 'step12_head-physics', [headCouplingStep]: 'step13_head-coupling',
} as const;
export const legacyHeadArtifacts = [...Object.values(legacyHeadSteps), 'step09_head-pitch', 'step10_head-angle-xy'] as const;
export const headDeliverySteps = [...nineAxisSteps, ...nineAxisLegacyCornerSteps, ...legacyHeadArtifacts] as const;
export const headSnapshotSteps = [...headModelSteps, legacyHairStep] as const;
export function canonicalHeadStep(id: string) {
  return Object.entries(legacyHeadSteps).find(([, old]) => old === id)?.[0] ?? id;
}
export const nineAxisBranchSteps: readonly string[] = [headAngleModelStep];
export const nineAxisPitchSteps = ['up', 'down'].map(direction => `step09_head-pitch/${direction}`);
export const nineAxisProgressSteps = nineAxisSteps.flatMap(id => id === 'step03_angles'
  ? [id, ...nineAxisBranchSteps]
  : [id]);
export const nineAxisArtifacts = {
  turnUpperBody: 'nine-axis/step01_video/upper-body.png',
  turnLeft: 'nine-axis/step02_frames/left.png', turnUp: 'nine-axis/step02_frames/up.png', turnDown: 'nine-axis/step02_frames/down.png',
  turnLeftVideo: 'nine-axis/step01_video/left.mp4', turnUpVideo: 'nine-axis/step01_video/up.mp4', turnDownVideo: 'nine-axis/step01_video/down.mp4',
  turnRecord: 'nine-axis/step02_frames/views.json',
  headDeformers: `nine-axis/${headAngleModelStep}/deformers.json`,
  headMouseMapping: `nine-axis/${headMouseMappingStep}/vtube.json`,
  cornerUpVideo: 'nine-axis/step03_angles/video/left-up.mp4', cornerDownVideo: 'nine-axis/step03_angles/video/left-down.mp4',
  cornerVideoRecord: 'nine-axis/step03_angles/video/videos.json',
  cornerUp: 'nine-axis/step04_frames/left-up.png', cornerDown: 'nine-axis/step04_frames/left-down.png',
  angleXYDeformers: 'nine-axis/step05_angle-xy/deformers.json', jawLineDeformers: 'nine-axis/step07_jaw-line/deformers.json',
  jawLineDocument: kraTaskPaths.nineAxisJawLine, jawLineColor: companionPngPath(kraTaskPaths.nineAxisJawLine),
  hairAuthor: `nine-axis/${headHairStep}/hair.json`, hairDeformers: `nine-axis/${headHairStep}/deformers.json`,
  hairDocument: kraTaskPaths.nineAxisHair, hairColor: companionPngPath(kraTaskPaths.nineAxisHair),
  hairSource: `nine-axis/${headHairStep}/source.json`, hairExportRecord: `nine-axis/${headHairStep}/export-record.json`, hairNotes: `nine-axis/${headHairStep}/notes.md`,
  accessoriesAuthor: 'nine-axis/step06_head-accessories/accessories.json', accessoriesDeformers: 'nine-axis/step06_head-accessories/deformers.json',
  accessoriesDocument: kraTaskPaths.nineAxisAccessories, accessoriesColor: companionPngPath(kraTaskPaths.nineAxisAccessories),
  accessoriesSource: 'nine-axis/step06_head-accessories/source.json', accessoriesExportRecord: 'nine-axis/step06_head-accessories/export-record.json', accessoriesNotes: 'nine-axis/step06_head-accessories/notes.md',
  headPitchDeformers: 'nine-axis/step09_head-pitch/deformers.json', headPitchSource: 'nine-axis/step09_head-pitch/source.json', headPitchNotes: 'nine-axis/step09_head-pitch/notes.md',
  headUpAuthor: 'nine-axis/step09_head-pitch/up/head-up.json', headUpDeformers: 'nine-axis/step09_head-pitch/up/deformers.json', headUpNotes: 'nine-axis/step09_head-pitch/up/notes.md',
  headDownAuthor: 'nine-axis/step09_head-pitch/down/head-down.json', headDownDeformers: 'nine-axis/step09_head-pitch/down/deformers.json', headDownNotes: 'nine-axis/step09_head-pitch/down/notes.md',
  headCornersAuthor: 'nine-axis/step10_head-angle-xy/head-xy.json', headCornersDeformers: 'nine-axis/step10_head-angle-xy/deformers.json',
  headCornersSource: 'nine-axis/step10_head-angle-xy/source.json', headCornersNotes: 'nine-axis/step10_head-angle-xy/notes.md',
  headRollDeformers: `nine-axis/${headRollStep}/deformers.json`,
  headPhysics: `nine-axis/${headPhysicsStep}/physics.json`,
  headPhysicsNotes: `nine-axis/${headPhysicsStep}/notes.md`,
  headPhysicsSource: `nine-axis/${headPhysicsStep}/source.json`,
  headCoupling: `nine-axis/${headCouplingStep}/coupling.json`,
  headCouplingSource: `nine-axis/${headCouplingStep}/source.json`,
} as const;
// Match the full historical directory name. Several step numbers now have a
// different meaning. Within each generation, prefer the last cumulative model.
export function previousHeadPath(path: string) {
  const [section, step, ...tail] = path.split('/');
  const previous = legacyHeadSteps[step as keyof typeof legacyHeadSteps];
  return previous && section === 'nine-axis' ? [section, previous, ...tail].join('/') : path;
}
const { headRollDeformers: roll, jawLineDeformers: jaw, accessoriesDeformers: accessories, hairDeformers: hair } = nineAxisArtifacts;
export const headModelCandidates = [
  roll, jaw, accessories, hair, previousHeadPath(roll),
  nineAxisArtifacts.headCornersDeformers, nineAxisArtifacts.headPitchDeformers,
  ...[accessories, hair, jaw].map(previousHeadPath),
];
export const nineAxisStages = {
  y: nineAxisArtifacts.headDeformers, xy: nineAxisArtifacts.angleXYDeformers, jaw: nineAxisArtifacts.jawLineDeformers, hair: nineAxisArtifacts.hairDeformers,
  accessories: nineAxisArtifacts.accessoriesDeformers,
  headPitch: nineAxisArtifacts.headPitchDeformers,
  headCorners: nineAxisArtifacts.headCornersDeformers,
  headRoll: nineAxisArtifacts.headRollDeformers,
} as const;
export type NineAxisStage = keyof typeof nineAxisStages;
export const nineAxisDeformerPaths = new Set<string>([...headModelCandidates, ...Object.values(nineAxisStages), ...nineAxisPitchSteps.map(step => `nine-axis/${step}/deformers.json`)]);

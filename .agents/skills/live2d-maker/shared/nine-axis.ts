// Task-relative paths for the current pipeline.
// Models name their saved KRA source; PNG snapshots are derived data.
import { companionPngPath, kraTaskPaths } from './kra-paths.ts';
export const headRollStep = 'step11_head-roll';
export const headPhysicsStep = 'step12_head-physics';
export const headCouplingStep = 'step13_head-coupling';
export const nineAxisSteps = [
  'step01_video',
  'step02_frames',
  'step03_angles',
  'step04_frames',
  'step05_angle-xy',
  'step06_jaw-line',
  'step07_hair',
  'step08_head-accessories',
  'step09_head-pitch',
  'step10_head-angle-xy',
  headRollStep,
  headPhysicsStep,
  headCouplingStep,
] as const;
export const nineAxisGroups = ['left', 'up', 'down'] as const;
export const nineAxisBranches = ['model', 'video'] as const;
export const nineAxisHairRounds = ['front', 'side', 'back', 'remaining'] as const;
export const nineAxisGroupSteps = nineAxisGroups.map(group => `step03_angles/model/${group}`);
export const nineAxisBranchSteps = nineAxisBranches.map(branch => `step03_angles/${branch}`);
export const nineAxisPitchSteps = ['up', 'down'].map(direction => `step09_head-pitch/${direction}`);
export const nineAxisProgressSteps = nineAxisSteps.flatMap(id => id === 'step03_angles'
  ? [id, nineAxisBranchSteps[0], ...nineAxisGroupSteps, nineAxisBranchSteps[1]]
  : id === 'step09_head-pitch' ? [id, ...nineAxisPitchSteps] : [id]);
export const nineAxisArtifacts = {
  turnUpperBody: 'nine-axis/step01_video/upper-body.png',
  turnLeft: 'nine-axis/step02_frames/left.png', turnUp: 'nine-axis/step02_frames/up.png', turnDown: 'nine-axis/step02_frames/down.png',
  turnLeftVideo: 'nine-axis/step01_video/left.mp4', turnUpVideo: 'nine-axis/step01_video/up.mp4', turnDownVideo: 'nine-axis/step01_video/down.mp4',
  turnRecord: 'nine-axis/step02_frames/views.json',
  headDeformers: 'nine-axis/step03_angles/model/deformers.json',
  angleXDeformers: 'nine-axis/step03_angles/model/left/deformers.json',
  angleUpDeformers: 'nine-axis/step03_angles/model/up/deformers.json', angleDownDeformers: 'nine-axis/step03_angles/model/down/deformers.json',
  mergedDeformers: 'nine-axis/step03_angles/model/merged/deformers.json',
  cornerUpVideo: 'nine-axis/step03_angles/video/left-up.mp4', cornerDownVideo: 'nine-axis/step03_angles/video/left-down.mp4',
  cornerVideoRecord: 'nine-axis/step03_angles/video/videos.json',
  cornerUp: 'nine-axis/step04_frames/left-up.png', cornerDown: 'nine-axis/step04_frames/left-down.png',
  angleXYDeformers: 'nine-axis/step05_angle-xy/deformers.json', jawLineDeformers: 'nine-axis/step06_jaw-line/deformers.json',
  jawLineDocument: kraTaskPaths.nineAxisJawLine, jawLineColor: companionPngPath(kraTaskPaths.nineAxisJawLine),
  hairAuthor: 'nine-axis/step07_hair/hair.json', hairDeformers: 'nine-axis/step07_hair/deformers.json',
  hairDocument: kraTaskPaths.nineAxisHair, hairColor: companionPngPath(kraTaskPaths.nineAxisHair),
  hairSource: 'nine-axis/step07_hair/source.json', hairExportRecord: 'nine-axis/step07_hair/export-record.json', hairNotes: 'nine-axis/step07_hair/notes.md',
  accessoriesAuthor: 'nine-axis/step08_head-accessories/accessories.json', accessoriesDeformers: 'nine-axis/step08_head-accessories/deformers.json',
  accessoriesDocument: kraTaskPaths.nineAxisAccessories, accessoriesColor: companionPngPath(kraTaskPaths.nineAxisAccessories),
  accessoriesSource: 'nine-axis/step08_head-accessories/source.json', accessoriesExportRecord: 'nine-axis/step08_head-accessories/export-record.json', accessoriesNotes: 'nine-axis/step08_head-accessories/notes.md',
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
export const nineAxisStages = {
  x: nineAxisArtifacts.angleXDeformers, up: nineAxisArtifacts.angleUpDeformers, down: nineAxisArtifacts.angleDownDeformers,
  y: nineAxisArtifacts.headDeformers, xy: nineAxisArtifacts.angleXYDeformers, jaw: nineAxisArtifacts.jawLineDeformers, hair: nineAxisArtifacts.hairDeformers,
  accessories: nineAxisArtifacts.accessoriesDeformers,
  headPitch: nineAxisArtifacts.headPitchDeformers,
  headCorners: nineAxisArtifacts.headCornersDeformers,
  headRoll: nineAxisArtifacts.headRollDeformers,
} as const;
export type NineAxisStage = keyof typeof nineAxisStages;
export const nineAxisDeformerPaths = new Set<string>([...Object.values(nineAxisStages), ...nineAxisPitchSteps.map(step => `nine-axis/${step}/deformers.json`)]);

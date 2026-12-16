import { kraFileNames } from './kra-paths.ts';

// Task-relative paths for the body nine-axis pipeline.
// Saved KRA files remain the source of truth; PNG exports are derived caches.
export const bodyVerticalStep = 'step01_body-y';
export const bodyTurnStep = 'step02_body-x';
export const bodyTiltStep = 'step03_body-z';
export const bodyShadingStep = 'step06_body-shading';
export const bodyPhysicsStep = 'step07_body-physics';
export const bodyDistanceStep = 'step04_body-distance';
export const bodyTranslationStep = 'step05_body-translation';
export const bodyVtubeStep = 'step08_body-vtube';
const bodyTables = ['deformers.json', 'parameters.json', 'physics.json'] as const;
export const nativeBodyFiles = {
  [bodyVerticalStep]: [...bodyTables, 'forms/bodyY.json'],
  [bodyTurnStep]: [...bodyTables, 'forms/bodyX.json'],
  [bodyTiltStep]: [...bodyTables, 'forms/bodyZ.json'],
  [bodyDistanceStep]: [...bodyTables, 'forms/bodyDistance.json'],
  [bodyTranslationStep]: [...bodyTables, 'forms/bodyTranslation.json'],
  [bodyShadingStep]: [...bodyTables, 'forms/bodyShading.json', kraFileNames.characterNineAxis, 'shadows.json'],
  [bodyPhysicsStep]: [...bodyTables, 'forms/physics.json'],
  [bodyVtubeStep]: [...bodyTables, 'vtube.json'],
} as const;
export type NativeBodyStep = keyof typeof nativeBodyFiles;
export const isNativeBodyStep = (id: string): id is NativeBodyStep => Object.hasOwn(nativeBodyFiles, id);
export const bodyNineAxisSteps = ['step01_preparation', 'step02_body-y', 'step03_body-plan', 'step04_body-x', 'step05_body-z', 'step06_body-lean'] as const;
export type BodyNineAxisStep = typeof bodyNineAxisSteps[number];
export const bodyNineAxisRounds = ['body_y'] as const;
export const bodyStepFiles = {
  step01_preparation: ['deformers.json', 'body_parts_manifest.json', 'export-record.json', 'source.json'],
  'step02_body-y': ['deformers.json', 'rig.json', 'body-progress.json'],
  'step03_body-plan': ['plan.json'],
  'step04_body-x': ['deformers.json', 'x.json'],
  'step05_body-z': ['deformers.json', 'z.json'],
  'step06_body-lean': ['deformers.json', 'lean.json'],
} as const satisfies Record<BodyNineAxisStep, readonly string[]>;

export const bodyNineAxisArtifacts = {
  preparationDeformers: 'body-nine-axis/step01_preparation/deformers.json',
  preparationManifest: 'body-nine-axis/step01_preparation/body_parts_manifest.json',
  preparationExportRecord: 'body-nine-axis/step01_preparation/export-record.json',
  preparationSource: 'body-nine-axis/step01_preparation/source.json',
  bodyYDeformers: 'body-nine-axis/step02_body-y/deformers.json',
  bodyYRig: 'body-nine-axis/step02_body-y/rig.json',
  bodyYState: 'body-nine-axis/step02_body-y/y.json',
  bodyYProgress: 'body-nine-axis/step02_body-y/body-progress.json',
  bodyPlan: 'body-nine-axis/step03_body-plan/plan.json',
  bodyXDeformers: 'body-nine-axis/step04_body-x/deformers.json',
  bodyXState: 'body-nine-axis/step04_body-x/x.json',
  bodyZDeformers: 'body-nine-axis/step05_body-z/deformers.json',
  bodyZState: 'body-nine-axis/step05_body-z/z.json',
  bodyLeanDeformers: 'body-nine-axis/step06_body-lean/deformers.json',
  bodyLeanState: 'body-nine-axis/step06_body-lean/lean.json',
} as const;

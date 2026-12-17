import { kraFileNames } from './kra-paths.ts';

// Task-relative paths for the body nine-axis pipeline.
// Saved KRA files remain the source of truth; PNG exports are derived caches.
export const bodyTurnStep = 'step01_body-x';
export const bodyVerticalStep = 'step02_body-y';
export const bodyTiltStep = 'step03_body-z';
export const bodyZposStep = 'step04_zpos';
export const bodyXposStep = 'step05_xpos';
export const bodyShadingStep = 'step06_body-shading';
export const bodyPhysicsStep = 'step07_body-physics';
export const bodyVtubeStep = 'step08_body-vtube';
const bodyTables = ['deformers.json', 'parameters.json', 'physics.json'] as const;
export const nativeBodyFiles = {
  [bodyTurnStep]: [...bodyTables, 'forms/bodyX.json'],
  [bodyVerticalStep]: [...bodyTables, 'forms/bodyY.json'],
  [bodyTiltStep]: [...bodyTables, 'forms/bodyZ.json'],
  [bodyZposStep]: [...bodyTables, 'forms/bodyPosZ.json'],
  [bodyXposStep]: [...bodyTables, 'forms/bodyPosX.json'],
  [bodyShadingStep]: [...bodyTables, 'forms/bodyShading.json', kraFileNames.characterNineAxis, 'shadows.json'],
  [bodyPhysicsStep]: [...bodyTables, 'forms/body-physics.json'],
  [bodyVtubeStep]: [...bodyTables, 'vtube.json'],
} as const;
export type NativeBodyStep = keyof typeof nativeBodyFiles;
export const isNativeBodyStep = (id: string): id is NativeBodyStep => Object.hasOwn(nativeBodyFiles, id);

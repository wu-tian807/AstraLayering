// Task-relative paths for the body nine-axis pipeline.
// Saved KRA files remain the source of truth; PNG exports are derived caches.
export const bodyNineAxisSteps = ['step01_preparation', 'step02_body-xyz'] as const;
export type BodyNineAxisStep = typeof bodyNineAxisSteps[number];
export const bodyNineAxisRounds = ['body_y'] as const;
export const bodyStepFiles = {
  step01_preparation: ['deformers.json', 'body_parts_manifest.json', 'export-record.json', 'source.json'],
  'step02_body-xyz': ['body.json', 'deformers.json', 'rig.json', 'body-progress.json'],
} as const satisfies Record<BodyNineAxisStep, readonly string[]>;

export const bodyNineAxisArtifacts = {
  preparationDeformers: 'body-nine-axis/step01_preparation/deformers.json',
  preparationManifest: 'body-nine-axis/step01_preparation/body_parts_manifest.json',
  preparationExportRecord: 'body-nine-axis/step01_preparation/export-record.json',
  preparationSource: 'body-nine-axis/step01_preparation/source.json',
  xyzDeformers: 'body-nine-axis/step02_body-xyz/deformers.json',
  xyzRig: 'body-nine-axis/step02_body-xyz/rig.json',
  xyzProgress: 'body-nine-axis/step02_body-xyz/body-progress.json',
} as const;

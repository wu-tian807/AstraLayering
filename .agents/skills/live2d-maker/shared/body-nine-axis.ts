// Task-relative paths for the body nine-axis pipeline.
// Saved KRA files remain the source of truth; PNG exports are derived caches.
export const bodyNineAxisSteps = ['step01_preparation'] as const;
export type BodyNineAxisStep = typeof bodyNineAxisSteps[number];

export const bodyNineAxisArtifacts = {
  preparationDeformers: 'body-nine-axis/step01_preparation/deformers.json',
  preparationManifest: 'body-nine-axis/step01_preparation/body_parts_manifest.json',
  preparationExportRecord: 'body-nine-axis/step01_preparation/export-record.json',
  preparationSource: 'body-nine-axis/step01_preparation/source.json',
} as const;

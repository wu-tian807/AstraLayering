// Pure step identities shared by runners, conversion and browser previews.
// A section is a directory of steps named stepNN or stepNN_<note>; the number
// orders the chain and the note only describes the step. Steps sharing a
// number are alternatives: a run takes one of them.
export const stepPattern = /^step(\d{2})(?:_([a-z0-9][a-z0-9-]*))?$/;
export const stepNumber = name => {
  const match = stepPattern.exec(name);
  return match ? Number(match[1]) : undefined;
};
export const stepName = (number, note) => `step${String(number).padStart(2, '0')}${note ? `_${note}` : ''}`;
// A step that holds one record per item, such as one per group or per depth.
export const stepPath = (name, ...items) => [name, ...items].join('/');

// The coordinator and the recovery toolbar use the same ordinary step candidates.
export const stepNeedsRecovery = ({ status, missing = [] }, action) => status === 'running'
  || action === 'resume' && status === 'unmarked'
  || action === 'retry' && !!missing?.length;

export const modelSectionIds = ['nine-axis', 'body-nine-axis', 'facial-rig', 'default-motion'];
export const isModelSection = id => modelSectionIds.includes(id);

// Preserve explicit ranges and saved endpoints when resuming older tasks.
export function defaultTaskEnd(from, savedEnd, live) {
  const end = modelSectionIds.at(-1);
  if (!savedEnd) return live ? end : 'shadow';
  if (!isModelSection(from) && from !== 'normal-depth') {
    if (live && savedEnd === 'shadow') return end;
    if (live === false && (savedEnd === end || savedEnd === 'nine-axis')) return 'shadow';
  }
  return savedEnd;
}

// The part sections' steps. Clothing parts use the same numbers; their single
// preparation step leaves 02–07 unused.
export const partSteps = {
  original: 'step01_original', options: 'step02_options', subject: 'step03_subject', standard: 'step04_standard',
  cutout: 'step04_cutout', passthrough: 'step04_passthrough',
  simplified: 'step05_simplified', base: 'step06_base', ready: 'step07_ready',
  initial: 'step08_initial', outline: 'step09_outline',
  children: 'step12_children', merge: 'step13_merge', occlusion: 'step14_occlusion',
};
export const standardReferenceSteps = [partSteps.standard, partSteps.cutout, partSteps.passthrough];
export const clothingPreparationStep = 'step01_preparation';
// The mask and map sections use separate step directories.
export const shadowStep = mode => stepName(1, mode);

// Group items: a child group nests as <parent>/children/<name>.
export const groupDepth = id => id.split('/').length - 1;
export const groupItem = id => id.split('/').flatMap((segment, index) => index ? ['children', segment] : [segment]).join('/');
export const layerItem = depth => `depth${String(depth + 1).padStart(2, '0')}`;
export const parentGroupId = id => id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : undefined;
// A group's own step, as a section-relative ID.
export const groupStepId = (id, step) => stepPath(partSteps[step], groupItem(id));

// Relative to the task root. Used by producers, inspectors, export and the browser.
export function partFiles(section) {
  const clothing = section === 'clothing-part-layering';
  const prefix = clothing ? 'clothing-' : '';
  return {
    groups: prefix + 'groups.json', occlusion: prefix + 'occlusion.json',
    parts: clothing ? 'parts/clothing' : 'parts/character',
    preview: prefix + 'preview.svg', depth: prefix + 'occlusion.svg',
    reference: clothing ? 'clothing.png' : 'base-subject.png',
  };
}

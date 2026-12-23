import { t } from './i18n.js';
// Display-only definitions, matched to the existing preparation, part and raster runners.
// Execution states are supplied by the read-only task snapshot; these are labels only.
import { partFiles, partSteps as partStepIds, groupStepId } from './step-paths.js';
import { aggregateStatus } from './execution-state.js';
const localizedPhases = () => [['outline', t('progress.outline')], ['children', t('progress.children')]];
export const groupPhases = localizedPhases();
// throttled: waiting to retry after a 429 or other temporary error; the agent keeps its slot and resumes on its own.
// A summary stays running or throttled while any part still is, and only then shows a failure.
export const statusNames = Object.fromEntries([
  'unrecorded', 'pending', 'running', 'throttled', 'available', 'done', 'failed', 'blocked', 'interrupted', 'saving', 'unconfirmed',
].map(status => [status, t('status.' + status)]));
export const displayStatus = (status, hasArtifacts = false) => status === 'skipped' ? 'done'
  : Object.hasOwn(statusNames, status) ? status : hasArtifacts ? 'available' : 'pending';
export const statusLabel = status => t('status.' + displayStatus(status));

export function groupSummary(group) {
  const values = groupPhases.map(([id]) => group.webPhases?.[id]);
  // A branch is complete only when all descendants are complete. The detail
  // panel still shows the selected node's own two markers independently.
  for (const child of group.groups ?? []) values.push(groupSummary(child).status);
  const status = aggregateStatus(values);
  return { status, text: statusLabel(status) };
}

function latestSvgArtifacts(items, files, versions) {
  return items.filter(item => item.kind === 'image' && /\.svg$/i.test(item.path) && files.has(item.path))
    .sort((a, b) => Number(versions[b.path]?.split(':')[0] ?? 0) - Number(versions[a.path]?.split(':')[0] ?? 0)).slice(0, 1);
}
export function groupPreviewArtifacts(_group, phaseFiles, files, versions = {}) {
  return groupStagePreviewArtifacts('outline', phaseFiles, files, versions);
}

export function groupStagePreviewArtifacts(phase, phaseFiles, files, versions = {}) {
  return latestSvgArtifacts(phaseFiles[phase], files, versions);
}

export function groupStageNodes(group) {
  return localizedPhases().map(([id, title]) => ({
    id, title, status: group.webPhases?.[id] || 'pending', detail: group.webDetails?.[id] || '',
  }));
}

const step = (id, title, status, children = [], note = '') => ({ id, title, status, children, note });
const partSteps = clothing => [
  step('preparation', t('progress.prepare'), 'pending', clothing
    ? [step('clothing', t('progress.clothing'), 'pending')]
    : [step('subject', t('progress.subject'), 'pending'), step('standard', t('progress.standard'), 'pending'),
      step('simplified', t('progress.simplify'), 'pending'), step('base', t('progress.base'), 'pending')]),
  step('initial', t('progress.initial'), 'pending'),
  step('layers', t('progress.layers'), 'pending', localizedPhases().map(([id, title]) => step(id, title, 'pending')),
    t('progress.layersHint')),
  step('merge', t('progress.merge'), 'pending'),
  step('occlusion', t('progress.occlusion'), 'pending'),
];

const rasterSteps = clothing => [
  step('step01', clothing ? t('progress.clothingPaint') : t('progress.paint'), 'pending', [], t('progress.paintHint')),
  step('step02', clothing ? t('progress.edges') : t('progress.smooth'), 'pending', [],
    t('progress.smoothHint')),
  ...(clothing ? [] : [step('step03', t('progress.lining'), 'pending')]),
];

const bodyStage = (id, title, source, note) => ({ ...step(id, title, 'pending', [], note), source });
const bodySteps = () => [
  bodyStage('step01_body-x', t('progress.bodyX'), 'bodyX', t('progress.bodyXHint')),
  bodyStage('step02_body-y', t('progress.bodyY'), 'bodyY', t('progress.bodyYHint')),
  bodyStage('step03_body-z', t('progress.bodyZ'), 'bodyZ', t('progress.bodyZHint')),
  bodyStage('step04_zpos', t('progress.distance'), null, t('progress.distanceHint')),
  bodyStage('step05_xpos', t('progress.move'), 'bodyPosX', t('progress.moveHint')),
  bodyStage('step06_body-physics', t('progress.physics'), 'body-physics', t('progress.physicsHint')),
  bodyStage('step07_body-shading', t('progress.shade'), 'bodyShading', t('progress.shadeHint')),
  bodyStage('step08_body-vtube', t('progress.tracking'), null, t('progress.trackingHint')),
];
const localizedSteps = () => [
  partSteps(false), rasterSteps(false), partSteps(true), rasterSteps(true),
  [step('step01', t('progress.assembly'), 'pending', [],
    t('progress.assemblyHint'))],
  [{ ...step('step01', t('progress.masks'), 'pending') }],
  [step('step01_video', t('progress.video'), 'pending'),
    step('step02_angles', t('progress.angles'), 'pending', [], t('progress.anglesHint')),
    step('step03_hair', t('progress.hair'), 'pending', [], t('progress.hairHint')),
    step('step04_head-accessories', t('progress.accessories'), 'pending', [], t('progress.accessoriesHint')),
    step('step05_head-roll', t('progress.roll'), 'pending', [], t('progress.rollHint')),
    step('step06_head-physics', t('progress.headPhysics'), 'pending', [], t('progress.headHint')),
    step('step07_jaw-line', t('progress.jaw'), 'pending', [], t('progress.jawHint'))],
  bodySteps(),
  [step('step01_artwork', t('progress.face'), 'pending', [], t('progress.faceHint')),
    step('step02_clean-overlays', t('progress.clean'), 'pending', [], t('progress.cleanHint')),
    step('step03_mouth', t('progress.mouth'), 'pending', [], t('progress.mouthHint')),
    step('step04_brows', t('progress.brows'), 'pending', [], t('progress.browsHint')),
    step('step05_eye-detail', t('progress.detail'), 'pending', [], t('progress.detailHint')),
    step('step06_eyes', t('progress.eyes'), 'pending', [], t('progress.eyesHint')),
    step('step07_eye-physics', t('progress.eyePhysics'), 'pending', [], t('progress.eyePhysicsHint')),
    step('step08_facial-vtube', t('processFiles.tracking'), 'pending', [], t('progress.faceTrackingHint')),
    step('step09_expressions', t('progress.presets'), 'pending', [], t('progress.presetHint'))],
  [{ ...step('step01', t('progress.maps'), 'pending') }],
  [step('step01_plan', t('progress.plan'), 'pending', [], t('progress.planHint')),
    step('step02_active-idle', t('progress.idle'), 'pending', [], t('progress.idleHint'))],
];

export const sectionSteps = localizedSteps();
export const nativeBodySteps = sectionSteps[7];

export function groupLayers(groups) {
  const layers = [];
  function visit(nodes, depth) {
    for (const node of nodes) {
      (layers[depth] ??= []).push(node);
      visit(node.groups || [], depth + 1);
    }
  }
  visit(groups, 0);
  return layers;
}

// Known artifact contracts; the UI only displays files present in the selected task.
const image = (path, label) => ({ path, label, kind: 'image' });
const file = (path, label) => ({ path, label, kind: 'file' });
const video = (path, label) => ({ path, label, kind: 'video' });
const viewName = name => ({ left: t('artifact.turn'), up: t('artifact.up'), down: t('artifact.down'), 'left-up': t('artifact.leftUp'), 'left-down': t('artifact.leftDown') })[name] || name;
const rasterDelivery = (kra, png) => [
  ...(png ? [image(png, t('artifact.png'))] : []), file(kra, t('artifact.kra')),
];
const mergePreviews = () => ({
  'part-layering': image(partFiles('part-layering').preview, t('artifact.preview')),
  'clothing-part-layering': image(partFiles('clothing-part-layering').preview, t('artifact.clothingSvg')),
});

// The published preview lives at the task root, outside its draft's workspace.
export function publishedSvg(path, files) {
  if (!path.endsWith('.draft.svg')) return;
  for (const [section, preview] of Object.entries(mergePreviews())) {
    if (path === section + '/preview.draft.svg' ||
        (path.startsWith(`workspace/${section}/${partStepIds.merge}/`) && path.endsWith('/preview.draft.svg'))) {
      return files.has(preview.path) ? preview : undefined;
    }
  }
  const published = path.replace(/\.draft\.svg$/, '.svg');
  if (files.has(published)) return image(published, published.split('/').at(-1));
}

function localizedArtifacts() {
  const merge = mergePreviews();
  const stepArtifacts = [
    {
      preparation: [],
      standard: [image('standard.png', t('artifact.reference'))],
      simplified: [image('simplified-subject.png', t('artifact.simplified'))],
      base: [image('base-subject.png', t('artifact.baseReference'))],
      initial: [file(partFiles('part-layering').groups, t('artifact.tree'))],
      merge: [image('part-layering/preview.draft.svg', t('artifact.draft')), merge['part-layering']],
      occlusion: [image(partFiles('part-layering').depth, t('artifact.depth')), file(partFiles('part-layering').occlusion, t('artifact.table'))],
    },
    {
      step01: rasterDelivery('base-character.kra'),
      step02: rasterDelivery('base-character.kra', 'base-character.png'),
      step03: rasterDelivery('base-character.kra', 'base-character.png'),
    },
    {
      clothing: [image('clothing.png', t('artifact.clothingReference'))],
      initial: [file(partFiles('clothing-part-layering').groups, t('artifact.tree'))],
      merge: [image('clothing-part-layering/preview.draft.svg', t('artifact.clothingDraft')), merge['clothing-part-layering']],
      occlusion: [image(partFiles('clothing-part-layering').depth, t('artifact.depth')), file(partFiles('clothing-part-layering').occlusion, t('artifact.table'))],
    },
    {
      step01: rasterDelivery('clothing.kra'),
      step02: rasterDelivery('clothing.kra'),
    },
    {
      step01: [...rasterDelivery('character.kra', 'character.png'), image('final-overall-comparison.jpg', t('artifact.compare'))],
    },
  ];

  stepArtifacts.push({
    step01: [image('character.png', t('artifact.shadows')), image('face-review.png', t('artifact.faceShadows')), file('character.kra', t('artifact.shadowKra')), file('shadows.json', t('artifact.clipping'))],
  });
  const modelArtifacts = (source, extra = []) => [
    ...extra, ...source ? [file('forms/' + source + '.json', t('workbench.keyform'))] : [],
    file('parameters.json', t('artifact.parameters')), file('deformers.json', t('artifact.model')),
  ];
  const drawing = file('character.kra', t('artifact.artwork'));
  const artwork = [drawing, file('shadows.json', t('studioView.shadows'))];
  const directions = ['left', 'up', 'down'];
  stepArtifacts.push({
    step01_video: directions.map(name => video('videos/' + name + '.mp4', viewName(name) + t('artifact.videoSuffix'))),
    step02_angles: modelArtifacts('head-xy'),
    step03_hair: modelArtifacts('hair-xy', [drawing]),
    'step04_head-accessories': modelArtifacts('accessories-xy', [drawing]),
    'step05_head-roll': modelArtifacts('head-z'),
    'step06_head-physics': modelArtifacts('head-physics', [file('physics.json', t('progress.headPhysics'))]),
    'step07_jaw-line': modelArtifacts('jaw-xy', [...artwork, file('physics.json', t('artifact.cumulative'))]),
  });
  stepArtifacts.push(Object.fromEntries(nativeBodySteps.map(({ id, source }) => [id, modelArtifacts(source, [
    ...source === 'bodyShading' ? artwork : [], file('physics.json', t('artifact.cumulative')),
    ...id === 'step08_body-vtube' ? [file('vtube.json', t('artifact.mapping'))] : [],
  ])])));
  const facialArtwork = [...artwork, file('facial_parts_manifest.json', t('artifact.audit'))];
  stepArtifacts.push({
    step01_artwork: facialArtwork, 'step02_clean-overlays': facialArtwork, 'step05_eye-detail': facialArtwork,
    step03_mouth: modelArtifacts('facial-mouth'), step04_brows: modelArtifacts(), step06_eyes: modelArtifacts(),
    'step07_eye-physics': [file('physics.json', t('artifact.eyeConfig'))],
    'step08_facial-vtube': [file('vtube.json', t('processFiles.tracking'))],
    step09_expressions: [file('expressions.json', t('artifact.expressions'))],
  });
  stepArtifacts.push({ step01: [image('lighting/normal.png', t('studioView.normal')), image('lighting/depth.png', t('studioView.depthMap'))] });
  stepArtifacts.push({
    step01_plan: [file('motion-plan.json', t('artifact.motionPlan'))],
    'step02_active-idle': [file('physics.json', t('artifact.activePhysics')), file('motions.json', t('artifact.motions'))],
  });
  return stepArtifacts;
}
export const stepArtifacts = localizedArtifacts();

export function groupArtifacts(section, group, files = new Set()) {
  const svg = (path, label, draft) => [
    image(path.replace(/\.svg$/, '.draft.svg'), t('artifact.intermediate', { label })),
    ...(workspace ? [image(draft, t('artifact.intermediate', { label }))] : []),
    image(path, label),
  ];
  const workspace = group.webWorkspace;
  const extracted = `${workspace}/extracted.png`;
  const incoming = `${workspace}/extracted.incoming.png`;
  return {
    outline: [
      ...svg(`${partFiles(section).parts}/${group.id}.svg`, t('workbench.svg'), `${workspace}/outline.draft.svg`),
      image(`${partFiles(section).parts}/${group.id}.png`, t('artifact.published')),
      ...(workspace ? [image(!files.has(extracted) && files.has(incoming) ? incoming : extracted, t('artifact.extracted'))] : []),
    ],
    children: [],
  };
}

// Find the same group's available SVG when an open draft disappears.
export function replacementGroupDraft(path, section, groups, files, versions = {}) {
  for (const group of groupLayers(groups).flat()) {
    const { outline } = groupArtifacts(section, group);
    if (outline.some(item => item.path === path && /\.svg$/i.test(item.path))) {
      return latestSvgArtifacts(outline, files, versions)[0] ?? null;
    }
  }
  return undefined;
}

// Keep existing stage numbers stable for shared URLs and custom preview panels.
// Execution order comes only from the scheduler. Standalone sections can still be inspected.
export function workflowView(models, sections) {
  const stages = [
    {name:t('knowledge.partsStage'),id:'part-layering'}, {name:t('knowledge.paint'),id:'raster-layering'},
    {name:t('knowledge.clothingParts'),id:'clothing-part-layering'}, {name:t('knowledge.clothingPaint'),id:'clothing-raster-layering'},
    {name:t('knowledge.assembly'),id:'character-assembly'}, {name:t('progress.shadowMasks'),id:'shadow'},
  ];
  const slots = new Map([['nine-axis', 6], ['body-nine-axis', 7], ['facial-rig', 8], ['default-motion', 10]]);
  stages[9] = {name:t('progress.lighting'), id:'normal-depth'};
  const sectionSteps = localizedSteps(), stepArtifacts = localizedArtifacts();
  const templates = [...sectionSteps], artifacts = [...stepArtifacts];
  const registered = new Map();
  for (const model of models) {
    const index = slots.get(model.id) ?? Math.max(stages.length, sectionSteps.length);
    stages[index] = { id: model.id, name: model.name };
    registered.set(model.id, index);
    templates[index] = model.steps.map(id => sectionSteps[index]?.find(item => item.id === id) ?? step(id, id, 'pending'));
    artifacts[index] = { ...stepArtifacts[index] };
    artifacts[index][model.steps.at(-1)] ??= [file(model.output, model.output)];
  }
  const liveRoute = sections.filter(id => registered.has(id));
  const order = [...liveRoute, ...[...registered.keys()].filter(id => !liveRoute.includes(id))];
  const mergeStages = [4, 5, 9, ...order.map(id => registered.get(id))];
  function workflowSectionVisible(id, run, observed) {
    if (id.startsWith('clothing-')) return run?.clothingMode !== 'off' && observed;
    if (id === 'normal-depth') return observed || !!run && (run.from === id || run.to === id
      || run.normalDepth && (run.to === 'shadow' || liveRoute.includes(run.to)) && !registered.has(run.from));
    if (!registered.has(id)) return true;
    const index = liveRoute.indexOf(id);
    return observed || index >= 0 && index >= liveRoute.indexOf(run?.from) && index <= liveRoute.indexOf(run?.to);
  }
  return { stages, stepTemplates: templates, stepArtifacts: artifacts, mergeStages, liveRoute, workflowSectionVisible };
}

export function workflowSectionHasProducts(id, files, versions = {}) {
  const has = path => files.has(path) && !versions[path]?.endsWith(':0');
  if (id === 'normal-depth') {
    return ['lighting']
      .some(directory => ['normal.png', 'depth.png'].some(name => has(directory + '/' + name)));
  }
  const markers = {
    'nine-axis': ['videos/left.mp4', 'forms/head-xy.json'],
    'body-nine-axis': ['forms/bodyX.json'], 'facial-rig': ['facial_parts_manifest.json', 'forms/facial-mouth.json'],
    'default-motion': ['motion-plan.json', 'forms/default-motion.json'],
  };
  return markers[id]?.some(has) ?? false;
}

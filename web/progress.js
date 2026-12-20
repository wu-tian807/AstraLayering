// Display-only definitions, matched to the existing preparation, part and raster runners.
// Execution states are supplied by the read-only task snapshot; these are labels only.
import { partFiles, partSteps as partStepIds, groupStepId } from './step-paths.js';
import { aggregateStatus } from './execution-state.js';
export const groupPhases = [['outline', '提取与修刻 SVG'], ['children', '直属结构拆分']];
// throttled: waiting to retry after a 429 or other temporary error; the agent keeps its slot and resumes on its own.
// A summary stays running or throttled while any part still is, and only then shows a failure.
export const statusNames = {unrecorded:'未记录', pending:'待执行', running:'进行中', throttled:'限流等待', available:'已有产物', done:'已完成', failed:'执行失败', blocked:'上游阻断', interrupted:'已中断', saving:'待完成提交', unconfirmed:'待续跑'};
export const displayStatus = (status, hasArtifacts = false) => status === 'skipped' ? 'done'
  : Object.hasOwn(statusNames, status) ? status : hasArtifacts ? 'available' : 'pending';
export const statusLabel = status => statusNames[displayStatus(status)];

export function groupSummary(group) {
  const values = groupPhases.map(([id]) => group.webPhases?.[id]);
  // A branch is complete only when all descendants are complete. The detail
  // panel still shows the selected node's own two markers independently.
  for (const child of group.groups ?? []) values.push(groupSummary(child).status);
  const status = aggregateStatus(values);
  return { status, text: statusNames[status] };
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
  return groupPhases.map(([id, title]) => ({
    id, title, status: group.webPhases?.[id] || 'pending', detail: group.webDetails?.[id] || '',
  }));
}

const step = (id, title, status, children = [], note = '') => ({ id, title, status, children, note });
const partSteps = clothing => [
  step('preparation', '准备参考', 'pending', clothing
    ? [step('clothing', '提取纯衣服参考', 'pending')]
    : [step('subject', '判断输入主体', 'pending'), step('standard', '标准参考', 'pending'),
      step('simplified', '判断并简化角色', 'pending'), step('base', '生成素体参考', 'pending')]),
  step('initial', '首次分组', 'pending'),
  step('layers', '逐层拆分', 'pending', groupPhases.map(([id, title]) => step(id, title, 'pending')),
    '每层先提取与修刻三态 SVG，再拆分直属结构并进入下一层。终止 part 不再拆子组。'),
  step('merge', '合成分块预览', 'pending'),
  step('occlusion', '遮挡深度规划', 'pending'),
];

const rasterSteps = clothing => [
  step('step01', clothing ? '衣服分件、补全与拼装' : '分层、补全与 Krita 交付', 'pending', [], '检查轮廓、明显画风差异与补绘衔接；最多两轮反馈，修复结束后 step01 完成。'),
  step('step02', clothing ? '衣服边缘与衔接精修' : '边缘柔化与去锯齿', 'pending', [],
    '沿用已确认结构，精修柔边、线条与细微接缝；完成自检后交付。'),
  ...(clothing ? [] : [step('step03', '优化素体内衬与防穿帮', 'pending')]),
];

const bodyStage = (id, title, source, note) => ({ ...step(id, title, 'pending', [], note), source });
export const nativeBodySteps = [
  bodyStage('step01_body-x', '身体 X', 'bodyX', '原地转身，建立腰胯、胸肩和手臂的前后关系。'),
  bodyStage('step02_body-y', '身体 Y', 'bodyY', '胸肩俯仰，按需修正与转身叠加时的姿势。'),
  bodyStage('step03_body-z', '身体 Z', 'bodyZ', '侧倾、承重与肩颈衔接。'),
  bodyStage('step04_zpos', '日常远近', null, '靠近时头肩略放大下沉，退远时轻收，保持原姿势的支撑。'),
  bodyStage('step05_xpos', '角色横移', 'bodyPosX', '按姿势条件选择是否让角色整体横移，复查转身和侧倾组合。'),
  bodyStage('step06_body-physics', '身体物理', 'body-physics', '头身四肢与迈步、衣裙与附肢、局部软组织、联合验收。'),
  bodyStage('step07_body-shading', '身体明暗', 'bodyShading', '先处理已有投影挂载与修形，再修补露底并按需制作下蹲明暗。'),
  bodyStage('step08_body-vtube', '头身面捕', null, '校准日常转头行程、头身联动与角色位移。'),
];
export const sectionSteps = [
  partSteps(false), rasterSteps(false), partSteps(true), rasterSteps(true),
  [step('step01', '人物与衣服 KRA 组装', 'pending', [],
    '同一 agent 调整穿戴关系、必要遮罩与局部笔触，重开验收并导出 KRA 和合成 PNG。')],
  [{ ...step('step01', 'Live2D 蒙版', 'pending') }],
  [step('step01_video', '单轴视频生成', 'pending'),
    step('step02_angles', '头部二维模型', 'pending', [], '同一会话观看三向视频并按需抽帧存入 frames/，制作单轴和斜角并检查整个二维参数表。'),
    step('step03_hair', '头发制作', 'pending', [], '同一会话复用已有参考帧，完成四轮左右转头、整头发抬头、低头与二维斜角。'),
    step('step04_head-accessories', '头部其他物件', 'pending', [], '同会话分两轮：先制作贴合与整体随动件，再制作兽角、帽子、立体眼镜与面具等强纵深立体件。'),
    step('step05_head-roll', '头部 Z 轴', 'pending', [], '根据已完成的头部模型生成有限幅度的歪头。'),
    step('step06_head-physics', '头部物理', 'pending', [], '同会话分三轮：先做头发物理，再按需做兽耳弹性物理，最后做头部柔软挂件物理与整头联合验收。'),
    step('step07_jaw-line', '下颌线与头部阴影', 'pending', [], '先处理已有投影挂载与修形，再完成下颌线、头颈衔接和转面明暗。')],
  nativeBodySteps,
  [step('step01_artwork', '五官画稿补全', 'pending', [], '复制上游 KRA 与 shadows.json，由 Krita agent 审计眼/眉/嘴基础部件、嘴唇构型与睫毛投影并按需补绘。'),
    step('step02_clean-overlays', '隐藏非基础图案', 'pending', [], '由 Krita agent 关掉非基础特殊表情图案（星星眼、流汗、脸红等）的默认可见开关。'),
    step('step03_mouth', '嘴部绑定（二维）', 'pending', [], '继承干净画稿与累计模型，制作 ParamMouthForm × ParamMouthOpenY 二维精细嘴形（不做 vtube.json）。'),
    step('step04_brows', '眉毛绑定（6 轴）', 'pending', [], '继承嘴部累计模型，制作左右眉高度、角度与形状六轴（不做 vtube.json）。'),
    step('step05_eye-detail', '眼部晶体精修', 'pending', [], '按角色画风对眼珠做晶体精修与细节分层（不新增参数）。'),
    step('step06_eyes', '眼部几何绑定', 'pending', [], '继承眼部精修画稿与累计模型，3 轮制作睁闭弧线、笑眼二维与视线二维（不做 vtube.json）。'),
    step('step07_eye-physics', '眼部果冻与光效物理', 'pending', [], '继承眼部几何与累计模型，制作上眼睑/真睫毛与眼内光影的果冻与晶体液体物理（支持 opacity 明灭）。'),
    step('step08_facial-vtube', '五官面捕映射', 'pending', [], '继承眼部物理与上游头身映射，为可控五官参数校准 VTube Studio 面捕映射（vtube.json）。'),
    step('step09_expressions', '基础表情预设', 'pending', [], '继承五官几何、物理与面捕映射，基于现有五官参数制作基础情绪 .exp3.json 表情包（支持后续增量扩展）。')],
  [{ ...step('step01', '生成与验收贴图', 'pending') }],
  [step('step01_plan', '部件盘点与分工规划', 'pending', [], '只读盘点角色全身与现有物理链，按有源物理 / 纯动画 / 协同 / 跳过输出 plan.json。'),
    step('step02_active-idle', '有源物理与默认动画制作', 'pending', [], '同会话两轮制作：先逐部件完成呼吸与有源物理，再叠着物理逐条制作默认循环动画。')],
];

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
const viewName = name => ({ left: '左右转头', up: '抬头', down: '低头', 'left-up': '左上', 'left-down': '左下' })[name] || name;
const rasterDelivery = (kra, png) => [
  ...(png ? [image(png, '合成 PNG')] : []), file(kra, '分层 KRA'),
];
const mergePreviews = {
  'part-layering': image(partFiles('part-layering').preview, '分块合成 SVG'),
  'clothing-part-layering': image(partFiles('clothing-part-layering').preview, '衣服分块 SVG'),
};

// The published preview lives at the task root, outside its draft's workspace.
export function publishedSvg(path, files) {
  if (!path.endsWith('.draft.svg')) return;
  for (const [section, preview] of Object.entries(mergePreviews)) {
    if (path === section + '/preview.draft.svg' ||
        (path.startsWith(`workspace/${section}/${partStepIds.merge}/`) && path.endsWith('/preview.draft.svg'))) {
      return files.has(preview.path) ? preview : undefined;
    }
  }
  const published = path.replace(/\.draft\.svg$/, '.svg');
  if (files.has(published)) return image(published, published.split('/').at(-1));
}

export const stepArtifacts = [
  {
    preparation: [],
    standard: [image('standard.png', '标准参考图')],
    simplified: [image('simplified-subject.png', '简化角色')],
    base: [image('base-subject.png', '素体参考')],
    initial: [file(partFiles('part-layering').groups, '分组树')],
    merge: [image('part-layering/preview.draft.svg', '分块合成 · 中间产物'), mergePreviews['part-layering']],
    occlusion: [image(partFiles('part-layering').depth, '遮挡深度预览'), file(partFiles('part-layering').occlusion, '遮挡深度表')],
  },
  {
    step01: rasterDelivery('base-character.kra'),
    step02: rasterDelivery('base-character.kra', 'base-character.png'),
    step03: rasterDelivery('base-character.kra', 'base-character.png'),
  },
  {
    clothing: [image('clothing.png', '纯衣服参考')],
    initial: [file(partFiles('clothing-part-layering').groups, '分组树')],
    merge: [image('clothing-part-layering/preview.draft.svg', '衣服分块 · 中间产物'), mergePreviews['clothing-part-layering']],
    occlusion: [image(partFiles('clothing-part-layering').depth, '遮挡深度预览'), file(partFiles('clothing-part-layering').occlusion, '遮挡深度表')],
  },
  {
    step01: rasterDelivery('clothing.kra'),
    step02: rasterDelivery('clothing.kra'),
  },
  {
    step01: [...rasterDelivery('character.kra', 'character.png'), image('final-overall-comparison.jpg', '最终参考对照')],
  },
];

stepArtifacts.push({
  step01: [image('character.png', '投影阴影'), image('face-review.png', '头脸投影 · 原尺寸对照'), file('character.kra', '阴影 KRA'), file('shadows.json', '跟随与裁切关系')],
});
const modelArtifacts = (source, extra = []) => [
  ...extra, ...source ? [file('forms/' + source + '.json', '关键形')] : [],
  file('parameters.json', '参数与绑定'), file('deformers.json', '累计模型'),
];
const drawing = file('character.kra', '分层画稿');
const artwork = [drawing, file('shadows.json', '投影关系')];
const directions = ['left', 'up', 'down'];
stepArtifacts.push({
  step01_video: directions.map(name => video('videos/' + name + '.mp4', viewName(name) + '视频')),
  step02_angles: modelArtifacts('head-xy'),
  step03_hair: modelArtifacts('hair-xy', [drawing]),
  'step04_head-accessories': modelArtifacts('accessories-xy', [drawing]),
  'step05_head-roll': modelArtifacts('head-z'),
  'step06_head-physics': modelArtifacts('head-physics', [file('physics.json', '头部物理')]),
  'step07_jaw-line': modelArtifacts('jaw-xy', [...artwork, file('physics.json', '累计物理')]),
});
stepArtifacts.push(Object.fromEntries(nativeBodySteps.map(({ id, source }) => [id, modelArtifacts(source, [
  ...source === 'bodyShading' ? artwork : [], file('physics.json', '累计物理'),
  ...id === 'step08_body-vtube' ? [file('vtube.json', '头身面捕映射')] : [],
])])));
export function groupArtifacts(section, group, files = new Set()) {
  const svg = (path, label, draft) => [
    image(path.replace(/\.svg$/, '.draft.svg'), `${label} · 中间产物`),
    ...(workspace ? [image(draft, `${label} · 中间产物`)] : []),
    image(path, label),
  ];
  const workspace = group.webWorkspace;
  const extracted = `${workspace}/extracted.png`;
  const incoming = `${workspace}/extracted.incoming.png`;
  return {
    outline: [
      ...svg(`${partFiles(section).parts}/${group.id}.svg`, '三态 SVG', `${workspace}/outline.draft.svg`),
      image(`${partFiles(section).parts}/${group.id}.png`, '已发布部件 PNG'),
      ...(workspace ? [image(!files.has(extracted) && files.has(incoming) ? incoming : extracted, '提取草稿 PNG')] : []),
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

const facialArtwork = [...artwork, file('facial_parts_manifest.json', '五官审计清单')];
stepArtifacts.push({
  step01_artwork: facialArtwork, 'step02_clean-overlays': facialArtwork, 'step05_eye-detail': facialArtwork,
  step03_mouth: modelArtifacts('facial-mouth'), step04_brows: modelArtifacts(), step06_eyes: modelArtifacts(),
  'step07_eye-physics': [file('physics.json', '眼部物理配置')],
  'step08_facial-vtube': [file('vtube.json', '五官面捕映射')],
  step09_expressions: [file('expressions.json', '基础表情清单')],
});
stepArtifacts.push({ step01: [image('lighting/normal.png', '法线'), image('lighting/depth.png', '深度')] });
stepArtifacts.push({
  step01_plan: [file('motion-plan.json', '部件与动画规划')],
  'step02_active-idle': [file('physics.json', '有源物理配置'), file('motions.json', '默认动画清单')],
});

// Keep existing stage numbers stable for shared URLs and custom preview panels.
// Execution order comes only from the scheduler. Standalone sections can still be inspected.
export function workflowView(models, sections) {
  const stages = [
    {name:'人物分块',id:'part-layering'}, {name:'人物绘制',id:'raster-layering'},
    {name:'衣服分块',id:'clothing-part-layering'}, {name:'衣服绘制',id:'clothing-raster-layering'},
    {name:'穿戴组装',id:'character-assembly'}, {name:'阴影蒙版',id:'shadow'},
  ];
  const slots = new Map([['nine-axis', 6], ['body-nine-axis', 7], ['facial-rig', 8], ['default-motion', 10]]);
  stages[9] = {name:'模拟光照', id:'normal-depth'};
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

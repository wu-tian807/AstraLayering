// Display-only definitions, matched to the existing preparation, part and raster runners.
// Execution states are supplied by the read-only task snapshot; these are labels only.
import { groupStepId, layerStepId } from './step-paths.js';
import { aggregateStatus } from './execution-state.js';
export const groupPhases = [
  ['outline', '轮廓绘制'], ['review', '轮廓复核'], ['reduction', '同层去重'],
  ['completion', '遮挡补全'], ['completionCheck', '补全检查'], ['children', '直属结构拆分'],
];
export const svgLayerPhases = [['outline', '提取与修刻 SVG'], ['children', '直属结构拆分']];
const partGroupPhases = group => group.webSvgLayer ? svgLayerPhases : groupPhases;
// throttled: waiting to retry after a 429 or other temporary error; the agent keeps its slot and resumes on its own.
// A summary stays running or throttled while any part still is, and only then shows a failure.
export const statusNames = {pending:'待执行', running:'进行中', throttled:'限流等待', available:'已有产物', done:'已完成', failed:'执行失败', interrupted:'已中断', unconfirmed:'待续跑'};
export const displayStatus = (status, hasArtifacts = false) => status === 'skipped' ? 'done'
  : Object.hasOwn(statusNames, status) ? status : hasArtifacts ? 'available' : 'pending';
export const statusLabel = status => statusNames[displayStatus(status)];

export function groupSummary(group) {
  const values = partGroupPhases(group).map(([id]) => group.webPhases?.[id]);
  // A collapsed parent represents its whole branch, including active or
  // stopped descendants, without changing the parent's own completed phases.
  for (const child of group.groups ?? []) {
    const status = groupSummary(child).status;
    if (['throttled', 'running', 'failed', 'interrupted', 'unconfirmed'].includes(status)) values.push(status);
  }
  const status = aggregateStatus(values);
  return { status, text: statusNames[status] };
}

function latestSvgArtifacts(items, files, versions) {
  return items.filter(item => item.kind === 'image' && /\.svg$/i.test(item.path) && files.has(item.path))
    .sort((a, b) => Number(versions[b.path]?.split(':')[0] ?? 0) - Number(versions[a.path]?.split(':')[0] ?? 0)).slice(0, 1);
}
export function groupPreviewArtifacts(group, phaseFiles, files, versions = {}) {
  // A running phase can lag behind the saved artwork. Show the latest actual
  // drawing across all three stages, including drafts, regardless of status.
  return latestSvgArtifacts([...phaseFiles.completion, ...phaseFiles.reduction, ...phaseFiles.outline], files, versions);
}

// A stage panel shows its own latest drawing (draft or published); an earlier
// stage stands in only until the stage has drawn anything, however recently the
// earlier one was rewritten.
export function groupStagePreviewArtifacts(phase, phaseFiles, files, versions = {}) {
  const phases = phase === 'outline' ? ['outline'] : ['completion', 'reduction', 'outline'];
  for (const id of phases) {
    const latest = latestSvgArtifacts(phaseFiles[id], files, versions);
    if (latest.length) return latest;
  }
  return [];
}

const groupStepPath = (section, id, step) => `${section}/${groupStepId(id, step)}`;
const layerPath = (section, depth) => `${section}/${layerStepId(depth)}`;

export function groupReviewSteps(group, section, groupId) {
  const rounds = group.webReviewRounds ?? [];
  const path = `${groupStepPath(section, groupId, 'outline')}/review.json`;
  return rounds.flatMap(({ round, review, repair }) => {
    const suffix = rounds.length > 1 ? ` ${round}` : '';
    return [
      { mode: 'review', record: review, title: '轮廓复核', label: '复核反馈' },
      { mode: 'repair', record: repair, title: '返修', label: '返修记录' },
    ].map(({ mode, record, title, label }) => ({
      id: `${mode}-${round}`, title: title + suffix, status: record.status, detail: record.detail,
      artifacts: record.reportIndex === undefined ? [] : [{ path, label: label + suffix, kind: 'file',
        reviewIndex: record.reportIndex, reviewMode: mode }],
    }));
  });
}

// One list of real stage nodes for both the collapsed and expanded group views.
export function groupStageNodes(group, section, groupId) {
  return partGroupPhases(group).flatMap(([id, title]) => id === 'review' ? groupReviewSteps(group, section, groupId)
    : [{ id, title, status: group.webPhases?.[id] || 'pending', detail: group.webDetails?.[id] || '', artifacts: [] }]);
}

export function reviewReportText(text, item) {
  try {
    const review = JSON.parse(text).reviews?.[item.reviewIndex];
    if (!review) return '本轮记录尚未保存';
    if (item.reviewMode === 'repair') return `${review.repairedCandidateHash ? '已按本轮意见返修并自检' : '尚无本轮返修完成记录'}\n\n${review.feedback}`;
    const verdict = { pass: '通过', revise: '需要返修', blocked: '复核受阻' }[review.verdict] || review.verdict;
    return `结论：${verdict}\n\n${review.feedback}`;
  } catch { return text; }
}

export function latestKraPreview(previews = {}) {
  return Object.entries(previews).map(([stepId, preview]) => ({ ...preview, stepId }))
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt) || b.stepId.localeCompare(a.stepId))[0];
}

const step = (id, title, status, children = [], note = '') => ({ id, title, status, children, note });
const partSteps = clothing => [
  step('preparation', '准备参考', 'pending', clothing
    ? [step('clothing', '提取纯衣服参考', 'pending')]
    : [step('subject', '判断输入主体', 'pending'), step('standard', '标准参考', 'pending'),
      step('simplified', '判断并简化角色', 'pending'), step('base', '生成素体参考', 'pending')]),
  step('initial', '首次分组', 'pending'),
  step('layers', '逐层拆分', 'pending', groupPhases.map(([id, title]) => step(id, title, 'pending')),
    '每层先完成轮廓和复核，再同层去重；补全、检查和直属结构拆分完成后进入下一层。终止 part 不再拆子组。'),
  step('merge', '合成分块预览', 'pending'),
  step('occlusion', '遮挡深度规划', 'pending'),
];

const rasterSteps = clothing => [
  step('step01', clothing ? '衣服分件、补全与拼装' : '分层、补全与 Krita 交付', 'pending', [
    step('draw', '分件绘制与对齐', 'pending'),
    step('review-01', '第 1 轮轮廓复核', 'pending'),
    step('repair-01', '第 1 轮修复', 'pending'),
    step('review-02', '第 2 轮轮廓复核', 'pending'),
    step('repair-02', '第 2 轮修复', 'pending'),
  ], '检查轮廓、明显画风差异与补绘衔接；最多两轮反馈，修复结束后 step01 完成。'),
  step('step02', clothing ? '衣服边缘与衔接精修' : '边缘柔化与去锯齿', 'pending', [],
    '沿用已确认结构，精修柔边、线条与细微接缝；完成自检后交付。'),
  ...(clothing ? [] : [step('step03', '优化素体内衬与防穿帮', 'pending')]),
];

export const sectionSteps = [
  partSteps(false), rasterSteps(false), partSteps(true), rasterSteps(true),
  [step('step01', '人物与衣服 KRA 组装', 'pending', [],
    '同一 agent 调整穿戴关系、必要遮罩与局部笔触，重开验收并导出 KRA、合成 PNG 和报告。')],
  [{ ...step('step01', 'Live2D 蒙版', 'pending'), processDirectory: 'shadow/step01_mask' }],
  [step('step01_preparation', '头部素材准备', 'pending', [], '确认头部图层与来源工程，供后续制作读取。'),
    step('step02_video', '单轴视频生成', 'pending'),
    step('step03_frames', '单轴参考帧', 'pending'),
    { ...step('step04_angles', '单轴模型与斜角视频', 'pending', [
      { ...step('step04_angles/model', '单轴模型制作与合并', 'pending', ['left', 'up', 'down'].map(group =>
        step(`step04_angles/model/${group}`, { left: '左右转头', up: '抬头', down: '低头' }[group], 'pending'))), childrenMode: 'parallel' },
      step('step04_angles/video', '斜角视频生成', 'pending'),
    ], '模型制作与视频生成并发；各自保存进展和产物。'), childrenMode: 'parallel' },
    step('step05_frames', '斜角参考帧', 'pending', [], '使用上一步的视频。'),
    step('step06_angle-xy', '斜角模型', 'pending'),
    step('step07_jaw-line', '下颌与颈部衔接', 'pending'),
    { ...step('step08_hair', '头发制作', 'pending', [], '制作左右转头，每轮保存后可查看累计效果。'),
      rounds: ['front', 'side', 'back', 'remaining'].map(id => ({ id, title: { front: '前发', side: '侧发', back: '后发', remaining: '其余头发' }[id], status: 'pending' })) },
    step('step09_head-accessories', '头部饰品', 'pending', [], '衔接头发与饰品的左右转头，检查佩戴位置、遮挡和投影。'),
    { ...step('step10_head-pitch', '头部上下', 'pending', ['up', 'down'].map(direction =>
      step(`step10_head-pitch/${direction}`, direction === 'up' ? '完整头部抬头' : '完整头部低头', 'pending')),
      '抬头与低头独立并发，完成后合并；保留已有左右成果。'), childrenMode: 'parallel' },
    step('step11_head-angle-xy', '完整头部斜角', 'pending', [], '一个会话统一调整四角，保留已完成的左右与上下。'),
    step('step12_head-roll', '头部 Z 轴', 'pending', [], '根据已完成的头部模型生成有限幅度的歪头。'),
    step('step13_head-physics', '头部物理', 'pending', [], '制作头发和悬垂挂饰的惯性随动。'),
    step('step14_head-coupling', '头部联动', 'pending', [], '按角色气质设定头部 X/Y → Z 次级联动参数与平滑曲线。')],
  [step('step01_preparation', '身体素材准备', 'pending', [], '只读整理身体、脖子、衣物图层 UUID、投影关系与 head_mount 锚点。'),
    { ...step('step02_body-y', '身体 Y 轴', 'pending', [], '标定骨架并求解身体 Y，核对整头衔接和足底约束。'),
      rounds: [{ id: 'body_y', title: '身体 Y 轴', status: 'pending' }] },
    step('step03_body-plan', '身体方案', 'pending', [], '确定躯干形变方式和 X、Z 轴的头身正反绑。'),
    step('step04_body-x', '身体 X 轴', 'pending', [], '根据身体方案制作躯干转体并核对头身衔接。'),
    step('step05_body-z', '身体 Z 轴', 'pending', [], '在 X、Y 模型上制作身体侧倾，核对头身衔接和足底约束。'),
    step('step06_body-lean', '身体前倾', 'pending', [], '在 X、Y、Z 模型上制作独立前后迫近（前倾为主、轻度后仰惯性回弹）。')],
  [{ ...step('step01', '生成与验收贴图', 'pending'), processDirectory: 'normal-depth/step01_normal-depth' }],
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
const rasterDelivery = (section, stepId, png, kra) => [
  image(`${section}/${stepId}/${png}`, '合成 PNG'),
  file(`${section}/${stepId}/${kra}`, '分层 KRA'),
  file(`${section}/${stepId}/report.md`, '绘制报告'),
];
export const stepArtifacts = [
  {
    preparation: [],
    standard: [image('part-layering/references/standard.png', '标准参考图')],
    simplified: [image('part-layering/references/simplified-subject.png', '简化角色')],
    base: [image('part-layering/references/base-subject.png', '素体参考')],
    initial: [file('part-layering/groups.json', '分组树')],
    merge: [image('part-layering/preview.draft.svg', '分块合成 · 中间产物'), image('part-layering/preview.svg', '分块合成 SVG')],
    occlusion: [image('part-layering/step14_occlusion/preview.svg', '遮挡深度预览'), file('part-layering/occlusion.json', '遮挡深度表')],
  },
  {
    step01: rasterDelivery('raster-layering', 'step01', 'composite.png', 'character-depth.kra'),
    step02: rasterDelivery('raster-layering', 'step02', 'character-soft-edges.png', 'character-soft-edges.kra'),
    step03: rasterDelivery('raster-layering', 'step03', 'character-dressup-base.png', 'character-dressup-base.kra'),
  },
  {
    clothing: [image('clothing-part-layering/references/clothing.png', '纯衣服参考')],
    initial: [file('clothing-part-layering/groups.json', '分组树')],
    merge: [image('clothing-part-layering/preview.draft.svg', '衣服分块 · 中间产物'), image('clothing-part-layering/preview.svg', '衣服分块 SVG')],
    occlusion: [image('clothing-part-layering/step14_occlusion/preview.svg', '遮挡深度预览'), file('clothing-part-layering/occlusion.json', '遮挡深度表')],
  },
  {
    step01: rasterDelivery('clothing-raster-layering', 'step01', 'composite.png', 'clothing-depth.kra'),
    step02: rasterDelivery('clothing-raster-layering', 'step02', 'composite.png', 'clothing-soft-edges.kra'),
  },
  {
    step01: [...rasterDelivery('character-assembly', 'step01', 'character-assembled.png', 'character-assembled.kra'),
      image('character-assembly/step01/final-overall-comparison.jpg', '最终参考对照')],
  },
];

stepArtifacts.push({
  step01: [image('shadow/step01_mask/character-shadowed.png', '投影阴影'), image('shadow/step01_mask/face-review.png', '头脸投影 · 原尺寸对照'), image('shadow/step01_mask/inspection/overview.png', '去影对照'), file('shadow/step01_mask/character-shadowed.kra', '阴影 KRA'), file('shadow/step01_mask/shadows.json', '跟随与裁切关系'), file('shadow/step01_mask/inspection.json', '裁切检查'), file('shadow/step01_mask/report.md', '绘制报告')],
});
const nineFrameArtifacts = (stepId, names) => [...names.flatMap(name => [image(`nine-axis/${stepId}/${name}.png`, `${viewName(name)}参考帧`)]), file(`nine-axis/${stepId}/selected-frames.json`, '选帧记录')];
stepArtifacts.push({
  step01_preparation: [image('nine-axis/step01_preparation/original-full-face.png', '正面参考'), file('nine-axis/step01_preparation/source.json', '工程来源'), file('nine-axis/step01_preparation/head_parts_manifest.json', '图层清单')],
  step02_video: ['left', 'up', 'down'].map(name => video(`nine-axis/step02_video/${name}.mp4`, `${viewName(name)}视频`)),
  step03_frames: nineFrameArtifacts('step03_frames', ['left', 'up', 'down']),
  step04_angles: [],
  'step04_angles/model': [file('nine-axis/step04_angles/model/deformers.json', '合并单轴模型')],
  ...Object.fromEntries(['left', 'up', 'down'].map(name => [`step04_angles/model/${name}`, [file(`nine-axis/step04_angles/model/${name}/deformers.json`, `${viewName(name)}模型`)]])),
  'step04_angles/video': ['left-up', 'left-down'].map(name => video(`nine-axis/step04_angles/video/${name}.mp4`, `${viewName(name)}视频`)),
  step05_frames: nineFrameArtifacts('step05_frames', ['left-up', 'left-down']),
  'step06_angle-xy': [file('nine-axis/step06_angle-xy/deformers.json', '斜角模型')],
  'step07_jaw-line': [file('nine-axis/step07_jaw-line/deformers.json', '脸部九轴模型'), image('nine-axis/step07_jaw-line/character-nine-axis.png', '合成图'), file('nine-axis/step07_jaw-line/character-nine-axis.kra', '分层 KRA'), file('nine-axis/step07_jaw-line/notes.md', '制作说明')],
  'step08_hair': [file('nine-axis/step08_hair/deformers.json','头发累计模型'),file('nine-axis/step08_hair/character-nine-axis.kra','分层 KRA'),file('nine-axis/step08_hair/notes.md','制作说明')],
  'step09_head-accessories': [file('nine-axis/step09_head-accessories/deformers.json','头部累计模型'),file('nine-axis/step09_head-accessories/character-nine-axis.kra','分层 KRA'),file('nine-axis/step09_head-accessories/notes.md','制作说明')],
  'step10_head-pitch': [file('nine-axis/step10_head-pitch/deformers.json','完整头部上下模型'),file('nine-axis/step10_head-pitch/notes.md','制作说明')],
  'step12_head-roll': [file('nine-axis/step12_head-roll/deformers.json','头部 Z 轴模型')],
  'step13_head-physics': [file('nine-axis/step13_head-physics/physics.json','头部物理配置'), file('nine-axis/step13_head-physics/notes.md','制作说明')],
  'step14_head-coupling': [file('nine-axis/step14_head-coupling/coupling.json','头部联动配置')],
  'step11_head-angle-xy': [file('nine-axis/step11_head-angle-xy/deformers.json','完整头部斜角模型'),file('nine-axis/step11_head-angle-xy/head-xy.json','斜角作者模型'),file('nine-axis/step11_head-angle-xy/notes.md','制作说明')],
  ...Object.fromEntries(['up','down'].map(direction=>[`step10_head-pitch/${direction}`,[file(`nine-axis/step10_head-pitch/${direction}/deformers.json`,'本方向累计模型'),file(`nine-axis/step10_head-pitch/${direction}/notes.md`,'制作说明')]])),
});
stepArtifacts.push({
  step01_preparation: [
    file('body-nine-axis/step01_preparation/source.json', '工程来源'),
    file('body-nine-axis/step01_preparation/body_parts_manifest.json', '身体图层清单'),
    file('body-nine-axis/step01_preparation/deformers.json', '初始身体模型'),
  ],
  'step02_body-y': [
    file('body-nine-axis/step02_body-y/rig.json', '身体骨架'),
    file('body-nine-axis/step02_body-y/y.json', 'Y 轴求解记录'),
    file('body-nine-axis/step02_body-y/body-progress.json', '轮次进度'),
    file('body-nine-axis/step02_body-y/deformers.json', '身体 Y 模型'),
    file('body-nine-axis/step02_body-y/notes.md', '制作说明'),
    file('body-nine-axis/step02_body-y/report.md', '阶段报告'),
  ],
  'step03_body-plan': [file('body-nine-axis/step03_body-plan/plan.json', '身体方案')],
  'step04_body-x': [
    file('body-nine-axis/step04_body-x/deformers.json', '身体 X 模型'),
    file('body-nine-axis/step04_body-x/x.json', 'X 轴求解记录'),
    file('body-nine-axis/step04_body-x/notes.md', '制作说明'),
  ],
  'step05_body-z': [
    file('body-nine-axis/step05_body-z/deformers.json', '身体 X、Y、Z 累计模型'),
    file('body-nine-axis/step05_body-z/z.json', 'Z 轴求解记录'),
    file('body-nine-axis/step05_body-z/notes.md', '制作说明'),
  ],
  'step06_body-lean': [
    file('body-nine-axis/step06_body-lean/deformers.json', '身体前倾累计模型'),
    file('body-nine-axis/step06_body-lean/lean.json', '前倾求解记录'),
    file('body-nine-axis/step06_body-lean/notes.md', '制作说明'),
  ],
});
export function shadowInspectionArtifacts(files) {
  return files.filter(path => /^shadow\/step01_mask\/inspection\/relation-\d{3,}-review\.png$/.test(path)).sort()
    .map((path,i) => image(path, `投影 ${i+1} · 余量检查`));
}

for (const index of [1, 3]) {
  const section = index === 1 ? "raster-layering" : "clothing-raster-layering";
  for (const phase of ["review-01", "repair-01", "review-02", "repair-02"])
    stepArtifacts[index][phase] = [file(`${section}/step01/${phase}.md`, phase + " 报告")];
}

export function groupArtifacts(section, group, depth) {
 const svg = (path, label, draft) => [
  image(path.replace(/\.svg$/, '.draft.svg'), `${label} · 中间产物`),
  image(draft, `${label} · 中间产物`),
  image(path, `${label}图`),
 ];
 const step = name => groupStepPath(section, group.id, name);
 if (group.webSvgLayer) return {
  outline: [
   ...svg(`${section}/parts/${group.id}.svg`, '三态 SVG', `${step('outline')}/workspace/outline.draft.svg`),
   image(`${step('outline')}/workspace/extracted.png`, '生图提取稿'),
  ],
  review: [], reduction: [], completion: [], completionCheck: [],
  children: [file(`${step('children')}/children.json`, '子组分析记录')],
 };
 return {
  outline: svg(`${step('outline')}/outline.svg`, '轮廓', `${step('outline')}/workspace/outline.draft.svg`),
  review: [file(`${step('outline')}/review.json`, '复核 / 返修记录')],
  reduction: svg(`${layerPath(section, depth)}/${group.id}.svg`, '去重', `${layerPath(section, depth)}/workspace/${group.id}.draft.svg`),
  completion: svg(`${section}/parts/${group.id}.svg`, '补全', `${step('completion')}/workspace/completion.draft.svg`),
  completionCheck: [file(`${step('completion')}/check.json`, '补全检查记录')],
  children: [file(`${step('children')}/children.json`, '子组分析记录')],
 };
}

// A step publishes its workspace draft by moving it to its formal output.
// Find the same group's available drawing when an open draft disappears.
export function replacementGroupDraft(path, section, groups, files, versions = {}) {
 for (const [depth, nodes] of groupLayers(groups).entries()) for (const group of nodes) {
  const artifacts = groupArtifacts(section, group, depth);
  for (const phase of ['outline', 'reduction', 'completion']) {
   if (!artifacts[phase].some(item => item.path === path)) continue;
   const choices = phase === 'completion' ? ['completion', 'reduction', 'outline']
    : phase === 'reduction' ? ['reduction', 'outline'] : ['outline'];
   for (const choice of choices) {
    const [item] = latestSvgArtifacts(artifacts[choice], files, versions);
    if (item) return item;
   }
   return null;
  }
 }
 return undefined;
}

stepArtifacts.push({
  step01: [image('normal-depth/step01_normal-depth/normal.png', '法线'), image('normal-depth/step01_normal-depth/depth.png', '深度'), file('normal-depth/step01_normal-depth/report.md', '贴图报告')],
});

export function workflowSectionVisible(id, run, observed) {
  if (id.startsWith('clothing-')) return run?.clothingMode !== 'off' && observed;
  if (id === 'normal-depth') return observed || !!run && (run.from === id || run.to === id
    || (run.normalDepth ?? (run.shadowMode === 'normal-depth')) && ['shadow', 'nine-axis'].includes(run.to) && run.from !== 'nine-axis');
  if (id === 'nine-axis') return observed || run?.to === id;
  if (id === 'body-nine-axis') return observed;
  return true;
}

export function workflowSectionHasProducts(id, files, versions = {}) {
  const has = path => files.has(path) && !versions[path]?.endsWith(':0');
  if (id === 'normal-depth') {
    return ['normal-depth/step01_normal-depth', 'shadow/step01_normal-depth', 'lighting']
      .some(directory => ['normal.png', 'depth.png'].some(name => has(directory + '/' + name)));
  }
  const index = id === 'nine-axis' ? 6 : id === 'body-nine-axis' ? 7 : undefined;
  if (index === undefined) return false;
  return Object.values(stepArtifacts[index]).flat().some(({ path }) =>
    !/\/(?:source|head_parts_manifest|body_parts_manifest|body-progress|selected-frames)\.json$|\.md$/.test(path) && has(path));
}

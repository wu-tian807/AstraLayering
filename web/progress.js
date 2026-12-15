// Display-only definitions, matched to the existing preparation, part and raster runners.
// Execution states are supplied by the read-only task snapshot; these are labels only.
import { groupStepId } from './step-paths.js';
import { aggregateStatus } from './execution-state.js';
export const groupPhases = [['outline', '提取与修刻 SVG'], ['children', '直属结构拆分']];
// throttled: waiting to retry after a 429 or other temporary error; the agent keeps its slot and resumes on its own.
// A summary stays running or throttled while any part still is, and only then shows a failure.
export const statusNames = {pending:'待执行', running:'进行中', throttled:'限流等待', available:'已有产物', done:'已完成', failed:'执行失败', interrupted:'已中断', unconfirmed:'待续跑'};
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
    '每层先提取与修刻三态 SVG，再拆分直属结构并进入下一层。终止 part 不再拆子组。'),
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

const bodyStage = (id, title, source, note) => ({ ...step(id, title, 'pending', [], note), source });
export const nativeBodySteps = [
  bodyStage('step01_body-y', '身体 Y', 'bodyY', '下蹲、起身、屈膝内收和全身随动。'),
  bodyStage('step02_body-x', '身体 X', 'bodyX', '从支撑腿和髋部到胸肩的转身透视与斜角修形。'),
  bodyStage('step03_body-z', '身体 Z', 'bodyZ', '侧倾、承重与肩颈衔接。'),
  bodyStage('step04_body-distance', '前后倾', 'bodyDistance', '上身探近与后仰透视。'),
  bodyStage('step05_body-translation', '身体平移', 'bodyTranslation', '左右换重心和轻度上下起落。'),
  bodyStage('step06_body-shading', '身体明暗', 'bodyShading', '下蹲腿部遮蔽和必要的画稿修补。'),
  bodyStage('step07_body-physics', '身体物理', 'physics', '分六轮制作头身与末梢惯性。'),
  bodyStage('step08_body-vtube', '身体面捕映射', null, '头身方向、位置与平滑度。'),
];
export const sectionSteps = [
  partSteps(false), rasterSteps(false), partSteps(true), rasterSteps(true),
  [step('step01', '人物与衣服 KRA 组装', 'pending', [],
    '同一 agent 调整穿戴关系、必要遮罩与局部笔触，重开验收并导出 KRA、合成 PNG 和报告。')],
  [{ ...step('step01', 'Live2D 蒙版', 'pending'), processDirectory: 'shadow/step01_mask' }],
  [step('step01_video', '单轴视频生成', 'pending'),
    step('step02_frames', '单轴参考帧', 'pending'),
    { ...step('step03_angles', '头部二维模型', 'pending', [], '同一会话制作单轴和斜角，并检查整个二维参数表。'),
      processDirectory: 'nine-axis/step03_angles/model',
      rounds: Object.entries({ left: '左右转头', up: '抬头', down: '低头', xy: '二维关键形' })
        .map(([id, title]) => ({ id, title, status: 'pending' })) },
    step('step04_mouse-mapping', '头部参数', 'pending', [], '校验并交接头部 X/Y 快照。'),
    { ...step('step05_hair', '头发制作', 'pending', [], '同一会话完成四轮左右转头、整头发抬头、低头与二维斜角。'),
      rounds: Object.entries({ front: '前发', side: '侧发', back: '后发', remaining: '其余头发',
        up: '头发抬头', down: '头发低头', xy: '头发二维斜角' }).map(([id, title]) => ({ id, title, status: 'pending' })) },
    step('step06_head-accessories', '头部饰品', 'pending', [], '跟随脸和发束，检查各角度的佩戴位置、遮挡和投影。'),
    step('step07_head-roll', '头部 Z 轴', 'pending', [], '根据已完成的头部模型生成有限幅度的歪头。'),
    step('step08_jaw-line', '头颈衔接与转面明暗', 'pending', [], '检查头部 XYZ 联动，修正颈部露空和下颌外凸，调整下颌线、侧脸与下巴阴影。'),
    step('step09_head-physics', '头部物理', 'pending', [], '制作头发和悬垂挂饰的惯性随动。'),
    step('step10_head-vtube', '头部面捕映射', 'pending', [], '按头部参数范围生成三轴跟踪映射。')],
  [step('step01_preparation', '身体素材准备', 'pending', [], '只读整理身体、脖子、衣物图层 UUID、投影关系与 head_mount 锚点。'),
    { ...step('step02_body-y', '身体 Y 轴', 'pending', [], '标定骨架并求解身体 Y，核对整头衔接和足底约束。'),
      rounds: [{ id: 'body_y', title: '身体 Y 轴', status: 'pending' }] },
    step('step03_body-plan', '身体方案', 'pending', [], '确定躯干形变方式和 X、Z 轴的头身正反绑。'),
    step('step04_body-x', '身体 X 轴', 'pending', [], '根据身体方案制作躯干转体并核对头身衔接。'),
    step('step05_body-z', '身体 Z 轴', 'pending', [], '在 X、Y 模型上制作身体侧倾，核对头身衔接和足底约束。'),
    step('step06_body-lean', '身体前倾', 'pending', [], '在 X、Y、Z 模型上制作独立前后迫近（前倾为主、轻度后仰惯性回弹）。')],
  [step('step01_artwork', '五官画稿补全', 'pending', [], '复制上游 KRA 与 shadows.json，由 Krita agent 审计眼/眉/嘴基础部件、嘴唇构型与睫毛投影并按需补绘。'),
    step('step02_clean-overlays', '隐藏非基础图案', 'pending', [], '由 Krita agent 关掉非基础特殊表情图案（星星眼、流汗、脸红等）的默认可见开关。'),
    step('step03_mouth', '嘴部绑定（4×4）', 'pending', [], '继承干净画稿与累计模型，制作 ParamMouthForm × ParamMouthOpenY 4×4 精细二维嘴形（不做 vtube.json）。'),
    step('step04_brows', '眉毛绑定（6 轴）', 'pending', [], '继承嘴部累计模型，制作左右眉高度、角度与形状六轴（不做 vtube.json）。'),
    step('step91_legacy-preparation', '旧版参数准备', 'pending', [], '旧版占位：补齐旧版眼/笑眼参数与空绑定。'),
    step('step92_legacy-eyes', '旧版眼部绑定', 'pending', [], '旧版占位：制作左右眼开合、视线四向与闭眼中间态。'),
    step('step94_legacy-smile', '旧版笑眼绑定', 'pending', [], '旧版占位：制作左右笑眼与视线组合。'),
    step('step95_legacy-verify', '旧版五官验收', 'pending', [], '旧版占位：验收全部旧版绑定并生成 validation.json。')],
  [{ ...step('step01', '生成与验收贴图', 'pending'), processDirectory: 'normal-depth/step01_normal-depth' }],
  [step('step01_preparation', '表情准备', 'pending', [], '继承 step95_legacy-verify 五官验收快照，写入表情参数、差分绑定与素材候选。'),
    step('step02_artwork', '差分画稿', 'pending', [], '核对五官原舌与外舌副本，补齐其余差分，检查中性帧与图层像素。'),
    step('step03_binding', '差分绑定', 'pending', [], '绑定部件显隐与虹膜替换；吐舌只引用五官 ParamTongue。'),
    step('step04_verify', '表情差分验收', 'pending', [], '综合验收，写出 validation.json、总览图与 VTube 映射。')],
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
  step01: [image('shadow/step01_mask/character-shadowed.png', '投影阴影'), image('shadow/step01_mask/face-review.png', '头脸投影 · 原尺寸对照'), file('shadow/step01_mask/character-shadowed.kra', '阴影 KRA'), file('shadow/step01_mask/shadows.json', '跟随与裁切关系'), file('shadow/step01_mask/report.md', '绘制报告')],
});
const nineFrameArtifacts = (stepId, names) => [...names.flatMap(name => [image(`nine-axis/${stepId}/${name}.png`, `${viewName(name)}参考帧`)]), file(`nine-axis/${stepId}/selected-frames.json`, '选帧记录')];
stepArtifacts.push({
  step01_video: ['left', 'up', 'down'].map(name => video(`nine-axis/step01_video/${name}.mp4`, `${viewName(name)}视频`)),
  step02_frames: nineFrameArtifacts('step02_frames', ['left', 'up', 'down']),
  step03_angles: [
    file('nine-axis/step03_angles/model/deformers.json', '变形器'),
    file('nine-axis/step03_angles/model/parameters.json', '参数与绑定'),
    file('nine-axis/step03_angles/model/forms/head-xy.json', '头部关键形'),
    file('nine-axis/step03_angles/model/notes.md', '制作说明'),
  ],
  'step04_mouse-mapping': [
    file('nine-axis/step04_mouse-mapping/deformers.json', '脸部累计模型'),
    file('nine-axis/step04_mouse-mapping/parameters.json', '参数与绑定'),

  ],
  'step08_jaw-line': [file('nine-axis/step08_jaw-line/shadows.json','投影关系'),file('nine-axis/step08_jaw-line/forms/jaw-xy.json','二维关键形'),file('nine-axis/step08_jaw-line/deformers.json', '脸部九轴模型'), image('nine-axis/step08_jaw-line/character-nine-axis.png', '合成图'), file('nine-axis/step08_jaw-line/character-nine-axis.kra', '分层 KRA'), file('nine-axis/step08_jaw-line/notes.md', '制作说明')],
  'step05_hair': [file('nine-axis/step05_hair/deformers.json','头发累计模型'),file('nine-axis/step05_hair/parameters.json','参数与绑定'),file('nine-axis/step05_hair/forms/hair-xy.json','头发二维关键形'),file('nine-axis/step05_hair/character-nine-axis.kra','分层 KRA'),file('nine-axis/step05_hair/notes.md','制作说明')],
  'step06_head-accessories': [file('nine-axis/step06_head-accessories/shadows.json','投影关系'),file('nine-axis/step06_head-accessories/forms/accessories-xy.json','二维关键形'),file('nine-axis/step06_head-accessories/deformers.json','头部累计模型'),file('nine-axis/step06_head-accessories/character-nine-axis.kra','分层 KRA'),file('nine-axis/step06_head-accessories/notes.md','制作说明')],
  'step09_head-pitch': [file('nine-axis/step09_head-pitch/deformers.json','完整头部上下模型'),file('nine-axis/step09_head-pitch/notes.md','制作说明')],
  'step07_head-roll': [file('nine-axis/step07_head-roll/deformers.json','头部 Z 轴模型'), file('nine-axis/step07_head-roll/forms/head-z.json','歪头关键形')],
  'step10_head-vtube': ['deformers.json','parameters.json','physics.json','vtube.json'].map(name => file('nine-axis/step10_head-vtube/' + name, name)),
  'step09_head-physics': [file('nine-axis/step09_head-physics/deformers.json','头部模型'), file('nine-axis/step09_head-physics/physics.json','头部物理配置'), file('nine-axis/step09_head-physics/forms/physics.json','物理关键形'), file('nine-axis/step09_head-physics/parameters.json','物理参数与绑定'), file('nine-axis/step09_head-physics/notes.md','制作说明')],
  'step10_head-angle-xy': [file('nine-axis/step10_head-angle-xy/deformers.json','完整头部斜角模型'),file('nine-axis/step10_head-angle-xy/head-xy.json','斜角作者模型'),file('nine-axis/step10_head-angle-xy/notes.md','制作说明')],
  ...Object.fromEntries(['up','down'].map(direction=>[`step09_head-pitch/${direction}`,[file(`nine-axis/step09_head-pitch/${direction}/deformers.json`,'本方向累计模型'),file(`nine-axis/step09_head-pitch/${direction}/notes.md`,'制作说明')]])),
});
stepArtifacts.push({
  ...Object.fromEntries(nativeBodySteps.map(({ id, title, source }) => {
    const dir = 'body-nine-axis/' + id;
    return [id, [
      ...(source === 'bodyShading' ? [file(dir + '/character-nine-axis.kra', '身体画稿'), file(dir + '/shadows.json', '投影关系')] : []),
      file(dir + '/physics.json', '累计物理'),
      ...(source ? [file(dir + '/forms/' + source + '.json', title + '关键形')] : []),
      file(dir + '/parameters.json', '参数与绑定'),
      file(dir + '/deformers.json', '累计模型'),
      file(dir + '/vtube.json', '跟踪映射'),
    ]];
  })),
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
for (const index of [1, 3]) {
  const section = index === 1 ? "raster-layering" : "clothing-raster-layering";
  for (const phase of ["review-01", "repair-01", "review-02", "repair-02"])
    stepArtifacts[index][phase] = [file(`${section}/step01/${phase}.md`, phase + " 报告")];
}

export function groupArtifacts(section, group, files = new Set()) {
  const svg = (path, label, draft) => [
    image(path.replace(/\.svg$/, '.draft.svg'), `${label} · 中间产物`),
    image(draft, `${label} · 中间产物`),
    image(path, label),
  ];
  const step = phase => `${section}/${groupStepId(group.id, phase)}`;
  const extracted = `${step('outline')}/workspace/extracted.png`;
  const incoming = `${step('outline')}/workspace/extracted.incoming.png`;
  return {
    outline: [
      ...svg(`${section}/parts/${group.id}.svg`, '三态 SVG', `${step('outline')}/workspace/outline.draft.svg`),
      image(`${section}/parts/${group.id}.png`, '已发布部件 PNG'),
      image(!files.has(extracted) && files.has(incoming) ? incoming : extracted, '提取草稿 PNG'),
    ],
    children: [file(`${step('children')}/children.json`, '子组分析记录')],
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

stepArtifacts.push({
  step01_artwork: [
    file('facial-rig/step01_artwork/character-facial.kra', '五官画稿 KRA'),
    file('facial-rig/step01_artwork/shadows.json', '阴影绑定副本'),
    file('facial-rig/step01_artwork/facial_parts_manifest.json', '五官审计清单'),
    file('facial-rig/step01_artwork/notes.md', '审计与补绘说明'),
  ],
  'step02_clean-overlays': [
    file('facial-rig/step02_clean-overlays/character-facial.kra', '清理后画稿 KRA'),
    file('facial-rig/step02_clean-overlays/shadows.json', '阴影绑定副本'),
    file('facial-rig/step02_clean-overlays/facial_parts_manifest.json', '清理后清单'),
    file('facial-rig/step02_clean-overlays/notes.md', '隐藏核验说明'),
  ],
  step03_mouth: [file('facial-rig/step03_mouth/validation.json', '嘴部 4×4 验收'), file('facial-rig/step03_mouth/notes.md', '制作说明')],
  step04_brows: [file('facial-rig/step04_brows/validation.json', '眉部六轴验收'), file('facial-rig/step04_brows/notes.md', '制作说明')],
  'step91_legacy-preparation': [
    file('facial-rig/step91_legacy-preparation/parameters.json', '五官参数与绑定'),
    file('facial-rig/step91_legacy-preparation/deformers.json', '上游累计模型'),
    file('facial-rig/step91_legacy-preparation/facial_parts_manifest.json', '五官图层候选'),
    file('facial-rig/step91_legacy-preparation/source.json', '上游步骤'),
  ],
  'step92_legacy-eyes': [file('facial-rig/step92_legacy-eyes/validation.json', '眼部验收'), file('facial-rig/step92_legacy-eyes/notes.md', '制作说明')],
  'step94_legacy-smile': [file('facial-rig/step94_legacy-smile/validation.json', '笑眼验收'), file('facial-rig/step94_legacy-smile/notes.md', '制作说明')],
  'step95_legacy-verify': [file('facial-rig/step95_legacy-verify/validation.json', '五官总验收'), file('facial-rig/step95_legacy-verify/parameters.json', '最终参数与绑定')],
});
stepArtifacts.push({
  step01: [image('normal-depth/step01_normal-depth/normal.png', '法线'), image('normal-depth/step01_normal-depth/depth.png', '深度'), file('normal-depth/step01_normal-depth/report.md', '贴图报告')],
});
stepArtifacts.push({
  step01_preparation: [
    file('expressions/step01_preparation/parameters.json', '表情参数与绑定'),
    file('expressions/step01_preparation/expressions_parts_manifest.json', '差分素材候选'),
    file('expressions/step01_preparation/source.json', '上游步骤'),
  ],
  step02_artwork: [
    file('expressions/step02_artwork/character.kra', '差分画稿'),
    file('expressions/step02_artwork/artwork.json', '素材验收'),
    file('expressions/step02_artwork/expressions_parts_manifest.json', '素材候选清单'),
  ],
  step03_binding: [file('expressions/step03_binding/validation.json', '差分验收'), file('expressions/step03_binding/notes.md', '制作说明')],
  step04_verify: [file('expressions/step04_verify/expressions.json', '表情目录'),
    image('expressions/step04_verify/expressions-checks.png', '组合、闭眼、闭口与复位'),
    image('expressions/step04_verify/expressions-tears.png', '原眼与泪光细节'),
    image('expressions/step04_verify/expressions-tongue.png', '原口型与伸舌对照'),
    file('expressions/step04_verify/validation.json', '综合验收'),
    image('expressions/step04_verify/expressions-overview.png', '表情缩略总览'),
    image('expressions/step04_verify/expressions-overview.svg', '表情差分总览'),
    file('expressions/step04_verify/vtube.json', 'VTube 参数映射'),
  ],
});

export function workflowSectionVisible(id, run, observed) {
  if (id.startsWith('clothing-')) return run?.clothingMode !== 'off' && observed;
  if (id === 'normal-depth') return observed || !!run && (run.from === id || run.to === id
    || (run.normalDepth ?? (run.shadowMode === 'normal-depth')) && ['shadow', 'nine-axis'].includes(run.to) && run.from !== 'nine-axis');
  if (id === 'nine-axis') return observed || run?.to === id;
  if (id === 'body-nine-axis') return observed;
  if (id === 'facial-rig') return observed;
  if (id === 'expressions') return observed;
  return true;
}

export function workflowSectionHasProducts(id, files, versions = {}) {
  const has = path => files.has(path) && !versions[path]?.endsWith(':0');
  if (id === 'normal-depth') {
    return ['normal-depth/step01_normal-depth', 'shadow/step01_normal-depth', 'lighting']
      .some(directory => ['normal.png', 'depth.png'].some(name => has(directory + '/' + name)));
  }
  const index = id === 'nine-axis' ? 6 : id === 'body-nine-axis' ? 7 : id === 'facial-rig' ? 8
    : id === 'expressions' ? 10 : undefined;
  if (index === undefined) return false;
  return Object.values(stepArtifacts[index]).flat().some(({ path }) =>
    !/\/(?:source|head_parts_manifest|body_parts_manifest|body-progress|selected-frames)\.json$|\.md$/.test(path) && has(path));
}

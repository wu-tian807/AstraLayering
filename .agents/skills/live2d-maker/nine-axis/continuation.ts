import { constants } from 'node:fs';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { angleKey, angleParameter, angleScale, type AngleScale } from './angles.ts';
import { mirrorDocument, writeBuilt, type Built } from './legacy-head-geometry.ts';
import { nodes, kraReferences, validateHeadNineAxis, checkWarpGeometry, evaluatePoints, type HeadDeformer, type HeadNineAxis, type WarpGrid } from '../shared/nine-axis-model.js';
import { initializeKeyforms } from '../shared/nine-axis-edit.js';
import { writeAtomic } from '../shared/part/groups.ts';
import { editableKra, exists, modelDocument, withDocument } from './source.ts';
import { taskRootOf, toTaskPath } from '../shared/task-paths.ts';
import { kraContents } from '../shadow/delivery.ts';
import { bindKraDocument, checkNativeProtection, type MaterialBuilt, type MaterialLoader } from './kra-materials.ts';
import { sameImagePixels, sha256 } from './internal.ts';
import { ownsNode, withinPart, partVisible, type OwnershipScope } from './ownership.ts';
import { isHeadPitchStage, initializeHeadPitch, checkHeadPitch } from './head-pitch.ts';
import { initializeHeadCorners, checkHeadCorners } from './head-corners.ts';

const geometryOnly=(value: any): any=>JSON.parse(JSON.stringify(value??null,(key,value)=>
  ['texture','uuid','material','partId','opacity','blendMode','drawOrder'].includes(key) ? undefined
    : key === 'parts' && Array.isArray(value) ? value.toSorted((a, b) => a.id.localeCompare(b.id)) : value));
const hasKeys = (node: any, field: string) => Object.keys(node?.[field] ?? {}).some(key => key !== '0');

export type PitchStage = 'up' | 'down';
export type Stage = PitchStage | 'xy' | 'jaw' | 'hair' | 'accessories' | 'head-up' | 'head-down' | 'head-pitch' | 'head-xy';
export type AuthoredHead = HeadNineAxis & { axis: number; authoring: { stage: Stage; upstreamSha256?: string } };
export const authorFile = (stage: Stage) => ({ up: 'face-up.json', down: 'face-down.json', xy: 'face-xy.json', jaw: 'jaw.json', hair: 'hair.json', accessories: 'accessories.json', 'head-up': 'head-up.json', 'head-down': 'head-down.json', 'head-pitch': 'deformers.json', 'head-xy': 'head-xy.json' })[stage];
export const isHairNode = (node: { id: string; level: string; context?: boolean }) => !node.context && node.level === 'hair';
export const isAccessoryNode = (node: { id: string; level: string; context?: boolean }) => !node.context && node.level === 'accessory';
const horizontalStage = (stage:Stage) => stage==='hair'||stage==='accessories';
const horizontalScope = (stage:Stage):OwnershipScope => ({label:stage==='hair'?'头发':'头部饰品',
  allows:partId=>withinPart(partId,stage==='hair'?'hair':'head_accessories'),
  includes:(part,doc)=>partVisible(part,doc,partId=>['face','neck','hair',...(stage==='accessories'?['head_accessories']:[])].some(root=>withinPart(partId,root)))});
const horizontalNode = (stage:Stage,node: Parameters<typeof ownsNode>[1],doc:HeadNineAxis) => ownsNode(doc,node,horizontalScope(stage));
const pitchKeys = (stage: PitchStage, scale: AngleScale) => [stage === 'up' ? scale.y[1] : scale.y[0]];
export { sha256 } from './internal.ts';

export async function readUpstream(directory: string) {
  const text = await readFile(join(directory, 'deformers.json'), 'utf8');
  const doc = validateHeadNineAxis(JSON.parse(text)) as HeadNineAxis & { axis: number };
  return { doc };
}
// The entire author document retains hierarchy and clipping. The edit tool
// creates it from the current upstream; artists need not expand coordinates.
export function startContinuation(upstream: HeadNineAxis & { axis: number }, stage: Stage, scale: AngleScale = angleScale()): AuthoredHead {
  if (isHeadPitchStage(stage)) return initializeHeadPitch(upstream, stage, scale);
  if (stage === 'head-xy') return initializeHeadCorners(upstream, scale);
  const doc = structuredClone(upstream) as AuthoredHead;
  doc.authoring = { stage };
  if (horizontalStage(stage)) {
    // This step exposes horizontal authoring only. Inherited face geometry,
    // including its completed Y/XY forms, stays intact in the document.
    doc.parameters = doc.parameters!.map(p => p.id === 'ParamAngleY'
      ? { ...p, min: 0, max: 0, default: 0, keys: [0], status: '本步仅制作左右' } : p);
    if (!doc.levels.some(level => level.id === 'hair')) doc.levels.push({ id: 'hair', includes: ['face','hair'] });
    if(stage==='accessories'&&!doc.levels.some(level=>level.id==='accessory'))doc.levels.push({id:'accessory',includes:['face','hair','accessory']});
  }
  if (stage === 'up' || stage === 'down') {
    const existingUp = upstream.parameters?.find(p => p.id === 'ParamAngleY')?.keys?.includes(scale.y[1]);
    const range: [number, number] = stage === 'up' ? [0, scale.y[1]] : [scale.y[0], existingUp ? scale.y[1] : 0];
    doc.parameters = doc.parameters!.map(p => p.id === 'ParamAngleY' ? { ...angleParameter('ParamAngleY', '角度 Y', range), keys: [...new Set([range[0], 0, range[1]])] } : p);
  }
  const poses = stage === 'up' || stage === 'down' ? pitchKeys(stage,scale).map(y => [0,y] as const)
    : stage === 'xy' ? scale.x.flatMap(x => scale.y.map(y => [x,y] as const)) : [];
  for (const node of nodes(doc))
    if (node.level === 'face' && (hasKeys(node,'keyforms') || hasKeys(node,'keyformsY'))) initializeKeyforms(node,poses);
  return doc;
}

export function checkContinuation(value: unknown, upstream: HeadNineAxis & { axis: number }, stage: Stage, scale: AngleScale = angleScale()): AuthoredHead {
  if (isHeadPitchStage(stage)) return checkHeadPitch(value, upstream, stage, scale);
  if (stage === 'head-xy') return checkHeadCorners(value, upstream, scale);
  const doc = validateHeadNineAxis(value) as AuthoredHead;
  if (doc.authoring?.stage !== stage) throw Error(`${authorFile(stage)}：阶段记录不匹配，请使用本阶段的作者模型`);
  const sameSource = JSON.stringify(doc.source) === JSON.stringify(upstream.source);
  const inheritedGeometry = (stage === 'jaw' || horizontalStage(stage)) && doc.source?.geometryDocument === (upstream.source?.geometryDocument ?? upstream.source?.document);
  if (doc.axis !== upstream.axis || JSON.stringify(doc.canvas) !== JSON.stringify(upstream.canvas) || (!sameSource && !inheritedGeometry)) throw Error('不能替换上游画布、中轴或角色来源');
  if (JSON.stringify(geometryOnly(doc.axisSources)) !== JSON.stringify(geometryOnly(upstream.axisSources))) throw Error('不能替换已完成单轴的形变来源；本阶段只编辑当前方向');
  const ids = new Map(nodes(doc).map(n => [n.id, n]));
  const original = new Map(nodes(upstream).map(node => [node.id,node]));
  for (const n of upstream.parts) if (!ids.has(n.id)) throw Error(`${authorFile(stage)}：缺少上游节点 ${n.id}`);
  if (stage !== 'jaw' && !horizontalStage(stage)) for (const part of upstream.parts) {
    const current = doc.parts.find(p => p.id === part.id)!;
    if (current.uuid !== part.uuid || current.material !== part.material) throw Error(`${part.id}：本阶段不能替换上游 KRA 图层绑定`);
  }
  // Existing poses stay in canvas space even if an artist adds or reparents a
  // local warp. A later phase must not silently overwrite an earlier axis.
  if (stage !== 'jaw' && !horizontalStage(stage)) for (const n of upstream.parts) {
    const target = ids.get(n.id)!;
    const sampleKeys=(keys:string[])=>{const k=keys.map(Number).sort((a,b)=>a-b);return [...k,...k.slice(1).map((v,i)=>(v+k[i])/2)];};
    const poses = [...sampleKeys(Object.keys(n.keyforms)).map(x => [x, 0]), ...(stage === 'down' || stage === 'xy' ? sampleKeys(['0',...Object.keys(n.keyformsY ?? {})]).map(y => [0, y]) : [])];
    for (const [x,y] of poses) {
      const a = evaluatePoints(upstream, n, x, y, 2), b = evaluatePoints(doc, target, x, y, 2);
      if (a.length !== b.length || a.some((v, i) => Math.abs(v - b[i]) > .02)) throw Error(`${n.id}：本阶段不能改动已制作的轴 ${x},${y}`);
    }
  }
  const fields: [string, string[]][] = [['keyforms', ['0', ...scale.x.map(angleKey)]]];
  fields.push(['keyformsY', (stage === 'up' || stage === 'down' ? pitchKeys(stage, scale) : scale.y).map(angleKey)]);
  if (stage === 'xy' || stage === 'jaw') fields.push(['keyformsXY', scale.x.flatMap(x => scale.y.map(y => `${angleKey(x)},${angleKey(y)}`))]);
  if (horizontalStage(stage)) {
    const label=stage==='hair'?'头发':'头部饰品';
    const vertical = doc.parameters?.find(p => p.id === 'ParamAngleY');
    if (vertical?.min !== 0 || vertical.max !== 0 || JSON.stringify(vertical.keys) !== '[0]')
      throw Error(`${label}步骤只制作 left/right，ParamAngleY 必须固定为 0`);
    for (const [id,before] of original) if (!horizontalNode(stage,before,upstream)) {
      const current = structuredClone(ids.get(id));
      if (!current) throw Error(`${label}阶段缺少上游节点 ${id}`);
      if(stage==='accessories') {
        const a=upstream.parts.find(p=>p.id===id),b=doc.parts.find(p=>p.id===id);
        if(a&&(!b||a.uuid!==b.uuid||a.material!==b.material))throw Error(`${id}：头部饰品阶段不能替换上游图层绑定`);
      }
      // Old jaw deliveries can acquire missing UUIDs/transparent driver tags
      // through their KRA export receipt; their geometry stays byte-for-byte.
      if (!('uuid' in before)) delete (current as any).uuid;
      if (JSON.stringify(geometryOnly(current)) !== JSON.stringify(geometryOnly(before))) throw Error(`${id}：${label}阶段不能改动已完成的脸部、五官、下颌、脖子或其他上游节点`);
    }
    for (const node of nodes(doc)) if (!original.has(node.id) && !horizontalNode(stage,node,doc)) throw Error(`${node.id}：新增节点不属于当前${label}部件`);
  }
  for (const n of nodes(doc)) {
    const horizontalHair = horizontalStage(stage) && horizontalNode(stage,n,doc);
    // Horizontal authoring retains upstream axes, including parent-space
    // compensation, but cannot add or delete vertical/diagonal pose keys.
    if (horizontalHair) for (const field of ['keyformsY','keyformsXY'] as const)
      if (JSON.stringify(Object.keys(n[field] ?? {}).sort()) !== JSON.stringify(Object.keys(original.get(n.id)?.[field] ?? {}).sort()))
        throw Error(`${n.id}：${stage==='hair'?'头发':'头部饰品'}步骤只制作 left/right，不能新增或删除上下或四角关键形`);
    // Full face stages verify the face nodes they inherit. New registrations
    // may remain static or follow an authored Warp; they need no duplicate rig.
    if (!horizontalStage(stage) && n.level === 'face' && original.has(n.id))
      for (const [field, keys] of fields.filter(([field]) => hasKeys(n,field) || hasKeys(original.get(n.id),field)))
        for (const key of keys) if (!(n as any)[field]?.[key]) throw Error(`${n.id}：缺少 ${field} 关键形 ${key}`);
    if (stage === 'jaw' && n.level !== 'face') {
      const before = original.get(n.id);
      if (before ? JSON.stringify(geometryOnly(n)) !== JSON.stringify(geometryOnly(before))
        : [n.keyforms,n.keyformsY ?? {},n.keyformsXY ?? {}].some(forms => Object.values(forms).some(points => JSON.stringify(points) !== JSON.stringify(n.keyforms['0']))))
        throw Error(`${n.id}：下颌步骤只制作脸部衔接，其他部件保留为静态参照`);
    }
    if ('opacity' in n) throw Error(`${n.id}：使用覆盖与裁切，不用透明度隐藏部件`);
    checkWarpGeometry(n);
  }
  return doc;
}

// Upstream already supplies its right-side geometry, including native asymmetry.
// Mirror the jaw edits without republishing any unchanged upstream keyforms.
function jawMirrorFor(upstream: HeadNineAxis, author: HeadNineAxis) {
  const inherited = new Map(nodes(upstream).map(node => [node.id, node]));
  const changed = new Set(nodes(author).filter(node =>
    JSON.stringify(geometryOnly(node)) !== JSON.stringify(geometryOnly(inherited.get(node.id)))).map(node => node.id));
  return (node: { id: string }, pair: { id: string }) => changed.has(node.id) || changed.has(pair.id);
}

export async function compileContinuation(directory: string, upstreamDirectory: string, value: AuthoredHead, stage: Stage, scale: AngleScale = angleScale(), materialize?: MaterialLoader, signal?: AbortSignal): Promise<Built> {
  const upstream = await readUpstream(upstreamDirectory);
  let author = value;
  if (stage === 'jaw' || horizontalStage(stage)) {
    const root = taskRootOf(dirname(directory)), document = modelDocument(root, value);
    if (document) author = withDocument(value, root, document) as AuthoredHead;
    if (document && materialize) author = await bindKraDocument(root, author) as AuthoredHead;
  }
  const checked = checkContinuation(author, upstream.doc, stage, scale);
  const jawMirror = stage === 'jaw' ? jawMirrorFor(upstream.doc, checked) : undefined;
  const mirrored = stage === 'up' || stage === 'down' || horizontalStage(stage) || isHeadPitchStage(stage) || stage === 'head-xy'
    ? structuredClone(checked) : mirrorDocument(checked, checked.axis, 'keyformsXY', jawMirror);
  const doc = stage === 'jaw' ? mirrorDocument(mirrored, checked.axis, 'keyforms', jawMirror) : mirrored;
  validateHeadNineAxis(doc); for (const n of nodes(doc)) checkWarpGeometry(n);
  if (materialize) {
    const built = await materialize(directory, { doc, textures: new Map() }, signal, false);
    if (horizontalStage(stage)) {
      const baseline = await materialize(upstreamDirectory, { doc: upstream.doc, textures: new Map() }, signal, false);
      await Promise.all(upstream.doc.parts.filter(part => !horizontalNode(stage,part,upstream.doc)).map(async part => {
        const current = built.doc.parts.find(p => p.id === part.id)!;
        const previous = baseline.doc.parts.find(p => p.id === part.id)!;
        if (!await sameImagePixels(baseline.textures.get(previous.texture!)!, built.textures.get(current.texture!)!))
          throw Error(`${part.id}：${stage==='hair'?'头发':'头部饰品'} KRA 修改了已有脸部画稿或其他上游画稿，请恢复该图层后继续`);
      }));
    }
    return built;
  }
  const textures = new Map<string,string>();
  for (const p of doc.parts) {
    if (p.uuid || p.material === 'transparent') continue;
    if (!p.texture) throw Error(p.id + '：缺少 KRA UUID');
    const own = join(directory, p.texture), inherited = join(upstreamDirectory, p.texture);
    const source = await access(own).then(() => own, async () => {
      await access(inherited).catch(() => { throw Error(`${p.id}：缺少贴图 ${p.texture}`); }); return inherited;
    });
    textures.set(p.texture, source);
  }
  return { doc: doc as unknown as Built['doc'], textures };
}
export async function buildContinuation(directory: string, upstreamDirectory: string, stage: Stage, scale: AngleScale = angleScale(), materialize?: MaterialLoader): Promise<Built> {
  const path = join(directory, authorFile(stage)); let raw: AuthoredHead;
  try { raw = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { throw Error(`agent 未交付可读的 ${authorFile(stage)}`, { cause: error }); }
  const built = await compileContinuation(directory, upstreamDirectory, raw, stage, scale, materialize);
  if (stage === 'jaw' && !built.doc.parts.some(p => p.role === 'mask')) throw Error('jaw.json：没有蒙版部件');
  return built;
}

type StagePreparation = { stage: 'hair' | 'accessories'; missingOwnedKra: string; missingUpstreamKra: string };

export async function prepareEditableStage(directory: string, upstreamDirectory: string, root: string, scale: AngleScale,
  signal: AbortSignal | undefined, { stage, missingOwnedKra, missingUpstreamKra }: StagePreparation) {
  const document = editableKra(directory), author = join(directory, authorFile(stage));
  if (await exists(author, { ignoreErrors: true })) {
    await access(document).catch(error => { throw Error(missingOwnedKra, { cause: error }); });
    return;
  }
  const upstream = await readUpstream(upstreamDirectory), source = modelDocument(root, upstream.doc);
  if (!source) throw Error(missingUpstreamKra);
  await mkdir(directory, { recursive: true });
  if (!await exists(document, { ignoreErrors: true })) {
    await copyFile(source, document, constants.COPYFILE_EXCL).catch(error => { if (error.code !== 'EEXIST') throw error; });
  }
  signal?.throwIfAborted();
  // Prepare inherited geometry and native bindings for the maker's explicit registration.
  const inherited = await bindKraDocument(root, upstream.doc);
  const doc = kraReferences(startContinuation(withDocument(inherited, root, document) as AuthoredHead, stage, scale));
  validateHeadNineAxis(doc);
  await writeFile(join(directory, 'character-nine-axis.png'), kraContents(await readFile(document)).merged);
  await writeFile(join(directory, 'source.json'), JSON.stringify({ version: 1, sourceDocument: toTaskPath(root, document),
    upstreamDocument: toTaskPath(root, source), upstreamModel: toTaskPath(root, join(upstreamDirectory, 'deformers.json')) }, null, 2) + '\n');
  await writeAtomic(author, JSON.stringify(doc) + '\n', { createParent: false, cleanupTemporary: false });
  await writeBuilt(directory, { doc, textures: new Map() });
}

type StageProtection = { scope: OwnershipScope; level: 'hair' | 'accessory'; label: string; newNodeError: string };
type ModelNode = WarpGrid & Pick<HeadDeformer, 'context' | 'uuid'>;

export async function checkStageProtection(before: MaterialBuilt, after: MaterialBuilt, { scope, level, label, newNodeError }: StageProtection) {
  const ownsExisting = (doc: HeadNineAxis, node: ModelNode) => (level !== 'hair' || !node.context) && ownsNode(doc, node, scope);
  const editable = new Set(after.doc.parts.filter(part => ownsExisting(after.doc, part)).map(part => part.uuid).filter(uuid => uuid !== undefined));
  checkNativeProtection(before, after, editable);
  const isCurrent = (node: ModelNode) => ownsExisting(before.doc, node) ||
    node.context && node.level === level && !!node.uuid && editable.has(node.uuid);
  // Several independently cropped nodes can share one native layer.
  const samePart = <T extends ModelNode>(candidates: T[], node: ModelNode) =>
    candidates.find(candidate => candidate.id === node.id) ?? (node.uuid ? candidates.find(candidate => candidate.uuid === node.uuid) : undefined);
  const beforeNodes = nodes(before.doc), protectedNodes = beforeNodes.filter(node => !isCurrent(node));
  const afterNodes = nodes(after.doc);
  for (const node of protectedNodes) {
    const next = samePart(afterNodes, node);
    if (!next || JSON.stringify(kraReferences({ parts: [next] })) !== JSON.stringify(kraReferences({ parts: [node] })))
      throw Error(`${node.id}：${label}不能修改其他已有节点`);
  }
  for (const node of afterNodes) {
    if (!beforeNodes.some(previous => previous.id === node.id) && !ownsNode(after.doc, node, scope)) throw Error(newNodeError);
  }
  await Promise.all(before.doc.parts.filter(part => !isCurrent(part)).map(async part => {
    const next = samePart(after.doc.parts, part)!;
    if (!await sameImagePixels(before.textures.get(part.texture!)!, after.textures.get(next.texture!)!))
      throw Error(`${part.id}：${label}修改了其他图层画稿`);
  }));
}

export function syncAuthorBindings(author: AuthoredHead, built: Built, finalStage?: StagePreparation['stage'] | 'jaw') {
  author.source = built.doc.source;
  for (const part of author.parts) {
    const bound = built.doc.parts.find(p => p.id === part.id)!;
    if (finalStage === 'jaw' && !bound) continue;
    if (bound.uuid) part.uuid = bound.uuid;
    if (finalStage === 'hair' || finalStage === 'accessories') {
      if (bound.partId) part.partId = bound.partId;
      part.level = bound.level;
    }
    if (bound.material) part.material = bound.material;
    if (finalStage !== 'jaw' && bound.shadow) part.shadow = bound.shadow;
  }
}

export async function syncAuthorAndExportRecord(directory: string, stage: StagePreparation['stage'] | 'jaw', built: Built) {
  await writeBuilt(directory, built);
  const path = join(directory, authorFile(stage)), author: AuthoredHead = JSON.parse(await readFile(path, 'utf8'));
  syncAuthorBindings(author, built, stage);
  await writeFile(path, JSON.stringify(kraReferences(author)) + '\n');
  await writeFile(join(directory, 'export-record.json'), JSON.stringify({ version: 2, document: built.doc.source?.document,
    parts: built.doc.parts.map(({ id, uuid, material, textureBounds, shadow }) => ({
      id, uuid, material, textureBounds, ...(stage !== 'jaw' && shadow ? { shadow } : {}),
    })) }, null, 2) + '\n');
}

export async function readEditAuthor<T>(directory: string, filename: string, seed: () => T) {
  const source = join(directory, filename);
  const read = () => readFile(source, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
  const saved = await read(), original = saved ?? '';
  let text = original;
  const revision = (kra?: string) => sha256(kra === undefined ? text : JSON.stringify([text, kra]));
  return {
    source, original, author: saved === undefined ? seed() : JSON.parse(saved) as T, revision,
    check(expected: string | undefined, error: string, kra?: string) {
      if (expected !== undefined && expected !== revision(kra)) throw Error(error);
    },
    async save(built: Built | undefined, author?: T, reread = false) {
      if (author !== undefined) {
        if ((await read() ?? '') !== original) throw Error('九轴数据在编辑期间变化，请重试');
        await mkdir(directory, { recursive: true });
        text = JSON.stringify(kraReferences(author)) + '\n';
        await writeAtomic(source, text, { createParent: false, cleanupTemporary: false });
        if (reread) text = await readFile(source, 'utf8');
      }
      if (built) await writeBuilt(directory, built);
    },
  };
}

const editNodeFields = (author: HeadNineAxis, n: WarpGrid) => ({
  identity: { kind: author.deformers.some(p => p.id === n.id) ? 'warp' : 'part', parent: n.parent ?? null },
  grid: { bbox: n.bbox, cols: n.cols, rows: n.rows }, keys: Object.keys(n.keyforms),
});
export const editNodeSummaries = <T>(author: HeadNineAxis, built: Built, describe: (node: WarpGrid, fields: ReturnType<typeof editNodeFields>) => T) =>
  nodes(built.doc).map(node => describe(node, editNodeFields(author, node)));

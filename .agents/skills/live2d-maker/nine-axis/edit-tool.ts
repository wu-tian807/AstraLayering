import { dirname } from 'node:path';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { editNineAxis } from '../shared/nine-axis-edit.js';
import { lattice, type HeadNineAxis } from '../shared/nine-axis-model.js';
import { artworkCanvas, compileHead, stepTexture, type HeadInput, type FaceLeft, type Part } from './head.ts';
import { angleParameter, angleScale, type AngleScale } from './angles.ts';
import type { Box } from './turn.ts';
import { kraCatalog } from './kra-materials.ts';
import { checkAxisSource } from './axis-groups.ts';
import { editNodeSummaries, readEditAuthor } from './continuation.ts';

// Artist-facing editing of the left/right step's actual authoring document.
// Importing layers creates identity meshes, never a prescribed anatomical rig.
export function createHeadEditTool(directory: string, input: HeadInput, box: Box, scale: AngleScale = angleScale(), taskRoot = dirname(dirname(directory)), neutralDirectory?: string): FunctionTool {
  return { ...toolDefinition('edit_nine_axis'), async execute(value, signal) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参数须为对象');
    const args = value as { revision?: string; axis?: number; importParts?: Part[]; operations?: any[]; notes?: string; bindings?: unknown };
    if (args.bindings !== undefined) throw Error('本阶段使用固定 KRA 导出素材，不能更换图层绑定');
    const edit = await readEditAuthor<FaceLeft>(directory, 'face-left.json', () => ({ version: 2, axis: box.x + box.size / 2, deformers: [], parts: [] }));
    const raw = edit.author;
    edit.check(args.revision, '九轴数据已变化，请先读取最新 revision 再编辑');
    const { width = 0, height = 0 } = await artworkCanvas(input);
    let doc = { version: 2, kind: 'head-nine-axis', canvas: [width, height], axis: args.axis ?? raw.axis,
      parameters: [angleParameter('ParamAngleX', '角度 X', scale.x)], levels: [{ id: 'face', includes: ['face'] }],
      deformers: raw.deformers, parts: raw.parts.toReversed().map(p => ({ level: 'face', ...p })) } as HeadNineAxis & { axis: number };
    if (args.importParts) {
      if (raw.parts.length) throw Error('importParts 只用于首次导入；已有图层请直接编辑');
      if (!Array.isArray(args.importParts) || !args.importParts.length) throw Error('importParts 须为 KRA 从上到下排列的图层数组');
      doc.parts = args.importParts.toReversed().map(p => {
        const n = { ...p, level: 'face' as const, cols: p.cols ?? 4, rows: p.rows ?? 4 };
        const rest = lattice(n); const points = Array.from({ length: rest.length / 2 }, (_, i) => [rest[i * 2], rest[i * 2 + 1]]);
        return { ...n, keyforms: Object.fromEntries(scale.x.concat(0).map(k => [String(k), structuredClone(points)])) };
      });
    }
    const localTexture = (p: Part) => { if(p.texture&&!p.uuid&&p.material!=='transparent')p.texture = stepTexture(directory, taskRoot, p.id, p.texture); };
    for (const p of doc.parts) localTexture(p as Part);
    if (args.operations) {
      const operations = structuredClone(args.operations);
      if (Array.isArray(operations)) for (const op of operations) if (op?.action === 'add_part' && op.part) localTexture(op.part);
      doc = editNineAxis(doc, operations) as typeof doc;
    }
    const edited: FaceLeft = { version: 2, axis: doc.axis, notes: args.notes ?? raw.notes, deformers: doc.deformers,
      parts: doc.parts.toReversed() as Part[] };
    const built = !edited.parts.length && !args.importParts && !args.operations
      ? { doc, textures: new Map<string, string>() } : await compileHead(directory, input, box, edited, scale, taskRoot);
    if (neutralDirectory) await checkAxisSource(neutralDirectory, built);
    signal.throwIfAborted();
    const changed = args.operations || args.importParts || args.axis !== undefined || args.notes !== undefined;
    await edit.save(built.doc.parts.length ? built : undefined, changed ? edited : undefined, true);
    return textResult({ revision: edit.revision(), source: edit.source, axis: doc.axis,
      ...(neutralDirectory&&built.doc.source?{materials:await kraCatalog(taskRoot, built.doc)}:{}),
      nodes: editNodeSummaries(doc, built, (n, { identity, grid, keys }) => ({ id: n.id, name: n.name, ...identity, ...grid, keys,
        interpolation: n.interpolation ?? 'linear', parameterInterpolation: n.parameterInterpolation })) });
  } };
}

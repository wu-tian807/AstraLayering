import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { editBodyNineAxis } from '../shared/body-nine-axis-edit.js';
import { writeAtomic } from '../shared/part/groups.ts';
import {
  BODY_AXIS_LIMIT,
  bodyNodes,
  validateBodyNineAxis,
  type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import { kraReferences } from '../shared/nine-axis-model.js';
import { bindBodyKraDocument, bodyKraCatalog } from './kra-materials.ts';
import { bodyAngleParameter, defaultBodyScale, type BodyScale } from './preparation.ts';
import { bodyLeanWriteMarker, bodyXWriteMarker, bodyZWriteMarker, withBodyModelWrite } from './model-write.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function refreshBodyParameters(doc: BodyNineAxis, scale: BodyScale): BodyNineAxis {
  const all = bodyNodes(doc);
  const axisParam = (
    id: string,
    name: string,
    range: [number, number],
    field: 'keyforms' | 'keyformsY' | 'keyformsZ' | 'keyformsLean',
  ) => {
    const keys = new Set<number>([0]);
    for (const n of all) {
      for (const k of Object.keys(n[field] ?? {})) {
        const num = Number(k);
        if (Number.isFinite(num)) keys.add(num);
      }
    }
    const sorted = [...keys].sort((a, b) => a - b);
    const authored = sorted.some(k => k !== 0);
    const base = bodyAngleParameter(id, name, range, authored);
    const current = doc.parameters?.find(p => p.id === id);
    if (!current) return { ...base, keys: authored ? sorted : [0] };
    const next = { ...base, ...current, keys: authored ? sorted : [0] };
    if (authored) delete next.status;
    return next;
  };
  const hasLean = doc.parameters?.some(p => p.id === 'ParamBodyDistance') || all.some(n => Object.keys(n.keyformsLean ?? {}).length > 0);
  const managed = ['ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', ...(hasLean ? ['ParamBodyDistance'] : [])];
  return {
    ...doc,
    parameters: [
      axisParam('ParamBodyAngleX', '身体旋转 X', scale.x, 'keyforms'),
      axisParam('ParamBodyAngleY', '身体旋转 Y', scale.y, 'keyformsY'),
      axisParam('ParamBodyAngleZ', '身体旋转 Z', scale.z, 'keyformsZ'),
      ...(hasLean ? [axisParam('ParamBodyDistance', '身体前倾', [-BODY_AXIS_LIMIT, BODY_AXIS_LIMIT], 'keyformsLean')] : []),
      ...(doc.parameters ?? []).filter(p => !managed.includes(p.id)),
    ],
  };
}

export type BodyEditOptions = {
  authorFileName?: string;
  scale?: BodyScale;
  taskRoot?: string;
  bindKra?: boolean;
  allowLean?: boolean;
};

function editDefinition(allowLean: boolean) {
  const def = toolDefinition('edit_body_nine_axis', fileURLToPath(new URL('./tools/', import.meta.url)));
  if (!allowLean) {
    const opProps = (def.inputSchema.properties as Record<string, any> | undefined)?.operations?.items?.properties;
    if (opProps) {
      delete opProps.lean;
      if (opProps.axis?.enum) opProps.axis.enum = ['x', 'z'];
    }
  }
  return def;
}

/** Edit tool for body nine-axis authoring:
 * Pure `edit` workflow (no fit tool). Supports hierarchical group Warp deformers
 * (`create_warp`, `reparent`, `remove_warp`), affine transforms (`translate`, `scale`,
 * `rotate`, `shear`, `origin`), soft `drag`, exact `points`, and X/Z symmetry `mirror`.
 */
export function createBodyEditTool(
  directory: string,
  upstreamDirectory: string,
  options: BodyEditOptions = {},
): FunctionTool {
  const authorPath = join(directory, options.authorFileName ?? 'body.json');
  const compiledPath = join(directory, 'deformers.json');
  const compiledOnly = authorPath === compiledPath;
  const scale = options.scale ?? defaultBodyScale();
  const taskRoot = options.taskRoot ?? dirname(dirname(directory));
  const bindKra = options.bindKra ?? true;
  const allowLean = options.allowLean ?? basename(directory) === 'step06_body-lean';

  return {
    ...editDefinition(allowLean),
    async execute(value, signal) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参数须为对象');
      const args = value as {
        revision?: string;
        axis?: number;
        notes?: string;
        bindings?: { id: string; uuid?: string; material?: 'transparent' }[];
        operations?: any[];
      };

      let text = '';
      let doc: BodyNineAxis;
      try {
        text = await readFile(authorPath, 'utf8');
        doc = validateBodyNineAxis(JSON.parse(text));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const upstream = JSON.parse(await readFile(join(upstreamDirectory, 'deformers.json'), 'utf8'));
        doc = validateBodyNineAxis(upstream);
      }

      const catalog = bindKra && doc.source?.document ? await bodyKraCatalog(taskRoot, doc) : undefined;
      const revisionFor = (content: string) => hash(catalog ? JSON.stringify([content, catalog.revision]) : content);
      if (args.revision !== undefined && args.revision !== revisionFor(text)) {
        throw Error('身体九轴数据或 KRA 已变化，请先读取最新 revision 再编辑');
      }

      if (args.axis !== undefined) {
        if (typeof args.axis !== 'number' || !Number.isFinite(args.axis)) throw Error('axis 须为有限数字');
        doc = { ...doc, axis: args.axis };
      }

      if (args.operations) {
        const operations = structuredClone(args.operations);
        if (Array.isArray(operations)) {
          for (const op of operations) {
            if (!allowLean && (op?.lean !== undefined || op?.axis === 'lean')) {
              throw Error('当前步骤不支持编辑 lean 参数');
            }
            if (['points', 'drag', 'transform'].includes(op?.action)) {
              const x = op.x ?? 0, y = op.y ?? 0, z = op.z ?? 0, lean = op.lean ?? 0;
              if (x < scale.x[0] || x > scale.x[1]) throw Error(`x 须在 ${scale.x[0]} 至 ${scale.x[1]} 之间`);
              if (y < scale.y[0] || y > scale.y[1]) throw Error(`y 须在 ${scale.y[0]} 至 ${scale.y[1]} 之间`);
              if (z < scale.z[0] || z > scale.z[1]) throw Error(`z 须在 ${scale.z[0]} 至 ${scale.z[1]} 之间`);
              if (lean < -BODY_AXIS_LIMIT || lean > BODY_AXIS_LIMIT) throw Error(`lean 须在 ${-BODY_AXIS_LIMIT} 至 ${BODY_AXIS_LIMIT} 之间`);
            }
          }
        }
        doc = editBodyNineAxis(doc, operations, (_current, _target, _source, x, y, z, lean = 0) => {
          if (x < scale.x[0] || x > scale.x[1] || y < scale.y[0] || y > scale.y[1] || z < scale.z[0] || z > scale.z[1]
              || lean < -BODY_AXIS_LIMIT || lean > BODY_AXIS_LIMIT) {
            throw Error(`mirror 超出身体九轴可编辑范围 ±${BODY_AXIS_LIMIT}`);
          }
        });
      }

      if (args.bindings !== undefined) {
        if (!Array.isArray(args.bindings)) throw Error('bindings 须为图层绑定数组');
        for (const binding of args.bindings) {
          const part = doc.parts.find(p => p.id === binding.id);
          if (!part || (!!binding.uuid === (binding.material === 'transparent'))) {
            throw Error('binding 需要现有部件 id 和 uuid，或 material=transparent');
          }
          if (binding.uuid) {
            part.uuid = binding.uuid.replace(/[{}]/g, '').toLowerCase();
            delete part.material;
          } else {
            part.material = 'transparent';
            delete part.uuid;
          }
        }
      }

      if (args.notes !== undefined) doc.notes = args.notes;
      doc = refreshBodyParameters(doc, scale);
      if (bindKra && doc.source?.document) doc = await bindBodyKraDocument(taskRoot, doc);
      doc = validateBodyNineAxis(doc);
      signal.throwIfAborted();

      const mutated = (!compiledOnly && !text) || args.operations !== undefined || args.bindings !== undefined || args.axis !== undefined || args.notes !== undefined;
      if (mutated) {
        const serialized = JSON.stringify(kraReferences(doc), null, compiledOnly ? undefined : 2) + '\n';
        await withBodyModelWrite(directory, async () => {
          const read = (path: string) => readFile(path, 'utf8').catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
          });
          if (compiledOnly && (await Promise.all([
            read(bodyXWriteMarker(directory)), read(bodyZWriteMarker(directory)), read(bodyLeanWriteMarker(directory)),
          ])).some(v => v !== undefined)) {
            throw Error('身体模型与轴向记录尚未一起保存，请先重新求解');
          }
          if ((await read(authorPath) ?? '') !== text) throw Error('身体九轴数据在编辑期间变化，请重试');
          if (catalog && (await bodyKraCatalog(taskRoot, doc)).revision !== catalog.revision) {
            throw Error('KRA 在编辑期间变化，请重试');
          }
          signal.throwIfAborted();
          await writeAtomic(authorPath, serialized);
          if (!compiledOnly) await writeAtomic(compiledPath, serialized);
        });
        text = serialized;
      }

      return textResult({
        revision: revisionFor(text),
        source: authorPath,
        document: doc.source?.document,
        axis: doc.axis,
        guides: doc.guides,
        headMount: doc.headMount,
        headCoupling: doc.headCoupling,
        parameters: doc.parameters,
        ...(catalog && !args.operations && !args.bindings ? { materials: catalog } : {}),
        nodes: bodyNodes(doc).map(n => {
          const part = doc.parts.find(p => p.id === n.id);
          return {
            id: n.id,
            name: n.name,
            kind: doc.deformers.some(d => d.id === n.id) ? 'warp' : 'part',
            level: n.level,
            parent: n.parent ?? null,
            mirror: n.mirror ?? null,
            bbox: n.bbox,
            cols: n.cols,
            rows: n.rows,
            keys: Object.keys(n.keyforms),
            keysY: Object.keys(n.keyformsY ?? {}),
            keysZ: Object.keys(n.keyformsZ ?? {}),
            ...(allowLean || n.keyformsLean ? { keysLean: Object.keys(n.keyformsLean ?? {}) } : {}),
            keysXY: Object.keys(n.keyformsXY ?? {}),
            keysXZ: Object.keys(n.keyformsXZ ?? {}),
            keysYZ: Object.keys(n.keyformsYZ ?? {}),
            ...(part ? {
              textureBounds: part.textureBounds,
              uuid: part.uuid,
              partId: part.partId,
              material: part.material,
              role: part.role,
              ...(part.shadow ? { shadow: part.shadow } : {}),
            } : {}),
          };
        }),
      });
    },
  };
}

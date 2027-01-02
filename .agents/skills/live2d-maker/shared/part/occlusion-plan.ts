import { partKnowledge } from './group-prompts.ts';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { partPath, artifactPath, readOptional, svgHash } from './artifact-facts.ts';
import { walkGroups } from './groups.ts';
import type { OcclusionContext } from './layering-types.ts';

export const occlusionPath = (directory: string) => partPath(directory, 'occlusion');
export type DepthRegion = { level: number; region: string };
export type DepthCheck = { passed: true; note: string; regions?: { level: number; note: string }[] };
export type OcclusionLayer = {
  id: string;
  note: string;
  check?: DepthCheck;
} & ({ level: number; levels?: never } | { level?: never; levels: DepthRegion[] });
export type OcclusionPlan = {
  version: 2 | 3;
  direction: 'back-to-front';
  sourceHash: string;
  layers: OcclusionLayer[];
};
export const terminalParts = (context: Pick<OcclusionContext, 'groups'>) => walkGroups(context.groups).filter(({ group }) => !group.groups.length);
export function depthRegions(row: OcclusionLayer): DepthRegion[] {
  return row.levels ?? [{ level: row.level!, region: '整个部件' }];
}

function nonempty(value: unknown): value is string { return typeof value === 'string' && !!value.trim(); }
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function checkKeys(value: object, allowed: string[], path: string): void {
  const extra = Object.keys(value).find(key => !allowed.includes(key));
  if (extra) throw new Error(`${path}.${extra}：不支持的字段`);
}

// Independent of the group scheduler: raster uses the same contract when updating the upstream table.
export function validateOcclusionDocument(value: unknown): OcclusionPlan {
  if (!object(value)) throw new Error('层级表必须是对象');
  const plan = value as unknown as OcclusionPlan;
  checkKeys(plan, ['version', 'direction', 'sourceHash', 'layers'], 'occlusion');
  if (![2, 3].includes(plan.version)) throw new Error('occlusion.version：必须为 2 或 3');
  if (plan.direction !== 'back-to-front') throw new Error('occlusion.direction：必须为 back-to-front');
  if (!nonempty(plan.sourceHash)) throw new Error('occlusion.sourceHash：缺少输入指纹');
  if (!Array.isArray(plan.layers) || !plan.layers.length) throw new Error('occlusion.layers：必须为非空数组');
  const ids = new Set<string>(), levels = new Set<number>();
  for (const [index, row] of plan.layers.entries()) {
    const path = `occlusion.layers[${index}]`;
    if (!object(row)) throw new Error(`${path}：必须为对象`);
    checkKeys(row, ['id', 'level', 'levels', 'note', 'check'], path);
    if (!nonempty(row.id)) throw new Error(`${path}.id：必须为非空字符串`);
    if (ids.has(row.id)) throw new Error(`${path}.id：重复 ID ${row.id}`);
    ids.add(row.id);
    if (('level' in row) === ('levels' in row) || (plan.version === 2 && row.level !== index)) {
      throw new Error(`${row.id} 必须且只能提供 level 或 levels；旧版 level 必须对应数组位置`);
    }
    if (row.levels !== undefined && (!Array.isArray(row.levels) || row.levels.length < 2)) {
      throw new Error(`${row.id} 多深度 levels 至少包含两个区域`);
    }
    for (const [regionIndex, region] of depthRegions(row).entries()) {
      const regionPath = row.levels ? `${path}.levels[${regionIndex}]` : path;
      if (!object(region)) throw new Error(`${regionPath}：必须为对象（${row.id}）`);
      checkKeys(region, ['level', 'region'], regionPath);
      if (!Number.isFinite(region.level) || region.level < 0) throw new Error(`${regionPath}.level：深度必须为非负有限数值（${row.id}）`);
      if (levels.has(region.level)) throw new Error(`${regionPath}.level：深度值重复 ${region.level}（${row.id}）`);
      if (!nonempty(region.region)) throw new Error(`${regionPath}.region：缺少区域描述（${row.id}）`);
      levels.add(region.level);
    }
    if (!nonempty(row.note)) throw new Error(`${path}.note：缺少深度依据（${row.id}）`);
    const check = row.check;
    if (check !== undefined) {
      if (!object(check) || check.passed !== true || !nonempty(check.note)) throw new Error(`${path}.check：无效的检查记录（${row.id}）`);
      checkKeys(check, ['passed', 'note', 'regions'], `${path}.check`);
      if (check.regions !== undefined) {
        if (!row.levels) throw new Error(`${row.id} 单深度不应附带多区域检查`);
        if (!Array.isArray(check.regions) ||
            check.regions.some(item => !object(item) || !nonempty(item.note) ||
              !row.levels!.some(region => region.level === item.level))) {
          throw new Error(`${row.id} 多区域检查记录无效`);
        }
        check.regions.forEach((item, regionIndex) => checkKeys(item, ['level', 'note'], `${path}.check.regions[${regionIndex}]`));
      }
    }
  }
  return structuredClone(plan);
}

// 层级绑定分组语义、正式 SVG、参考、预览及提示词。
export async function occlusionSourceHash(context: OcclusionContext): Promise<string> {
  const prompts = partKnowledge(context.profile, 'occlusion').files('main');
  const files = [resolve(context.directory, context.references.baseSubject), resolve(context.directory, context.preview.path), ...prompts];
  const inputs = [];
  for (const { group, parent } of walkGroups(context.groups)) {
    inputs.push({ id: group.id, parent: parent?.id, kind: group.kind, name: group.name, note: group.note, metadata: group.metadata,
      children: group.groups.map(child => child.id) });
    if (!group.groups.length) files.push(artifactPath(context.directory, group.id, 'completion'));
  }
  const hashes = await Promise.all(files.map(async path => ({ path: prompts.includes(path) ? 'planning-prompt' : relative(context.directory, path),
    hash: createHash('sha256').update(await readFile(path)).digest('hex') })));
  const tree = await readOptional(partPath(context.directory, 'groups'));
  if (tree) hashes.push({ path: 'groups.json', hash: svgHash(tree) });
  return svgHash(JSON.stringify({ schema: 2, inputs, files: hashes }));
}

export function checkOcclusionCoverage(plan: OcclusionPlan, groups: OcclusionContext['groups']) {
  const leaves = terminalParts({ groups });
  const ids = new Set(leaves.map(({ group }) => group.id));
  for (const [index, row] of plan.layers.entries()) {
    if (!ids.delete(row.id)) throw new Error(`occlusion.layers[${index}].id：${row.id} 不是当前终止部件`);
  }
  if (ids.size) throw new Error('层级表必须完整覆盖全部终止 part，缺少 ' + [...ids].join('、'));
  return leaves;
}

export function validateOcclusionPlan(value: unknown, context: OcclusionContext, sourceHash: string): OcclusionPlan {
  const plan = validateOcclusionDocument(value);
  if (plan.sourceHash !== sourceHash) throw new Error('层级表输入指纹不符');
  checkOcclusionCoverage(plan, context.groups);
  return plan;
}

export async function readOcclusionPlan(context: OcclusionContext, expectedSource?: string): Promise<OcclusionPlan | undefined> {
  const bytes = await readOptional(occlusionPath(context.directory));
  if (!bytes) return;
  const sourceHash = await occlusionSourceHash(context);
  if (expectedSource && expectedSource !== sourceHash) throw new Error('层级规划期间输入发生变化，请重新规划');
  return validateOcclusionPlan(JSON.parse(bytes.toString()), context, sourceHash);
}

export async function restoreOcclusionPlan(context: OcclusionContext): Promise<OcclusionPlan | undefined> {
  try { return await readOcclusionPlan(context); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw error;
    return; // 不完整、损坏或过期的表只重做最后一步。
  }
}

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  groupStages, type GroupInput, type GroupNode, type GroupProgress, type GroupsDocument,
  type GroupSeed, type GroupStage, type GroupStageOutputs, type StepProgress,
} from './layering-types.ts';
import { readStepTree } from './part-steps.ts';
import { textResult, type FunctionTool } from '../harness/function-tools.ts';
import { toolDefinition } from '../harness/tool-config.ts';

export async function writeAtomic(path: string, content: string | Buffer,
  { createParent = true, cleanupTemporary = true }: { createParent?: boolean; cleanupTemporary?: boolean } = {},
): Promise<void> {
  if (createParent) await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, path);
  } finally {
    if (cleanupTemporary) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
  return value as Record<string, unknown>;
}

function readProgress<T>(value: unknown, name: string): StepProgress<T> {
  if (value === undefined) return { status: 'pending' };
  const item = record(value, name);
  if (typeof item.status !== 'string' || !['pending', 'running', 'completed', 'failed'].includes(item.status)) {
    throw new Error(`${name} has an invalid status`);
  }
  if (item.status === 'completed' && item.output === undefined) throw new Error(`${name} is missing its output`);
  return structuredClone(item) as StepProgress<T>;
}

function checkOutput(stage: GroupStage, progress: StepProgress<unknown>): void {
  if (progress.status !== 'completed') return;
  const output = record(progress.output, `${stage}.output`);
  if (stage === 'outline') {
    if (typeof output.path !== 'string' || !output.path) throw new Error(`${stage}.output requires an SVG path`);
  } else if (!Array.isArray(output.ids) || output.ids.some(id => typeof id !== 'string')) {
    throw new Error(`${stage}.output requires group ids`);
  }
}

export function normalizeGroups(values: unknown, seen = new Set<string>()): GroupNode[] {
  if (!Array.isArray(values)) throw new Error('groups must be an array');
  return values.map(value => {
    const raw = record(value, 'group');
    const input: Record<string, unknown> = { ...raw, id: raw.id ?? raw.name };
    if (typeof input.id !== 'string' || !/^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u.test(input.id)) {
      throw new Error('group requires a name or id with safe filename segments');
    }
    if (seen.has(input.id)) throw new Error(`Duplicate group id: ${input.id}`);
    seen.add(input.id);
    for (const field of ['name', 'note']) {
      if (input[field] !== undefined && typeof input[field] !== 'string') throw new Error(`group.${field} must be a string`);
    }
    if (input.metadata !== undefined) record(input.metadata, 'group.metadata');
    for (const field of ['hiddenInReference', 'outOfParent']) {
      if (input[field] !== undefined && typeof input[field] !== 'boolean') throw new Error(`group.${field} must be a boolean`);
    }
    if (input.kind !== undefined && input.kind !== 'group' && input.kind !== 'part') throw new Error('节点 kind 必须为 group 或 part');
    if (input.kind === 'part' && Array.isArray(input.groups) && input.groups.length) throw new Error('part 不能包含子节点');
    const rawSteps = input.steps === undefined ? {} : record(input.steps, 'group.steps');
    const steps = Object.fromEntries(groupStages.map(stage => {
      const progress = readProgress(rawSteps[stage], `${input.id}.${stage}`);
      checkOutput(stage, progress);
      return [stage, progress];
    })) as GroupProgress;
    const group: GroupNode = {
      // Preserve opaque historical fields without assigning them workflow meaning.
      ...input,
      id: input.id,
      ...(input.kind !== undefined ? { kind: input.kind as 'group' | 'part' } : {}),
      ...(input.name !== undefined ? { name: input.name as string } : {}),
      ...(input.note !== undefined ? { note: input.note as string } : {}),
      ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) as Record<string, unknown> } : {}),
      ...(input.hiddenInReference !== undefined ? { hiddenInReference: input.hiddenInReference as boolean } : {}),
      groups: normalizeGroups(input.groups ?? [], seen), steps,
    };
    if (group.groups.length && rawSteps.children === undefined) {
      steps.children = { status: 'completed', output: { ids: group.groups.map(child => child.id) } };
    }
    if (group.groups.length && steps.children.status !== 'completed') {
      throw new Error(`${group.id}: registered children require a completed split`);
    }
    if (steps.children.status === 'completed' &&
        JSON.stringify(steps.children.output!.ids) !== JSON.stringify(group.groups.map(child => child.id))) {
      throw new Error(`${group.id}: completed child ids do not match its groups`);
    }
    return group;
  });
}

export function walkGroups(groups: GroupNode[], depth = 0, parent?: GroupNode): {
  group: GroupNode; depth: number; parent?: GroupNode;
}[] {
  return groups.flatMap(group => [
    { group, depth, parent }, ...walkGroups(group.groups, depth + 1, group),
  ]);
}

export function findGroup(document: GroupsDocument, id: string): GroupNode {
  const entry = walkGroups(document.groups).find(entry => entry.group.id === id);
  if (!entry) throw new Error(`Unknown group: ${id}`);
  return entry.group;
}

export function groupCompleted(group: GroupNode): boolean {
  return groupStages.every(stage => group.steps[stage].status === 'completed');
}

// 空的分析结果是终止事实；空的初始 groups 数组本身不是。
export function nodeKind(group: GroupNode): 'group' | 'part' {
  return group.kind === 'part' || (group.steps.children.status === 'completed' && !group.groups.length) ? 'part' : 'group';
}

export function nodeSeed(group: GroupNode) {
  const { id, kind, name, note, metadata, hiddenInReference, outOfParent } = group;
  return { id, kind: kind ?? 'group', ...(name === undefined ? {} : { name }), ...(note === undefined ? {} : { note }),
    ...(metadata === undefined ? {} : { metadata }), ...(hiddenInReference === undefined ? {} : { hiddenInReference }),
    ...(outOfParent === undefined ? {} : { outOfParent }) };
}

export function setGroupProgress<S extends GroupStage>(
  group: GroupNode, stage: S, progress: StepProgress<GroupStageOutputs[S]>,
): void {
  Object.assign(group.steps, { [stage]: progress });
}

export class GroupStore {
  readonly path: string;
  private document: GroupsDocument;
  private writes = Promise.resolve();
  private savedGroups?: string;

  private constructor(path: string, document: GroupsDocument, savedGroups?: string) {
    this.path = path;
    this.document = document;
    this.savedGroups = savedGroups;
  }

  // The tree comes from the step records (part-steps.ts); groups.json only
  // contributes edited names, notes and metadata.
  static async open(directory: string): Promise<GroupStore> {
    const path = join(directory, 'groups.json');
    const input = await readDocument(path) ?? { groups: [] };
    if (input.version !== undefined && input.version !== 1) throw new Error('Unsupported groups document version');
    const saved = new Map<string, GroupSeed>();
    (function collect(values: unknown) {
      if (!Array.isArray(values)) throw new Error('groups must be an array');
      for (const value of values) {
        const { steps, groups, childrenAnalysis, ...seed } = record(value, 'group');
        if (typeof seed.id === 'string') saved.set(seed.id, seed as GroupSeed);
        collect(groups ?? []);
      }
    })(input.groups);
    const tree = await readStepTree(directory, saved);
    const document: GroupsDocument = {
      version: 1,
      groups: normalizeGroups(tree.groups),
      merge: tree.merged ? { status: 'completed', output: { path: join(directory, 'preview.svg') } } : { status: 'pending' },
    };
    const savedGroups = JSON.stringify(input) === JSON.stringify(groupStructure(document)) ? serialize(input) : undefined;
    return new GroupStore(path, document, savedGroups);
  }

  snapshot(): GroupsDocument { return structuredClone(this.document); }

  // 工具与调度器共用队列；只保存分组事实，steps 仅供运行中展示。
  update(change: (document: GroupsDocument) => void): Promise<void> {
    const write = this.writes.then(async () => {
      const draft = this.snapshot();
      change(draft);
      const groups = serialize(groupStructure(draft));
      if (groups !== this.savedGroups) await writeAtomic(this.path, groups);
      this.savedGroups = groups;
      this.document = draft;
    });
    this.writes = write.catch(() => {});
    return write;
  }
}

async function readDocument(path: string): Promise<Record<string, unknown> | undefined> {
  try { return record(JSON.parse(await readFile(path, 'utf8')), path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function serialize(value: unknown): string { return JSON.stringify(value, null, 2) + '\n'; }

function groupStructure(document: GroupsDocument) {
  function tree(groups: GroupNode[]): GroupInput[] {
    return groups.map(({ steps, groups: children, ...group }) => ({ ...group, groups: tree(children) }));
  }
  return { groups: tree(document.groups) };
}

export function groupNoteTool(context: { group: GroupNode; store: GroupStore }): FunctionTool {
  const store = context.store;
  return {
    ...toolDefinition('update_group_note'),
    async execute(value, signal) {
      signal.throwIfAborted();
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('仅提交 oldText 和 newText');
      const args = value as Record<string, unknown>;
      if (Object.keys(args).some(key => !['oldText', 'newText'].includes(key)) ||
          typeof args.oldText !== 'string' || !args.oldText.trim() || typeof args.newText !== 'string' || !args.newText.trim()) {
        throw new Error('仅提交非空 oldText 和 newText');
      }
      const before = context.group.note ?? '', index = before.indexOf(args.oldText);
      if (index < 0 || before.indexOf(args.oldText, index + 1) >= 0) throw new Error('oldText 必须唯一匹配当前组 note');
      const note = before.slice(0, index) + args.newText + before.slice(index + args.oldText.length);
      await store.update(document => {
        signal.throwIfAborted();
        const group = findGroup(document, context.group.id);
        if ((group.note ?? '') !== before) throw new Error('当前组 note 已变化，未覆盖其他修改');
        group.note = note;
      });
      // 同一轮的后续工具读取最新说明。
      context.group.note = note;
      return textResult({ groupId: context.group.id, note });
    },
  };
}

import { dirname } from 'node:path';
import { basename } from 'node:path';
import { partFiles } from '../../shared/step-paths.js';
import { profile } from '../profile.ts';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import { workspaceKey } from '../../shared/run-layout.ts';
import { artifactPath, partPath } from '../../shared/part/artifact-facts.ts';
import { GroupStore, walkGroups, writeAtomic } from '../../shared/part/groups.ts';
import type { GroupSeed } from '../../shared/part/layering-types.ts';
import { partSteps } from '../../shared/step-paths.js';
import { managedTask } from '../../shared/tests/managed-task.ts';
import { groupStep } from '../../shared/part/part-steps.ts';
import { runSvgLayering } from '../../shared/tests/isolated.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import type { AgentDispatcher, AgentSession, AgentTask } from '../../shared/agents/dispatcher.ts';

export function shape(id: string, left = 10, right = 90, empty = false) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><g id="shape" data-group-path="${id}">${empty ? '' : `<path fill="#55b9ad" d="M${left} 10H${right}V90H${left}Z"/>`}</g></svg>`;
}
export async function fixture(t: TestContext) {
  // The task layout of a real run, so the prompt's task paths resolve.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'part-layering-bfs-'))), directory = join(root, 'part-layering');
  t.after(() => rm(root, { recursive: true, force: true }));
  const references = { directory: root,
    simplifiedSubject: join(root, 'simplified-subject.png'), baseSubject: join(root, 'base-subject.png') };
  await mkdir(directory, { recursive: true });
  const png = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#ffffff' } }).png().toBuffer();
  await writeAtomic(references.baseSubject, png);
  await writeAtomic(references.simplifiedSubject, png);
  return { profile, directory, references };
}
// Records a finished first grouping, as if step08_initial had run.
export async function seedInitialGroups(directory: string, groups: GroupSeed[]) {
  const task = await managedTask(dirname(directory));
  await writeAtomic(partPath(directory, 'groups'), JSON.stringify({ groups }, null, 2) + '\n');
  await task.seed(basename(directory), [partFiles(basename(directory)).groups], partSteps.initial);
  // The scheduler publishes groups.json before any group agent runs; prompts name its nodes.
  await (await GroupStore.open(directory)).update(() => {});
}

export const signal = new AbortController().signal;
export const fakeResult = { text: 'fixture', images: [] };
export const outlineApi = {
  part_outline_image_model: 'gpt-image-2.5-flare', clothing_outline_image_model: 'gpt-image-2.5-flare',
  openai_image_base_url: 'https://fixture.invalid/v1', openai_image_api_key: 'fixture',
};
export const fixtureEnvironment = (directory: string) => loadWorkflowEnvironment(outlineApi, directory);
type Run = AgentSession['run'];
export function mockAgents(run: Run): Pick<AgentDispatcher, 'createSession' | 'run'> {
  let count = 0;
  return { run, createSession(saved, options) {
    const threadId = saved ?? `fixture-thread-${++count}`;
    return { async close() {}, async run(task, signal) {
      if (task.assignment) {
        const { sessionId } = task.assignment;
        await task.onRequest?.(randomUUID());
        await writeAtomic(join(task.cwd!, '..', 'agents', sessionId, 'session.json'),
          JSON.stringify({ harness: 'codex', threadId, data: 'cli-data', workspace: workspaceKey(task.assignment) }));
      }
      await options?.onSessionStarted?.(threadId, 'codex');
      return { ...await run(task, signal), threadId };
    } };
  } };
}
export async function callTool(task: AgentTask, name: string, value: unknown) {
  const tool = task.tools?.find(tool => tool.name === name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool.execute(value, signal);
}
export function layerInputs(task: AgentTask) {
  const depthMatch = task.prompt.match(/depth(\d+)/);
  if (!depthMatch) throw new Error('Missing layer depth');
  const referenceMatch = task.prompt.match(/(?:[A-Za-z]:\\|\/)[^\r\n]*?(?:base-subject|clothing)\.png/);
  const groups: {
    id: string; draft: string; extraction: string; completedSvg: string;
    hiddenInReference: boolean; outOfParent: boolean; submitted: boolean; todo: boolean;
  }[] = [];
  for (const line of task.prompt.split(/\r?\n/)) {
    const header = /^- ([a-z][a-z0-9_]*(?:\/[a-z][a-z0-9_]*)*) \(([^)]+)\)$/.exec(line);
    if (header) {
      const flags = header[2].split(',').map(part => part.trim());
      groups.push({
        id: header[1], draft: '', extraction: '', completedSvg: '',
        hiddenInReference: flags.includes('hiddenInReference'),
        outOfParent: flags.includes('outOfParent'),
        submitted: flags.includes('submitted'),
        todo: flags.includes('todo'),
      });
      continue;
    }
    const field = /^  - ([a-zA-Z]+): (.*)$/.exec(line);
    const current = groups.at(-1);
    if (field && current) {
      if (field[1] === 'draft') current.draft = field[2];
      else if (field[1] === 'extraction') current.extraction = field[2];
      else if (field[1] === 'completedSvg') current.completedSvg = field[2];
    }
  }
  if (!groups.length) throw new Error('Missing layer groups');
  return {
    reference: referenceMatch ? referenceMatch[0].trim() : '',
    depth: Number(depthMatch[1]) - 1,
    todo: groups.filter(group => group.todo).map(group => group.id),
    groups,
  };
}
async function observe(task: AgentTask, path: string, modes = ['svg', 'blend']) {
  for (const mode of modes) await callTool(task, 'preview_svg', { path, mode });
}
export async function submitDraft(task: AgentTask, directory: string, id: string, hidden = false) {
  const step = groupStep(directory, id, 'outline').directory;
  const draft = task.assignment ? join(directory, '..', workspaceKey(task.assignment), 'parts', id, 'outline.draft.svg') : join(step, 'workspace', 'outline.draft.svg');
  const paths = { [hidden ? 'regenerate' : 'preserve']: [{ d: 'M10 10H90V90H10Z' }] };
  await callTool(task, 'edit_part_svg', { groupId: id, ...paths, directReason: 'simple square edge' });
  await observe(task, draft, hidden ? ['svg', 'blend'] : ['svg', 'edge']);
  await callTool(task, 'submit_part_svg', { groupId: id });
}
export async function submitSplit(task: AgentTask, directory: string, parent: string, children: GroupSeed[]) {
  await observe(task, artifactPath(directory, parent, 'completion'));
  await callTool(task, 'submit_layer_groups', { parentId: parent, note: 'fixture split', children: children.map(
    ({ id, name, kind, note, ...metadata }) => ({ name: name ?? id.split('/').at(-1), kind: kind ?? 'group', note: note ?? 'fixture range', ...metadata }),
  ) });
}
export async function submitDepth(task: AgentTask, directory: string, order?: string[]) {
  const groups = (await GroupStore.open(directory)).snapshot().groups;
  const ids = order ?? walkGroups(groups).filter(({ group }) => !group.groups.length).map(({ group }) => group.id);
  await observe(task, partPath(directory, 'preview'), ['blend']);
  await callTool(task, 'propose_occlusion', { layers: ids.map((id, level) => ({ id, level, note: 'fixture depth' })) });
  await observe(task, task.assignment ? join(directory, '..', workspaceKey(task.assignment), 'candidate.svg') : join(directory, 'step14_occlusion/workspace/candidate.svg'), ['blend']);
  for (const id of ids) {
    await observe(task, artifactPath(directory, id, 'completion'), ['blend']);
    await callTool(task, 'check_occlusion_part', { id, note: 'fixture checked' });
  }
  await callTool(task, 'submit_occlusion', {});
}
export function workingTurn(directory: string, {
  events = [], roots = [{ id: 'head' }], children = {},
}: { events?: AgentTask[]; roots?: GroupSeed[]; children?: Record<string, GroupSeed[]> } = {}): Run {
  return async task => {
    events.push(task);
    if (task.step?.endsWith('_initial_groups')) {
      await callTool(task, 'write_groups', { groups: roots.map(group => ({ name: group.id, note: group.note, groups: [] })) });
    } else if (task.step?.endsWith('_outline')) {
      const { groups, todo } = layerInputs(task);
      for (const id of todo!) await submitDraft(task, directory, id, groups.find(group => group.id === id)?.hiddenInReference);
    } else if (task.step?.endsWith('_children')) {
      for (const { id } of layerInputs(task).groups) await submitSplit(task, directory, id, children[id] ?? []);
    } else if (task.step?.endsWith('_occlusion')) await submitDepth(task, directory);
    else throw new Error(`Unexpected fixture turn ${task.step}`);
    return fakeResult;
  };
}

export function runFixture(f: Pick<Awaited<ReturnType<typeof fixture>>, 'profile' | 'directory' | 'references'>,
  run: Run = workingTurn(f.directory), options: Partial<Parameters<typeof runSvgLayering>[0]> = {}) {
  return runSvgLayering({ ...f, groups: null, ...options }, mockAgents(run), fixtureEnvironment(f.directory));
}

export async function seedGeometry(directory: string, id: string, svg = shape(id), complete = true) {
  const path = artifactPath(directory, id, 'completion');
  await writeAtomic(path, svg);

  return path;
}

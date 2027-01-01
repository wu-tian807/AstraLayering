import { copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import sharp from 'sharp';
import { profile as character } from '../../part-layering/profile.ts';
import { profile as clothing } from '../../clothing-part-layering/profile.ts';
import { requireCurrentLayout } from '../../workflow/layout.ts';
import type { SectionInvocation } from '../../workflow/sections.ts';
import { acquireProductionLock } from '../../workflow/state.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { partStep } from '../agents/models.ts';
import { preflightAgentSteps } from '../agents/preflight.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { toolCatalog } from '../harness/tool-config.ts';
import { groupDepth, layerItem, partFiles, partSteps, stepNumber } from '../step-paths.js';
import { requireStepInputs, runSection } from '../step-section.ts';
import { safeTaskPath } from '../task-paths.ts';
import { GroupStore, normalizeGroups, walkGroups } from './groups.ts';
import { requireOutlines } from './outline.ts';
import { drawOutlineBatches } from './layer-scheduler.ts';
import type { PartProfile } from './profile.ts';

// Snapshot current drawing inputs under the source lock. A fresh task has no
// completed step or old session to invalidate, and no draft can leak into it.
async function snapshot(source: string, profile: PartProfile, targets: Set<string>) {
  const files = partFiles(profile.id);
  const inputs = [files.groups, files.reference];
  if (profile.id === clothing.id) inputs.push('simplified-subject.png');
  await requireStepInputs('--redraw', source, inputs);
  const release = await acquireProductionLock(source);
  try {
    const groups = JSON.parse(await readFile(await safeTaskPath(source, files.groups), 'utf8'));
    const entries = walkGroups(normalizeGroups(groups.groups));
    const known = new Set(entries.map(({ group }) => group.id));
    for (const id of targets) if (!known.has(id)) throw new Error('未登记的重绘部件：' + id);
    if (new Set([...targets].map(groupDepth)).size !== 1) throw new Error('一次 --redraw 只能指定同一深度的部件。');

    const root = await safeTaskPath(dirname(source), '.redraw', { allowMissing: true });
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, basename(source) + '-'));
    for (const file of inputs) await copyFile(await safeTaskPath(source, file), join(directory, file));
    // GroupStore infers todo from missing SVGs. Keep the full tree and all
    // other published shapes, including parents needed for bounds checks.
    for (const { group } of entries) {
      if (targets.has(group.id)) continue;
      for (const ext of ['svg', 'png']) {
        const file = join(files.parts, group.id + '.' + ext);
        const path = await safeTaskPath(source, file, { allowMissing: true });
        const output = join(directory, file);
        await mkdir(dirname(output), { recursive: true });
        await copyFile(path, output).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    }
    const standard = profile.id === character.id ? (await requireCurrentLayout(source))?.standard ?? false : undefined;
    return { directory, standard, inputs };
  } finally { await release(); }
}

export async function preparePartRedraw(section: string, ids: string[],
  { directory: source, options }: { directory: string; options: SectionInvocation }) {
  const profile = [character, clothing].find(profile => profile.id === section);
  if (!profile) throw new Error('--redraw 只适用于人物和衣服分件。');
  const { jobs, progress, signal } = options;
  const targets = new Set(ids);
  const { directory, standard, inputs } = await snapshot(source, profile, targets);
  progress?.('独立重绘目录：' + directory);
  const layerDirectory = join(directory, profile.id);
  const files = partFiles(profile.id), depth = groupDepth(ids[0]);
  const svg = (id: string) => files.parts + '/' + id + '.svg';
  const run = async () => {
    const store = await GroupStore.open(layerDirectory);
    const layer = walkGroups(store.snapshot().groups).filter(entry => entry.depth === depth);
    const scoped = layer.filter(({ group }) => targets.has(group.id));
    const parents = new Set(scoped.flatMap(({ parent }) => parent ? [svg(parent.id)] : []));
    const shapes = [...targets].map(svg);
    const reference = join(directory, files.reference);
    const { autoOrient: { width, height } } = await sharp(reference).metadata();
    const environment = loadWorkflowEnvironment();
    const normalization = { runsRoot: dirname(source), progress, signal, env: environment.env };
    toolCatalog(profile.toolsDirectory);
    await preflightAgentSteps(environment, [partStep(profile.id, 'outline')], normalization);
    const agents = new AgentDispatcher({ environment, progress, signal, agentConcurrency: jobs,
      cwd: layerDirectory, logDirectory: join(layerDirectory, 'agents'), imageNormalization: normalization });
    // This trial needs the selected parts' parents, not a completed split
    // for every other root. Publish just the selected outlines in its history.
    await runSection({ directory: layerDirectory, signal,
      steps: [{ number: stepNumber(partSteps.outline)!, id: partSteps.outline, occurrence: layerItem(depth),
        inputs: [...inputs, ...parents], outputs: shapes,
        optionalOutputs: [...targets].map(id => files.parts + '/' + id + '.png') }],
      validateSaved: () => requireOutlines(layerDirectory, scoped.map(({ group }) => group), { width, height }),
      async step() {
        return () => drawOutlineBatches({
          directory: layerDirectory, profile, canvas: { width, height }, reference, store, signal, progress,
        }, { depth, layer, scoped, agentConcurrency: jobs }, agents, environment, normalization);
      },
    });
    const paths = shapes.map(file => join(directory, file));
    return { summary: '重绘完成，原任务保持不变。\n' + paths.join('\n') };
  };
  return { directory, run, options: { ...options, standard, step: partSteps.outline, name: basename(directory), dir: dirname(directory) } };
}

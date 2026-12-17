import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import { zipSync } from 'fflate';
import { sectionIds } from '../../shared/workflow-graph.ts';
import { partFiles } from '../../shared/step-paths.js';
import { managedTask, stubHistoryReader } from '../../shared/tests/managed-task.ts';
import type { TaskRun } from '../state.ts';

export async function exportFixture(t: TestContext, drawing?: Uint8Array) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'live2d-export-test-'))), dir = join(base, 'runs'), name = 'case', root = join(dir, name);
  t.after(() => rm(base, { recursive: true, force: true }));
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#bcaeff' } }).png().toBuffer();
  const kra = Buffer.from(zipSync({ 'mergedimage.png': png }));
  const put = async (path: string, content: string | Uint8Array) => { const file = join(root, path); await mkdir(dirname(file), { recursive: true }); await writeFile(file, content); };
  await put('input/original.png', png);
  stubHistoryReader(t);
  const manager = await managedTask(root);
  const run: TaskRun = Object.assign(manager.state, { version: 2, jobs: 3, status: 'completed', from: 'part-layering', to: 'shadow', standard: true,
    createdAt: '2026-10-26T00:00:00Z', updatedAt: '2026-10-26T01:00:00Z', krita: '/machine-specific/krita',
    sections: Object.fromEntries(sectionIds.map(id => [id, { status: 'completed', updatedAt: '2026-10-26T01:00:00Z', summary: root }])) } as TaskRun);
  for (const section of ['part-layering', 'clothing-part-layering']) {
    const groups = [{ id: 'rear', kind: 'part', groups: [] }, { id: 'front', kind: 'part', groups: [] }];
    const plan = { version: 3, direction: 'back-to-front', sourceHash: 'original-inputs', layers: [
      { id: 'rear', level: 2, note: 'rear', check: { passed: true, note: 'checked' } },
      { id: 'front', levels: [{ level: 1, region: 'back' }, { level: 3, region: 'front' }], note: 'two slices',
        check: { passed: true, note: 'checked', regions: [{ level: 1, note: 'checked' }, { level: 3, note: 'checked' }] } },
    ] };
    const files = partFiles(section);
    await put(files.groups, JSON.stringify({ groups }));
    await put(files.occlusion, JSON.stringify(plan));
    await put(files.preview, '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path d="M0 0L8 8"/></svg>');
    await put(files.reference, png);
    for (const group of groups) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" viewBox="0 0 8 8"><g id="part-${group.id}" data-group-path="${group.id}"><path d="M1 1H7V7H1Z" fill="#aabbcc"/></g></svg>`;
      await put(files.parts + '/' + group.id + '.svg', svg);
    }
    await manager.seed(section, [files.reference, files.groups, files.occlusion, files.preview,
      ...groups.map(group => files.parts + '/' + group.id + '.svg')], 'step14_occlusion');
  }
  await put('base-character.kra', kra);
  await put('clothing.kra', kra);
  await put('character.kra', drawing ?? kra);
  await put('shadows.json', JSON.stringify({ version: 2, shadows: [] }));
  await manager.seed('raster-layering', ['base-character.kra']);
  await manager.seed('clothing-raster-layering', ['clothing.kra']);
  await manager.seed('character-assembly', ['character.kra']);
  await manager.seed('shadow', ['character.kra', 'shadows.json'], 'step01_mask');
  await put('workspace/raster-layering/step01/001/inspect.png', png);
  await put('agents/session/auth-settings.json', '{"env":{"SECRET":"must-not-export"}}');
  await put('workflow.log', 'verbose log');
  await put('orphan.png', png);
  return { manager, base, dir, root, name, run, put, png, kra, artHash: createHash('sha256').update(kra).digest('hex') };
}

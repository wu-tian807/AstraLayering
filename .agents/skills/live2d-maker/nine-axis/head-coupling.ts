import { ensureStepKra } from '../shared/kra/document.ts';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { headPhysicsStep, nineAxisArtifacts } from '../shared/nine-axis.ts';
import { validateHeadCouplingDocument, type HeadCouplingDocument, type HeadNineAxis } from '../shared/nine-axis-model.js';
import { writeAtomic } from '../shared/part/groups.ts';
import { toTaskPathReal } from '../shared/task-paths.ts';
import { readUpstream } from './continuation.ts';
import { headPhysicsFile } from './head-physics.ts';
import { modelDocument } from './source.ts';

export const headCouplingFile = (directory: string) => join(directory, 'coupling.json');

export async function readHeadCoupling(directory: string): Promise<HeadCouplingDocument | undefined> {
  let text: string;
  try { text = await readFile(headCouplingFile(directory), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch (error) { throw Error('coupling.json 不是有效的 JSON', { cause: error }); }
  return validateHeadCouplingDocument(parsed);
}

async function headCouplingSource(root: string, doc: HeadNineAxis, physicsDirectory: string, directory: string) {
  const document = modelDocument(root, doc);
  if (!doc.headRoll || !document) throw Error('头部联动需要已完成的头部 Z 轴模型及其 KRA 来源');
  await ensureStepKra({ stepDir: directory, upstreamKra: document, hasKritaTool: false });
  const physicsPath = headPhysicsFile(physicsDirectory);
  if (!(await stat(physicsPath).then(info => info.isFile(), () => false))) {
    throw Error(`头部联动需要先完成 ${headPhysicsStep} 的 physics.json`);
  }
  return {
    version: 1,
    upstreamModel: nineAxisArtifacts.headRollDeformers,
    upstreamPhysics: nineAxisArtifacts.headPhysics,
    sourceDocument: await toTaskPathReal(root, document),
  };
}

export async function seedHeadCoupling(directory: string, rollDirectory: string, physicsDirectory: string, root: string) {
  const { doc } = await readUpstream(rollDirectory);
  const source = await headCouplingSource(root, doc, physicsDirectory, directory);
  await writeAtomic(join(directory, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  return doc;
}

export async function finishHeadCoupling(directory: string, rollDirectory: string, physicsDirectory: string, root: string) {
  const { doc } = await readUpstream(rollDirectory);
  const expected = await headCouplingSource(root, doc, physicsDirectory, directory);
  const source = JSON.parse(await readFile(join(directory, 'source.json'), 'utf8'));
  if (!source || source.version !== expected.version || source.upstreamModel !== expected.upstreamModel ||
      source.upstreamPhysics !== expected.upstreamPhysics || source.sourceDocument !== expected.sourceDocument) {
    throw Error('头部联动的 source.json 缺少有效的上游模型、物理或 KRA 来源');
  }
  const coupling = await readHeadCoupling(directory);
  if (!coupling) throw Error('头部联动缺少 coupling.json，请先调用 edit_head_coupling 保存配置');
  return coupling;
}

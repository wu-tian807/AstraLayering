import { readFile, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { textResult } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { fileHash } from '../shared/part/preparation-cache.ts';
import { isPng, pngBytes } from '../shared/png.ts';
import type { ReferenceProcessingOptions } from '../shared/part/reference-normalization.ts';
import { taskRootOf } from '../shared/task-paths.ts';
import { partSteps } from '../shared/step-paths.js';
import type { AgentDispatcher } from '../shared/agents/dispatcher.ts';
import { fitReferenceSize, produce, writeJson } from './preparation-state.ts';
import { hasFile } from '../shared/step-section.ts';

type SubjectChoice = { version: 1; mode: 'single' | 'fuse' | 'blocked'; reason: string; originalHash: string };
const subjectChoicePath = (section: string) => join(section, partSteps.subject, 'selection.json');
const subjectImagePath = (section: string) => join(section, 'references', 'subject.png');

export async function readSubjectChoice(section: string): Promise<SubjectChoice | undefined> {
  try {
    const value: SubjectChoice = JSON.parse(await readFile(subjectChoicePath(section), 'utf8'));
    if (value?.version !== 1 || !['single', 'fuse', 'blocked'].includes(value.mode) || typeof value.reason !== 'string'
      || !/^[0-9a-f]{64}$/.test(value.originalHash)) throw new Error('已保存的主体判断无效。');
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

const subjectOutput = {
  type: 'object',
  properties: { block: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['block', 'reason'], additionalProperties: false,
};

async function publishSubject(input: string, output: string, options: ReferenceProcessingOptions) {
  options.signal?.throwIfAborted();
  const source = await pngBytes(input);
  const { bytes } = await fitReferenceSize(source, await sharp(source).metadata(), options);
  options.signal?.throwIfAborted();
  await produce(output, temporary => writeFile(temporary, bytes));
}

export async function prepareSubject(original: string, section: string, options: ReferenceProcessingOptions = {},
  agents?: Pick<AgentDispatcher, 'run'>): Promise<void> {
  const { signal } = options;
  const saved = await readSubjectChoice(section), originalHash = await fileHash(original);
  if (saved && saved.originalHash !== originalHash) throw new Error('原图与已保存的主体判断不一致，请使用新任务。');
  if (saved?.mode === 'blocked') throw new Error('输入阻断：' + saved.reason);
  const output = subjectImagePath(section);
  const pending = join(section, partSteps.subject, 'subject-input.png');
  if (saved && await hasFile(output)) {
    if (saved.mode === 'fuse') await rm(pending, { force: true });
    return;
  }

  async function save(mode: SubjectChoice['mode'], reason: string) {
    signal?.throwIfAborted();
    await writeJson(subjectChoicePath(section), { version: 1, mode, reason, originalHash } satisfies SubjectChoice);
  }
  async function publishFusion() {
    await publishSubject(pending, output, options);
    await rm(pending, { force: true });
  }
  if (saved?.mode === 'fuse' && await hasFile(pending)) return publishFusion();
  if (!agents || saved?.mode === 'single') {
    if (saved?.mode === 'fuse') throw new Error('此任务需要主体融合 agent。');
    if (!saved) await save('single', '调用方已提供单一主体参考');
    return publishSubject(original, output, options);
  }

  const knowledge = stepKnowledge('part-layering', partSteps.subject);
  const toolDirectory = fileURLToPath(new URL('./tools/', import.meta.url));
  let reuse = false;
  const result = await agents.run({
    step: 'part_subject_selection', name: '判断输入主体', outputDirectory: partSteps.subject, outputSchema: subjectOutput,
    prompt: knowledge.render('main', { input: original }, { taskRoot: taskRootOf(section) }),
    tools: knowledge.tools('main', [{
      ...toolDefinition('reuse_reference', toolDirectory),
      async execute(input, signal) {
        signal?.throwIfAborted();
        const reason = (input as { reason?: unknown } | null)?.reason;
        if (typeof reason !== 'string' || !reason.trim()) throw new Error('复用参考需要填写判断理由。');
        reuse = true;
        return textResult({ reuse: true });
      },
    }]),
  }, signal);
  signal?.throwIfAborted();
  const decision = JSON.parse(result.text);
  if (typeof decision?.block !== 'boolean' || typeof decision.reason !== 'string' || !decision.reason.trim()) {
    throw new Error('主体判断须交付 block 和原因。');
  }
  const reason: string = decision.reason;
  if (decision.block) {
    await save('blocked', reason);
    throw new Error('输入阻断：' + reason);
  }
  if (reuse) {
    if (result.images.length) throw new Error('主体参考只能选择复用或生图。');
    await save('single', reason);
    return publishSubject(original, output, options);
  }
  const image = result.images.at(-1);
  if (!image) throw new Error('多视图融合未交付 PNG。');
  const bytes = await readFile(image.savedPath);
  if (!isPng(bytes)) throw new Error('多视图融合的交付文件须为 PNG。');
  signal?.throwIfAborted();
  await produce(pending, temporary => writeFile(temporary, bytes));
  await save('fuse', reason);
  await publishFusion();
}

export async function subjectReference(section: string, original: string, options: ReferenceProcessingOptions = {}): Promise<string> {
  const image = subjectImagePath(section);
  const choice = await readSubjectChoice(section);
  if (choice?.mode === 'blocked') throw new Error('输入阻断：' + choice.reason);
  if (await hasFile(image)) return image;
  if (choice?.mode === 'fuse') throw new Error('主体参考图缺失，请恢复已交付文件。');
  // An older standard-reference step can still be unfinished when this file contract is introduced.
  await publishSubject(original, image, options);
  return image;
}

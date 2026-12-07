import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { checkedTurn, missingSubmit } from '../shared/harness/checked-turn.ts';
import { textResult } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { fileHash } from '../shared/part/preparation-cache.ts';
import { isPng } from '../shared/png.ts';
import { taskRootOf } from '../shared/task-paths.ts';
import { partSteps } from '../shared/step-paths.js';
import type { AgentDispatcher } from '../shared/agents/dispatcher.ts';
import { produce, reuseReference, writeJson } from './preparation-state.ts';
import { hasFile } from '../shared/step-section.ts';

const coordinates = ['left', 'top', 'right', 'bottom'] as const;
type SubjectBox = Record<typeof coordinates[number], number>;
type SubjectJudgment = { mode: 'single' | 'blocked'; box: null; reason: string }
  | { mode: 'fuse'; box: SubjectBox; reason: string };
type SubjectChoice = SubjectJudgment & { version: 1; originalHash: string };

function validJudgment(value: SubjectJudgment): boolean {
  if (!value || typeof value.reason !== 'string' || !value.reason.trim()) return false;
  if (value.mode === 'single' || value.mode === 'blocked') return value.box === null;
  if (value.mode !== 'fuse' || !value.box) return false;
  const box = value.box;
  return coordinates.every(key => Number.isInteger(box[key]) && box[key] >= 0 && box[key] <= 1000)
    && box.left < box.right && box.top < box.bottom;
}

const subjectRoot = (section: string) => join(section, partSteps.subject);
const subjectChoicePath = (section: string) => join(subjectRoot(section), 'selection.json');
const subjectImagePath = (section: string) => join(section, 'references', 'subject.png');

export async function readSubjectChoice(section: string): Promise<SubjectChoice | undefined> {
  try {
    const value: SubjectChoice = JSON.parse(await readFile(subjectChoicePath(section), 'utf8'));
    if (!validJudgment(value) || value.version !== 1 || !/^[0-9a-f]{64}$/.test(value.originalHash)) throw new Error('已保存的主体选择无效。');
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

async function crop(original: string, box: SubjectBox, output: string): Promise<void> {
  const { width, height } = (await sharp(original).metadata()).autoOrient;
  const left = Math.floor(width * box.left / 1000), top = Math.floor(height * box.top / 1000);
  await produce(output, async path => {
    await sharp(original).autoOrient().extract({ left, top,
      width: Math.ceil(width * box.right / 1000) - left, height: Math.ceil(height * box.bottom / 1000) - top })
      .keepIccProfile().png().toFile(path);
  });
}

export async function prepareSubject(original: string, section: string, signal?: AbortSignal,
  agents?: Pick<AgentDispatcher, 'run'>): Promise<void> {
  let choice = await readSubjectChoice(section);
  const originalHash = await fileHash(original);
  if (choice && choice.originalHash !== originalHash) throw new Error('原图与已保存的主体选择不一致，请使用新任务。');
  if (choice?.mode === 'blocked') throw new Error('输入阻断：' + choice.reason);
  const output = subjectImagePath(section);
  if (choice && await hasFile(output)) return;
  if (choice?.mode === 'single') {
    await reuseReference(original, output, false, signal);
    return;
  }

  async function saveChoice(judgment: SubjectJudgment) {
    signal?.throwIfAborted();
    const record: SubjectChoice = { ...judgment, version: 1, originalHash };
    await writeJson(subjectChoicePath(section), record);
    choice = record;
  }
  if (!agents) {
    if (choice) throw new Error('此任务需要主体融合 agent。');
    await reuseReference(original, output, false, signal);
    await saveChoice({ mode: 'single', reason: '调用方已提供单一主体参考', box: null });
    return;
  }

  const knowledge = stepKnowledge('part-layering', partSteps.subject);
  const toolDirectory = fileURLToPath(new URL('./tools/', import.meta.url));
  const selectedViews = join(subjectRoot(section), 'selected-views.png');
  let submitting = false, selectedForGeneration = false;
  async function submit(judgment: SubjectJudgment, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (submitting) throw new Error('本轮已在提交主体判断。');
    submitting = true;
    try {
      // Once submitted, the box remains tied to the same original across retries.
      if (choice && (choice.mode !== 'fuse' || judgment.mode !== 'fuse')) throw new Error('本轮已有主体判断。');
      const selection = choice ?? judgment;
      if (selection.mode === 'fuse' && (!choice || !await hasFile(selectedViews))) {
        await crop(original, selection.box, selectedViews);
      }
      if (selection.mode === 'single') await reuseReference(original, output, false, signal);
      if (!choice) await saveChoice(selection);
      if (selection.mode === 'fuse') selectedForGeneration = true;
      return textResult({ mode: selection.mode, box: selection.box, reason: selection.reason,
        ...(selection.mode === 'fuse' ? { reference: selectedViews } : {}) });
    } finally { submitting = false; }
  }
  const result = await checkedTurn({ agents, signal, task: {
    step: 'part_subject_selection', name: '判断输入主体', outputDirectory: partSteps.subject,
    prompt: knowledge.render('main', { input: original }, { taskRoot: taskRootOf(section) }),
    tools: knowledge.tools('main', [
      {
        ...toolDefinition('reuse_reference', toolDirectory),
        async execute(input, signal) {
          const reason = (input as { reason?: unknown } | null)?.reason;
          if (typeof reason !== 'string' || !reason.trim()) throw new Error('复用参考需要填写判断理由。');
          return submit({ mode: 'single', reason, box: null }, signal);
        },
      }, {
        ...toolDefinition('select_subject', toolDirectory),
        async execute(input, signal) {
          const value = input as SubjectJudgment;
          if (!value || value.mode === 'single' || !validJudgment(value)) throw new Error('主体选择结果或选区坐标无效。');
          return submit(value, signal);
        },
      },
    ]),
  }, check: async ({ images }) => {
    if (!choice) {
      if (images.length) throw new Error('请先提交主体判断，再按判断结果调用生图。');
      throw missingSubmit('select_subject / reuse_reference', '请提交本轮的主体判断');
    }
    if (choice.mode === 'fuse') {
      if (!selectedForGeneration) throw new Error('请先通过框选工具取得融合参考图。');
      if (images.length !== 1) throw new Error('多视图融合须交付一张 PNG。');
      const bytes = await readFile(images[0].savedPath);
      if (!isPng(bytes)) throw new Error('多视图融合须交付一张 PNG。');
      signal?.throwIfAborted();
      await produce(output, temporary => writeFile(temporary, bytes));
    } else if (images.length) {
      throw new Error('只有多视图融合可以交付生成图。');
    }
    return choice;
  } });
  if (result.mode === 'blocked') throw new Error('输入阻断：' + result.reason);
}

export async function subjectReference(section: string, original: string, signal?: AbortSignal): Promise<string> {
  const image = subjectImagePath(section);
  if (await hasFile(image)) return image;
  const choice = await readSubjectChoice(section);
  if (choice?.mode === 'blocked') throw new Error('输入阻断：' + choice.reason);
  if (choice?.mode === 'fuse') throw new Error('主体参考图缺失，请恢复已交付文件。');
  // An older standard-reference step can still be unfinished when this file contract is introduced.
  await reuseReference(original, image, false, signal);
  return image;
}

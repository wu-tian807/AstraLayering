import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { checkedTurn, missingSubmit } from '../shared/harness/checked-turn.ts';
import { textResult } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { fileHash } from '../shared/part/preparation-cache.ts';
import { taskRootOf } from '../shared/task-paths.ts';
import { partSteps } from '../shared/step-paths.js';
import type { AgentDispatcher } from '../shared/agents/dispatcher.ts';
import { produce, writeJson } from './preparation-state.ts';
import { hasFile } from '../shared/step-section.ts';

const coordinates = ['left', 'top', 'right', 'bottom'] as const;
type SubjectBox = Record<typeof coordinates[number], number>;
export type SubjectJudgment = { mode: 'single' | 'fuse' | 'blocked'; box: SubjectBox | null; reason: string };
type SubjectChoice = SubjectJudgment & { version: 1; originalHash: string };
export type SubjectFusion = (source: string, output: string, section: string, signal?: AbortSignal) => Promise<void>;

function validJudgment(value: SubjectJudgment): boolean {
  if (!value || typeof value.reason !== 'string' || !value.reason.trim()) return false;
  const box = value.box;
  if (value.mode === 'single' || value.mode === 'blocked') return box === null;
  return value.mode === 'fuse' && !!box
    && coordinates.every(key => Number.isInteger(box[key]) && box[key] >= 0 && box[key] <= 1000)
    && box.left < box.right && box.top < box.bottom;
}

export async function judgeSubject(agents: Pick<AgentDispatcher, 'run'>, original: string, section: string, signal?: AbortSignal): Promise<SubjectJudgment> {
  const knowledge = stepKnowledge('part-layering', partSteps.subject);
  const tools = fileURLToPath(new URL('./tools/', import.meta.url));
  let submitted: SubjectJudgment | undefined;
  return checkedTurn({ agents, signal, task: {
    step: 'part_subject_selection', name: '选择制作主体', imageGeneration: false,
    outputDirectory: partSteps.subject,
    prompt: knowledge.render('main', { input: original }, { taskRoot: taskRootOf(section) }),
    tools: knowledge.tools('main', [
      {
        ...toolDefinition('reuse_reference', tools),
        async execute(input, signal) {
          signal?.throwIfAborted();
          const reason = (input as { reason?: unknown } | null)?.reason;
          if (typeof reason !== 'string' || !reason.trim()) throw new Error('复用参考需要填写判断理由。');
          return submit({ mode: 'single', reason, box: null });
        },
      }, {
        ...toolDefinition('select_subject', tools),
        async execute(input, signal) {
          signal?.throwIfAborted();
          const value = input as SubjectJudgment;
          if (!value || value.mode === 'single' || !validJudgment(value)) throw new Error('主体选择结果或选区坐标无效。');
          return submit({ mode: value.mode, reason: value.reason, box: value.box });
        },
      },
    ]),
  }, check: () => {
    if (!submitted) throw missingSubmit('select_subject / reuse_reference', '请提交本轮的主体判断');
    return submitted;
  } });
  function submit(decision: SubjectJudgment) {
    if (submitted) throw new Error('本轮已经提交主体判断。');
    submitted = decision;
    return textResult(decision);
  }
}

const subjectRoot = (section: string) => join(section, partSteps.subject);
export const subjectChoicePath = (section: string) => join(subjectRoot(section), 'selection.json');
export const subjectImagePath = (section: string) => join(subjectRoot(section), 'subject.png');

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

export async function prepareSubject(section: string, original: string,
  judge: (original: string, directory: string, signal?: AbortSignal) => Promise<SubjectJudgment>,
  fuse?: SubjectFusion, signal?: AbortSignal): Promise<void> {
  let choice = await readSubjectChoice(section);
  const originalHash = await fileHash(original);
  if (!choice) {
    const result = await judge(original, section, signal);
    if (!validJudgment(result)) throw new Error('主体选择结果无效。');
    signal?.throwIfAborted();
    choice = { ...result, version: 1, originalHash };
    await writeJson(subjectChoicePath(section), choice);
  }
  if (choice.originalHash !== originalHash) throw new Error('原图与已保存的主体选择不一致，请使用新任务。');
  if (choice.mode === 'blocked') throw new Error('输入阻断：' + choice.reason);
  const output = subjectImagePath(section);
  if (!choice.box || await hasFile(output)) return;
  if (!fuse) throw new Error('主体选择需要配置多视图融合的生图步骤。');
  const source = join(subjectRoot(section), 'selected-views.png');
  if (!await hasFile(source)) await crop(original, choice.box, source);
  signal?.throwIfAborted();
  await fuse(source, output, section, signal);
}

export async function selectedSubjectImage(section: string, original: string): Promise<string> {
  const choice = await readSubjectChoice(section);
  if (!choice) return original; // A saved step04 may still be bound to its original input.
  if (choice.originalHash !== await fileHash(original)) throw new Error('原图与已保存的主体选择不一致，请使用新任务。');
  if (choice.mode === 'blocked') throw new Error('输入阻断：' + choice.reason);
  if (!choice.box) return original;
  const image = subjectImagePath(section);
  if (!await hasFile(image)) throw new Error('主体参考图缺失，请恢复已交付文件。');
  return image;
}

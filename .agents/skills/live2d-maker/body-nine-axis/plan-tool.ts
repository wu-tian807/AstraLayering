import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kraContents } from '../shadow/delivery.ts';
import { bodyNineAxisArtifacts } from '../shared/body-nine-axis.ts';
import { assertRegularKraFile } from '../shared/kra-paths.ts';
import { validateBodyNineAxis } from '../shared/body-nine-axis-model.js';
import { bodyRigBindings, validateBodyYPose } from './solver/index.js';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { bitmapPreview } from '../shared/tools/view_bitmap/index.ts';
import { writeAtomic } from '../shared/part/groups.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { readBodyRig } from './rig-tool.ts';
import { readBodyYState } from './y-tool.ts';

export const BODY_DEFORMATION_STYLES = ['c_sway', 's_curve', 'upright'] as const;
export const BODY_BINDING_MODES = ['forward', 'reverse'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  values.some(item => item === value);

export function validateBodyPlan(input: unknown) {
  if (!isRecord(input) || input.version !== 1 || Object.keys(input).length !== 4) {
    throw Error('plan.json 须为 version 1，包含 deformationStyle、binding 与 reason');
  }
  const { deformationStyle, binding, reason } = input;
  if (!isOneOf(BODY_DEFORMATION_STYLES, deformationStyle)) throw Error('deformationStyle 须为 c_sway、s_curve 或 upright');
  if (!isRecord(binding) || Object.keys(binding).length !== 2 ||
      !isOneOf(BODY_BINDING_MODES, binding.x) || !isOneOf(BODY_BINDING_MODES, binding.z)) {
    throw Error('binding 须包含 x 和 z，每项须为 forward 或 reverse');
  }
  if (typeof reason !== 'string' || !reason.trim()) throw Error('reason 须为非空说明');
  return { version: 1 as const, deformationStyle, binding: { x: binding.x, z: binding.z }, reason: reason.trim() };
}

async function optionalText(path: string) {
  try { return await readFile(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function readBodyPlan(directory: string) {
  const text = await optionalText(join(directory, 'plan.json'));
  if (text === undefined) return;
  let plan: unknown;
  try { plan = JSON.parse(text); }
  catch (error) { throw Error('plan.json 不是有效的 JSON', { cause: error }); }
  return validateBodyPlan(plan);
}

export async function verifyBodyPlanDelivery(directory: string) {
  if (!await readBodyPlan(directory)) throw Error('身体方案缺少 plan.json，请先调用 plan_body_nine_axis 保存方案');
}

async function sourceImage(taskRoot: string) {
  const path = fromTaskPath(taskRoot, bodyNineAxisArtifacts.preparationSource);
  let source: unknown;
  try { source = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { throw Error('无法读取 Step01 的 source.json，无法定位完整角色合成图', { cause: error }); }
  if (!isRecord(source)) {
    throw Error('Step01 的 source.json 无效，无法定位完整角色合成图');
  }
  const sourceColor = typeof source.sourceColor === 'string' && source.sourceColor.trim() ? source.sourceColor.trim() : undefined;
  const sourceDocument = typeof source.document === 'string' && source.document.trim() ? source.document.trim() : undefined;
  if (!sourceColor && !sourceDocument) {
    throw Error('Step01 的 source.json 缺少 sourceColor 与 document，无法定位完整角色合成图');
  }
  try {
    if (sourceColor) {
      const [root, image] = await Promise.all([realpath(taskRoot), realpath(fromTaskPath(taskRoot, sourceColor))]);
      if (isAbsolute(toTaskPath(root, image))) throw Error('sourceColor 必须指向任务目录内的文件');
      return await readFile(image);
    }
    const documentPath = fromTaskPath(taskRoot, sourceDocument!);
    await assertRegularKraFile(documentPath, taskRoot);
    return Buffer.from(kraContents(await readFile(documentPath)).merged);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw Error('无法读取任务目录内的完整角色合成图：' + detail, { cause: error });
  }
}

async function rigSummary(taskRoot: string) {
  const bodyYDir = dirname(fromTaskPath(taskRoot, bodyNineAxisArtifacts.bodyYRig));
  const [rig, yState] = await Promise.all([readBodyRig(bodyYDir), readBodyYState(bodyYDir)]);
  if (!rig) throw Error('缺少 Step02 的 rig.json，无法读取身体骨架');
  const mergedRig = yState ? { ...rig, assignments: { ...rig.assignments, ...yState.assignments } } : rig;
  const model = await optionalText(fromTaskPath(taskRoot, bodyNineAxisArtifacts.bodyYDeformers));
  const bindings = model === undefined ? mergedRig.assignments ?? {} : bodyRigBindings(validateBodyNineAxis(JSON.parse(model)), mergedRig);
  const regions = [...new Set(Object.values(bindings).flatMap(binding => binding ? [binding.region] : []))].sort();
  const solveY = yState?.solveY ?? rig.solveY;
  const footLock = (direction: 'down' | 'up') => {
    const pose = solveY?.[direction];
    return pose ? validateBodyYPose(pose, rig.framing).footLock : null;
  };
  return { framing: rig.framing, footLock: { down: footLock('down'), up: footLock('up') }, regions };
}

export function createBodyPlanTool(taskRoot: string): FunctionTool {
  const planPath = fromTaskPath(taskRoot, bodyNineAxisArtifacts.bodyPlan);
  const directory = dirname(planPath);
  return {
    ...toolDefinition('plan_body_nine_axis', fileURLToPath(new URL('./tools/', import.meta.url))),
    async execute(args, signal) {
      if (!isRecord(args)) throw Error('参数须为对象');
      const viewFields = ['crop', 'scale'], submitFields = ['deformationStyle', 'binding', 'reason'];
      if (Object.keys(args).some(key => !viewFields.includes(key) && !submitFields.includes(key))) throw Error('未知的身体方案参数');
      signal.throwIfAborted();
      if (submitFields.some(key => Object.hasOwn(args, key))) {
        if (viewFields.some(key => Object.hasOwn(args, key))) throw Error('查看参数 crop、scale 与提交参数不可混用');
        const plan = validateBodyPlan({ version: 1, deformationStyle: args.deformationStyle, binding: args.binding, reason: args.reason });
        await writeAtomic(planPath, JSON.stringify(plan, null, 2) + '\n');
        return textResult({ saved: true, plan });
      }

      const scale = args.scale === undefined ? 1 : args.scale;
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < .25 || scale > 8) throw Error('scale 须为 0.25 至 8');
      const [bytes, rig, plan] = await Promise.all([sourceImage(taskRoot), rigSummary(taskRoot), readBodyPlan(directory)]);
      if (!bytes.length) throw Error('完整角色合成图为空，无法读取 PNG');
      const { data, width, height, crop } = await bitmapPreview(bytes, args.crop, scale, signal, 'png');
      return { success: true, contentItems: [
        { type: 'inputText', text: JSON.stringify({ image: { width, height, crop, scale }, rig, plan: plan ?? null }) },
        { type: 'inputImage', imageUrl: `data:image/png;base64,${data.toString('base64')}` },
      ] };
    },
  };
}

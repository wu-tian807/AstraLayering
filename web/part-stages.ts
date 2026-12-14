import { clothingPreparationStep, partSteps, standardReferenceSteps } from '../.agents/skills/live2d-maker/shared/step-paths.js';
import type { StepStatus } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { executionStatus, aggregateStatus, type ExecutionStatus } from './execution-state.js';
import { throttled, type AgentCall } from './agent-progress.ts';

type Status = ExecutionStatus;
const stepPhases: Record<string, string> = {
  part_subject_selection: 'subject', part_pose_judgment: 'standard', part_standardize: 'standard', part_reference_judgment: 'simplified',
  part_simplify: 'simplified', part_base_subject: 'base', clothing_preparation: 'clothing',
  part_initial_groups: 'initial', clothing_initial_groups: 'initial',
  part_occlusion: 'occlusion', clothing_occlusion: 'occlusion',
};
const namePhases: Record<string, string> = {
  '多视图融合': 'subject', '姿态判断': 'standard', '标准姿态': 'standard', '参考判断': 'simplified', '参考判断与简化': 'simplified', '简化图片': 'simplified',
  '素体换装': 'base', '纯衣服参考准备': 'clothing', '首次分组识别': 'initial', '最终遮挡层级规划': 'occlusion',
};

// When the failed request is known, other open markers belong to interrupted work.
export function partStepStatus(marker: StepStatus, active: boolean, failed: boolean,
  call: AgentCall | undefined, hasProducts: boolean, local = false): Status {
  if (marker !== 'running' || !active || call?.failed) return executionStatus(marker, { failed: failed || call?.failed });
  if (call && !call.finished) return throttled(call) ? 'throttled' : 'running';
  if (local) return 'running';
  return hasProducts ? 'available' : 'pending';
}

export async function partStages(section: string, latest: AgentCall | undefined, active: boolean,
  step: (id: string) => Promise<StepStatus>, failed: boolean, files: Set<string>, layers: Status) {
  const states: Record<string, Status> = {}, messages: Record<string, string> = {};
  const present = (path: string) => files.has(`${section}/${path}`);
  const currentPhase = latest && (stepPhases[latest.step] ?? namePhases[latest.name]);
  const stage = async (phase: string, id: string, hasProducts: boolean) => {
    const call = currentPhase === phase ? latest : undefined;
    // These steps run locally without an agent request. Merge follows the entire tree.
    const local = id === partSteps.passthrough || id === partSteps.merge && layers === 'done';
    const status = partStepStatus(await step(id), active, failed, call, hasProducts, local);
    if (call && status === 'failed') messages[phase] = '调用失败，请查看运行记录：' + call.name;
    if (call && (status === 'running' || status === 'throttled')) {
      messages[phase] = status === 'throttled' ? call.retryError! : call.name;
      if (['subject', 'standard', 'simplified', 'base', 'clothing'].includes(phase)) messages.preparation = messages[phase];
    }
    return status;
  };
  states.initial = await stage('initial', partSteps.initial, present(`${partSteps.initial}/groups.json`) || present('groups.json'));
  if (section === 'part-layering') {
    let standardBranch = partSteps.standard as typeof standardReferenceSteps[number];
    for (const id of standardReferenceSteps) {
      const marker = await step(id);
      if (marker === 'running' || marker === 'completed') { standardBranch = id; break; }
    }
    const subjectStatus = await step(partSteps.subject);
    if (subjectStatus !== 'absent' || !present('references/standard.png') && await step(standardBranch) === 'absent') {
      states.subject = await stage('subject', partSteps.subject, present(partSteps.subject + '/selection.json'));
    }
    states.standard = await stage('standard', standardBranch, present('references/standard.png'));
    states.simplified = await stage('simplified', partSteps.simplified, present('references/simplified-subject.png'));
    states.base = await stage('base', partSteps.base, present('references/base-subject.png'));
  } else {
    states.clothing = await stage('clothing', clothingPreparationStep, present('references/clothing.png'));
  }
  states.merge = await stage('merge', partSteps.merge, present('preview.svg') || present('preview.draft.svg'));
  states.occlusion = await stage('occlusion', partSteps.occlusion, present('occlusion.json')
    || present(`${partSteps.occlusion}/preview.svg`) || present(`${partSteps.occlusion}/workspace/candidate.svg`));
  states.preparation = section === 'part-layering'
    ? aggregateStatus(['subject', 'standard', 'simplified', 'base'].flatMap(phase => states[phase] ? [states[phase]] : [])) : states.clothing;
  return { states, messages };
}

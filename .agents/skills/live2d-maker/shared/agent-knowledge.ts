import { stepKnowledge, type KnowledgeRole } from './knowledge.ts';
import type { AgentStep } from './agents/models.ts';

// Identity only: capabilities live in the selected knowledge's agent.json.
const part = (section: string) => ({
  initial_groups: { section, step: 'step08_initial' },
  outline: { section, step: 'step09_outline' },
  outline_review: { section, step: 'step09_outline', role: 'review' as const },
  outline_repair: { section, step: 'step09_outline', role: 'repair' as const },
  reduce: { section, step: 'step10_reduce' },
  completion: { section, step: 'step11_completion' },
  completion_boundary_review: { section, step: 'step11_completion/boundary-review' },
  children: { section, step: 'step12_children' },
  occlusion: { section, step: 'step14_occlusion' },
});
const raster = (section: string) => ({
  step01: { section, step: 'step01' },
  step01_review: { section, step: 'step01', role: 'review' as const },
  step01_repair: { section, step: 'step01', role: 'repair' as const },
  step02: { section, step: 'step02' },
});
const prefixed = <P extends string, T extends object>(prefix: P, entries: T) =>
  Object.fromEntries(Object.entries(entries).map(([key, value]) => [prefix + key, value])) as
    { [K in keyof T as `${P}${K & string}`]: T[K] };
const agents: Record<AgentStep, { section: string; step: string; role?: KnowledgeRole }> = {
  ...prefixed('part_', part('part-layering')),
  part_layer_groups: { section: 'part-layering', step: 'step08_layer_groups' },
  part_svg_layer: { section: 'part-layering', step: 'step09_svg_layer' },
  ...prefixed('clothing_', part('clothing-part-layering')),
  ...prefixed('raster_', raster('raster-layering')),
  ...prefixed('clothing_raster_', raster('clothing-raster-layering')),
  part_subject_selection: { section: 'part-layering', step: 'step03_subject' },
  part_standardize: { section: 'part-layering', step: 'step04_standard' },
  part_simplify: { section: 'part-layering', step: 'step05_simplified' },
  part_base_subject: { section: 'part-layering', step: 'step06_base' },
  clothing_preparation: { section: 'clothing-part-layering', step: 'step01_preparation' },
  raster_step03: { section: 'raster-layering', step: 'step03' },
  assembly: { section: 'character-assembly', step: 'step01' },
  shadow_mask: { section: 'shadow', step: 'step01_mask' },
  shadow_maps: { section: 'shadow', step: 'step01_normal-depth' },
  nine_axis_view_frames: { section: 'nine-axis', step: 'step03_frames' },
  nine_axis_outline: { section: 'nine-axis', step: 'step04_outline' },
  nine_axis_head: { section: 'nine-axis', step: 'step04_angles' },
  nine_axis_head_y: { section: 'nine-axis', step: 'step04_angles' },
  nine_axis_head_down: { section: 'nine-axis', step: 'step04_angles' },
  nine_axis_frames: { section: 'nine-axis', step: 'step05_frames' },
  nine_axis_head_xy: { section: 'nine-axis', step: 'step06_angle-xy' },
  nine_axis_head_jaw: { section: 'nine-axis', step: 'step07_jaw-line' },
  nine_axis_head_hair: { section: 'nine-axis', step: 'step08_hair' },
  nine_axis_head_accessories: { section: 'nine-axis', step: 'step09_head-accessories' },
  nine_axis_head_pitch: { section: 'nine-axis', step: 'step10_head-pitch' },
  nine_axis_head_corners: { section: 'nine-axis', step: 'step11_head-angle-xy' },
  nine_axis_head_physics: { section: 'nine-axis', step: 'step13_head-physics' },
  nine_axis_head_coupling: { section: 'nine-axis', step: 'step14_head-coupling' },
  body_nine_axis_y: { section: 'body-nine-axis', step: 'step02_body-y' },
  body_nine_axis_plan: { section: 'body-nine-axis', step: 'step03_body-plan' },
  body_nine_axis_x: { section: 'body-nine-axis', step: 'step04_body-x' },
  body_nine_axis_z: { section: 'body-nine-axis', step: 'step05_body-z' },
  body_nine_axis_lean: { section: 'body-nine-axis', step: 'step06_body-lean' },
};

export function agentImageGeneration(step: AgentStep, directory?:string): boolean {
  const agent = agents[step];
  if (!agent) throw new Error(`未登记 agent 的先验知识：${step}`);
  return stepKnowledge(agent.section, agent.step, directory).imageGeneration(agent.role ?? 'main');
}

export function agentWorkflowStep(step: AgentStep): string {
  return agents[step].step;
}

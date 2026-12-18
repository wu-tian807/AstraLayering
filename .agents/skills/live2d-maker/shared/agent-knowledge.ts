import { headPhysicsStep, headJawStep } from './nine-axis.ts';
import { bodyVtubeStep, bodyTurnStep, bodyVerticalStep, bodyTiltStep, bodyZposStep, bodyXposStep, bodyPhysicsStep, bodyShadingStep } from './body-nine-axis.ts';
import { stepKnowledge, type KnowledgeRole } from './knowledge.ts';
import type { AgentStep } from './agents/models.ts';

// Identity only: capabilities live in the selected knowledge's agent.json.
const part = (section: string) => ({
  initial_groups: { section, step: 'step08_initial' },
  outline: { section, step: 'step09_outline' },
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
  nine_axis_view_frames: { section: 'nine-axis', step: 'step02_frames' },
  nine_axis_head: { section: 'nine-axis', step: 'step03_angles' },
  nine_axis_head_jaw: { section: 'nine-axis', step: headJawStep },
  nine_axis_head_hair: { section: 'nine-axis', step: 'step04_hair' },
  nine_axis_head_accessories: { section: 'nine-axis', step: 'step05_head-accessories' },
  nine_axis_head_physics: { section: 'nine-axis', step: headPhysicsStep },
  body_nine_axis_turn: { section: 'body-nine-axis', step: bodyTurnStep },
  body_nine_axis_vertical: { section: 'body-nine-axis', step: bodyVerticalStep },
  body_nine_axis_tilt: { section: 'body-nine-axis', step: bodyTiltStep },
  body_nine_axis_zpos: { section: 'body-nine-axis', step: bodyZposStep },
  body_nine_axis_xpos: { section: 'body-nine-axis', step: bodyXposStep },
  body_nine_axis_shading: { section: 'body-nine-axis', step: bodyShadingStep },
  body_nine_axis_vtube: { section: 'body-nine-axis', step: bodyVtubeStep },
  body_nine_axis_physics: { section: 'body-nine-axis', step: bodyPhysicsStep },
  facial_rig_artwork: { section: 'facial-rig', step: 'step01_artwork' },
  facial_rig_clean_overlays: { section: 'facial-rig', step: 'step02_clean-overlays' },
  facial_rig_mouth: { section: 'facial-rig', step: 'step03_mouth' },
  facial_rig_brows: { section: 'facial-rig', step: 'step04_brows' },
  facial_rig_eye_detail: { section: 'facial-rig', step: 'step05_eye-detail' },
  facial_rig_eyes: { section: 'facial-rig', step: 'step06_eyes' },
  facial_rig_eye_physics: { section: 'facial-rig', step: 'step07_eye-physics' },
  facial_rig_vtube: { section: 'facial-rig', step: 'step08_facial-vtube' },
  facial_rig_expressions: { section: 'facial-rig', step: 'step09_expressions' },
  default_motion_plan: { section: 'default-motion', step: 'step01_plan' },
  default_motion_active_idle: { section: 'default-motion', step: 'step02_active-idle' },
};

export function agentImageGeneration(step: AgentStep, directory?:string): boolean {
  const agent = agents[step];
  if (!agent) throw new Error(`未登记 agent 的先验知识：${step}`);
  return stepKnowledge(agent.section, agent.step, directory).imageGeneration(agent.role ?? 'main');
}

export function agentWorkflowStep(step: AgentStep): string {
  return agents[step].step;
}

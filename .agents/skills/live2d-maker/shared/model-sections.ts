import type { PromptRound } from './prompt-rounds.ts';
import { headPlan } from '../nine-axis/rounds.ts';
import type { SectionInvocation } from '../workflow/sections.ts';
import type { WorkflowEnvironment } from './harness/environment.ts';
import { headModelSteps, headPhysicsStep, nineAxisSteps } from './nine-axis.ts';
import { bodyModels } from '../body-nine-axis/physics-stage.ts';
import { facialRigSteps } from './facial-rig.ts';
import { defaultMotionSteps } from './default-motion.ts';
import { bodyDeliveries, facialDeliveries, motionDeliveries, nativeHeadStep, nineAxisDeliveries } from './model-deliveries.ts';

export type ModelRound = PromptRound & { title?: string };

type ModelSection = {
  name: string;
  steps: readonly string[];
  resolveRounds?(step: string, rounds: PromptRound[]): ModelRound[];
  output: string;
  deliveries(root: string, step: string): Promise<string[]>;
  load(): Promise<{ help: string; runWorkflow(options: SectionInvocation): Promise<string> }>;
  video?: {
    step: string;
    selected(options: SectionInvocation): Promise<boolean>;
    check(directory: string, environment: WorkflowEnvironment, retry?: 'step' | 'task'): Promise<void>;
  };
  noKritaSteps?: readonly string[];
  intermediateSteps?: readonly string[];
  hasSnapshot?(root: string, step: string): Promise<boolean>;
  // Older head-only tasks prove completion via numbered commits and the physics table.
  historyOutput?: string;
};

function defineModelSections<Id extends string>(sections: Record<Id, ModelSection>) {
  return sections;
}

// This registry defines what each model section does, independently of scheduling.
// Keep runners lazy so reading the graph never starts the workflow runtime.
export const modelSections = defineModelSections({
  'nine-axis': {
    name: '头部九轴', steps: nineAxisSteps, resolveRounds: headPlan, output: 'deformers.json', historyOutput: 'physics.json',
    deliveries: nineAxisDeliveries, load: () => import('../nine-axis/run.ts'),
    hasSnapshot: nativeHeadStep, intermediateSteps: headModelSteps.slice(1, -1).reverse(),
    noKritaSteps: ['step01_video', headPhysicsStep],
    video: {
      step: 'step01_video',
      selected: async options => (await import('../nine-axis/run.ts')).selectsNineAxisVideo(options),
      check: async (...args) => (await import('../nine-axis/video-inputs.ts')).preflightTurnVideo(...args),
    },
  },
  'body-nine-axis': {
    name: '身体九轴', steps: bodyModels.ids, output: 'vtube.json',
    deliveries: bodyDeliveries, load: () => import('../body-nine-axis/run.ts'),
  },
  'facial-rig': {
    name: '五官绑定', steps: facialRigSteps, output: 'expressions.json',
    deliveries: facialDeliveries, load: () => import('../facial-rig/run.ts'),
  },
  'default-motion': {
    name: '默认动画与有源物理', steps: defaultMotionSteps, output: 'motions.json',
    deliveries: motionDeliveries, load: () => import('../default-motion/run.ts'),
  },
});

export type ModelSectionId = keyof typeof modelSections;
export const modelSectionIds = Object.keys(modelSections) as ModelSectionId[];
export const isModelSection = (id: string): id is ModelSectionId => Object.hasOwn(modelSections, id);

export const sectionVideo = (id: string) => isModelSection(id) ? modelSections[id].video : undefined;

export const modelSectionViews = modelSectionIds.map(id => {
  const { name, steps, output } = modelSections[id];
  return { id, name, steps, output };
});

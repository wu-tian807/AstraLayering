import { existsSync } from 'node:fs';
import { resolveInput } from '../shared/paths.ts';
import { checkKnowledge, defaultKnowledgeDirectory } from '../shared/knowledge.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { preflightTurnVideo } from '../nine-axis/video-inputs.ts';
import { sectionDeliveryAvailable } from './readiness.ts';
import { directoryFor, readRun, selectedSections, taskExecutionRoute, type TaskOptions } from './state.ts';
import { createTaskLog } from './log.ts';

// Check the startup inputs before a recovery action removes any files.
export async function preflightTaskInputs(options: TaskOptions, environment?: WorkflowEnvironment,
  { video = true, retryVideo }: { video?: boolean; retryVideo?: 'step' | 'task' } = {}): Promise<void> {
  const directory = directoryFor(options), saved = await readRun(directory);
  const route = taskExecutionRoute(options, saved);
  const knowledge = options.knowledge === undefined ? saved?.knowledge ?? defaultKnowledgeDirectory
    : options.knowledge ? resolveInput(options.name, options.knowledge, options.dir) : defaultKnowledgeDirectory;
  try {
    checkKnowledge(knowledge);
    const configuration = environment ?? loadWorkflowEnvironment();
    if (video && selectedSections(route.from, route.to, route.normalDepth, route.clothingMode).includes('nine-axis')) {
      const targeted = options.from === 'nine-axis' && options.to === 'nine-axis';
      if (targeted || retryVideo === 'step' || !await sectionDeliveryAvailable(directory, 'nine-axis')) {
        await preflightTurnVideo(directory, configuration, retryVideo);
      }
    }
  } catch (error) {
    // A rejected new project must leave its name available for the next attempt.
    if (!existsSync(directory)) throw error;
    const log = createTaskLog(directory); log.write((error as Error).message); await log.flush();
    throw error;
  }
}

import { randomUUID } from 'node:crypto';
import type { AgentTask } from '../agents/dispatcher.ts';
import { registerWork } from '../agents/work.ts';
import { prepareWorkspace } from '../agents/workspace.ts';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { runSection } from '../step-section.ts';
import { gitInstallation } from '../git.ts';
import type { TestContext } from 'node:test';
import { taskHistory, historyReader } from '../../workflow/task-history.ts';
import { activeExecution, coordinator, readExecution, steps } from '../../workflow/executions.ts';
import { configureRun, readRun, saveRun } from '../../workflow/state.ts';
import { recoverExecution } from '../../workflow/recovery.ts';

function fixtureHistory(root: string) {
  const { env } = gitInstallation(root);
  delete env.GIT_EXEC_PATH;
  delete env.GIT_TEMPLATE_DIR;
  env.PATH = process.env.PATH;
  return taskHistory(root, { executable: 'git', env });
}

export function stubHistoryReader(t: TestContext) {
  t.mock.method(historyReader, 'open', async (root: string) => {
    const history = fixtureHistory(root);
    await history.initialize();
    return history;
  });
}

export async function managedTask(root: string, standard = false) {
  await mkdir(root, { recursive: true });
  const history = fixtureHistory(root);
  await history.initialize();
  const state = await readRun(root) ?? await configureRun({ name: basename(root), standard }, root);
  const persist = () => saveRun(root, state);
  await persist();
  return {
    state, history, persist,
    async seed(section: string, outputs: string[], id?: string, sources?: string[]) {
      return this.run(() => runSection({ directory: join(root, section), steps: [{ number: Number(id?.slice(4, 6) ?? 1), id, outputs, sources }],
        async step() { return async () => {}; } }));
    },
    async agent(key: string, threadId: string, files: string[], complete = true, unit = 'main', targets?: string[]) {
      return this.run(async () => {
        const dispatch = steps.getStore()!;
        const dir = key.split('/').slice(0, 2).join('/');
        const { execution } = await dispatch({ kind: 'begin', step: key, dir, outputs: files });
        await activeExecution.run({ root, execution }, async () => {
          const input = { name: unit, prompt: 'test', cwd: join(root, key.split('/')[0]) };
          const work = (await registerWork(input, { unit, targets }))!;
          const request = await mockRequest(work.bind(input, 0), threadId);
          if (complete) {
            await request();
            await work.finish('completed');
            await dispatch({ kind: 'save', executionId: execution.executionId, files, summary: 'fixture' });
          }
        });
      });
    },
    async run<T>(work: () => Promise<T>) {
      return steps.run(await coordinator(root, history, state, persist), work);
    },
    execution: (key: string) => readExecution(root, state.executions![key]),
    recover: (key: string, action: 'continue' | 'resume' | 'retry') => recoverExecution(root, state, key, action, history),
  };
}

export async function seedModel(t: TestContext, root: string, section = 'nine-axis', step = 'step03_angles') {
  stubHistoryReader(t);
  const files = (await readdir(root, { recursive: true })).map(path => path.split(sep).join('/')).filter(path =>
    /^(character\.kra|(deformers|parameters|motions|expressions|shadows|vtube|physics)\.json|(forms|expressions|animations)\/[^/]+\.json)$/.test(path));
  const task = await managedTask(root);
  await task.seed(section, files, step);
  return task;
}

// Record the same request boundary as a CLI transport. On interruption the
// saved native session survives even if the provider never returns a result.
export async function mockRequest(task: AgentTask, threadId: string) {
  const paths = await prepareWorkspace(task, task.cwd!);
  if (!paths.session) throw Error('Expected a managed request');
  const requestId = randomUUID();
  const directory = join(paths.session, 'requests', requestId);
  await mkdir(directory, { recursive: true });
  await task.onRequest?.(requestId);
  await writeFile(join(paths.session, 'session.json'), JSON.stringify({ threadId, harness: 'codex' }));
  return async (text = '本轮完成') => {
    await writeFile(join(directory, 'result.json'), JSON.stringify({ status: 'completed', finalResponse: text, threadId }));
    return { text, images: [], harness: 'codex' as const, threadId, logDirectory: directory };
  };
}

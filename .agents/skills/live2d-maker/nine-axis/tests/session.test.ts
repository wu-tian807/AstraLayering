import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import type { AgentResult, AgentTask, AgentDispatcher } from '../../shared/agents/dispatcher.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { videoFiles } from '../../shared/step-deliveries.ts';
import { contourComposite, contourKra, exportContourLayer } from '../../shared/tests/contour-fixture.ts';
import { managedTask, mockRequest } from '../../shared/tests/managed-task.ts';
import { listSteps } from '../../workflow/step-actions.ts';
import { runWorkflow } from '../run.ts';
import { ffmpegPath } from '../turn.ts';

type Callbacks = NonNullable<Parameters<AgentDispatcher['createSession']>[1]>;
async function put(path: string, value: string | Buffer) {
  await mkdir(dirname(path), { recursive: true }); await writeFile(path, value);
}

test('Step02 直接使用抽帧工具在共享 frames/ 抽取参考帧并持久化步骤会话', async t => {
  const ffmpeg = await ffmpegPath().catch(() => undefined);
  if (!ffmpeg) { t.skip('没有 ffmpeg'); return; }
  const root = await mkdtemp(join(tmpdir(), 'nine-axis-sessions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskRoot = join(root, 'case'), section = join(taskRoot, 'nine-axis'), videos = join(taskRoot, 'videos');
  const kraPath = join(taskRoot, kraTaskPaths.characterAssembled);
  await mkdir(dirname(kraPath), { recursive: true });
  await copyFile(contourKra, kraPath);
  const png = await contourComposite(kraPath);
  const size = 24;
  const front = await sharp(png).resize(size, size).png().toBuffer();
  await put(join(videos, 'upper-body.png'), front);
  await put(join(videos, 'crop.json'), JSON.stringify({ box: { x: 0, y: 0, size }, axis: 12 }));
  await put(join(videos, 'videos.json'), '{}');
  const sample = join(root, 'sample.mp4');
  const encoded = spawnSync(ffmpeg, ['-v', 'error', '-y', '-i', join(videos, 'upper-body.png'), '-c:v', 'png', '-f', 'mov', sample]);
  assert.equal(encoded.status, 0, encoded.stderr?.toString());
  const clip = await readFile(sample);
  for (const view of ['left', 'up', 'down']) await put(join(videos, view + '.mp4'), clip);
  const manager = await managedTask(taskRoot);
  await manager.seed('shadow', ['character.kra'], 'step01_mask');
  await manager.seed('nine-axis', videoFiles, 'step01_video');
  const signal = new AbortController().signal;
  let extractedPath = '';
  const agents = {
    async run(): Promise<AgentResult> { assert.fail('step02 uses its saved step session'); },
    createSession(_id?: string, _options: Callbacks = {}) {
      return {
        async run(task: AgentTask): Promise<AgentResult> {
          const finish = await mockRequest(task, 'angles-thread');
          const extract = task.tools?.find(tool => tool.name === 'extract_video_frame');
          if (task.name === '左右转头') {
            assert.ok(extract);
            const reply = await extract.execute({ video: 'left', frameIndex: 0, output: 'left-25.png', overlay: 'overlays/left-25.png' }, signal);
            assert.equal(reply.success, true);
            const [item] = reply.contentItems;
            assert.equal(item.type, 'inputText');
            extractedPath = JSON.parse(item.text).path;
            assert.equal(extractedPath, join(taskRoot, 'frames', 'left-25.png'));
          }
          return finish('完成');
        },
        async close() {},
      };
    },
  };
  await manager.run(() => runWorkflow({ name: 'case', dir: root, step: 'step02_angles' }, {
    environment: loadWorkflowEnvironment({}), ffmpeg,
    angleRig: { exporter: exportContourLayer }, angleAgent: agents,
  }));
  assert.deepEqual((await listSteps(section, 'nine-axis')).map(item => [item.id, item.threadId]), [['step01_video', undefined], ['step02_angles', 'angles-thread']]);
  const execution = await manager.execution('nine-axis/step02_angles');
  assert.ok(execution.outputs?.includes('frames/left-25.png'));
  assert.ok(!execution.outputs?.includes('frames/overlays/left-25.png'));
  assert.equal((await sharp(extractedPath).metadata()).width, size);
});

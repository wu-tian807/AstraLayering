import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import { cropUpperBody, ffmpegPath, generateVideo, produceCornerVideos, producePitchVideos, resolveTurnInput, frameOverlay, upperBodyBox } from '../turn.ts';
import { createFrameTool } from '../../shared/tools/extract_video_frame/index.ts';
import { viewFramesPrompt, cornerFramesPrompt, needsNineAxisFFmpeg, runWorkflow, videoPrompt } from '../run.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { readStep } from '../../shared/step-chain.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { MissingDependencyError } from '../../shared/missing-dependency.ts';

// Most tests inject production handlers; startup still receives a managed
// FFmpeg hook so unit tests never hit the network.
const runWithFFmpeg: typeof runWorkflow = (options, dependencies = {}) => runWorkflow(options, {
  ...dependencies, prepareFFmpeg: async () => process.execPath,
});

const rect = (w: number, h: number, x: number, y: number, rw: number, rh: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="${x}" y="${y}" width="${rw}" height="${rh}" fill="#000"/></svg>`;
const originalLayers = ['face/face_base', 'face/eye_left', 'face/ear_right', 'face/ear_left', 'hair/bangs', 'hair/side_hair/left', 'hair/back_hair'];
const layerUuids = new Map(originalLayers.map((id, i) =>
  [id, `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`] as const));
const layerUuid = (id: string) => {
  const uuid = layerUuids.get(id);
  assert.ok(uuid, `missing fixture layer ${id}`);
  return uuid;
};

async function writeFixtureKra(path: string, merged: Uint8Array, layerIds: string[]) {
  const layers = layerIds.toReversed().map(id =>
    `<layer name="${id}" uuid="{${layerUuid(id)}}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>`).join('');
  await writeFile(path, zipSync({ 'maindoc.xml': strToU8(`<DOC><IMAGE><layers>${layers}</layers></IMAGE></DOC>`), 'mergedimage.png': merged }));
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'astra-nine-axis-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case'), assembly = join(task, 'character-assembly/step01'), parts = join(task, 'part-layering/parts');
  await mkdir(assembly, { recursive: true }); await mkdir(parts, { recursive: true });
  await writeFile(join(assembly, 'character-assembled.png'), await sharp({ create: { width: 200, height: 400, channels: 4, background: { r: 200, g: 100, b: 50, alpha: 1 } } }).png().toBuffer());
  await writeFixtureKra(join(assembly, 'character-assembled.kra'), await readFile(join(assembly, 'character-assembled.png')), originalLayers);
  await writeFile(join(assembly, '.completed'), JSON.stringify({ stamp: 'assembly-1', inputs: {} }));
  await writeFile(join(parts, 'face.svg'), rect(200, 400, 80, 60, 40, 50));
  await writeFile(join(parts, 'hair.svg'), rect(200, 400, 60, 30, 70, 70));
  return { root, task };
}

test('unmigrated head steps report the migration before preparing tools or writing step markers', async t => {
  const { root, task } = await fixture(t);
  const steps = ['step03_outline', 'step03_angles', 'step03_angles/model', 'step03_angles/model/left',
    'step05_angle-xy', 'step06_jaw-line', 'step07_hair', 'step08_head-accessories', 'step09_head-pitch',
    'step09_head-pitch/up', 'step10_head-angle-xy', 'step12_head-physics', 'step13_head-coupling'];
  for (const step of steps) {
    const options = { name: 'case', dir: root };
    const id = step === 'step03_angles' ? 'step03_angles/model' : step;
    const dependencies = {
      prepareFFmpeg: async () => assert.fail('legacy model dispatch must not prepare FFmpeg'),
      resolveInput: async () => assert.fail('legacy model dispatch must not read the upstream KRA'),
      generate: async () => assert.fail('legacy model dispatch must not generate videos'),
    };
    const expected = { message: `头部九轴步骤 ${id} 正在向 Cubism 原生原语迁移，暂不可用` };
    await assert.rejects(runWorkflow({ ...options, step }, dependencies), expected);
    if (!step.includes('/')) await assert.rejects(runWorkflow({
      ...options, selection: { fromStep: step },
    }, dependencies), expected);
  }
  await assert.rejects(access(join(task, 'nine-axis')), { code: 'ENOENT' });
});

test('头部特写从头顶截到肩线，以脸为中心并留边，长发不加宽', async t => {
  const { root } = await fixture(t);
  const input = await resolveTurnInput('case', root);
  assert.equal(input.source.id, 'character-assembly/step01');
  assert.equal(input.parts.length, 2, '缺少头饰形状时只用脸与头发');
  const box = await upperBodyBox(input, 200, 400);
  // Hair top 30, face 60–110 → shoulders at 110 + 0.5×50 = 135; height 105 / 0.88.
  // The hair (60–130) is wider than the face but does not widen the square.
  assert.equal(box.size, Math.ceil(105 / 0.88));
  assert.equal(box.x, Math.round(100 - box.size / 2));
  assert.equal(box.y, Math.round(30 - box.size * 0.06));
  const image = sharp(await cropUpperBody(input.color, { x: -10, y: 0, size: 50 }));
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [50, 50]);
  assert.deepEqual([...data.subarray(0, 3)], [128, 128, 128], '画布外补灰');
  assert.deepEqual([...data.subarray(30 * 3, 30 * 3 + 3)], [200, 100, 50]);
});

test('胸像的脸靠下时，裁切止于画布底边', async t => {
  const { root, task } = await fixture(t);
  await writeFile(join(task, 'part-layering/parts/face.svg'), rect(200, 400, 60, 200, 80, 150));
  const input = await resolveTurnInput('case', root);
  // Hair top 30; the shoulders would fall at 350 + 0.5×150, so it stops at 400.
  assert.equal((await upperBodyBox(input, 200, 400)).size, Math.ceil(370 / 0.88));
});

test('阴影蒙版完成时用阴影角色图', async t => {
  const { root, task } = await fixture(t);
  const shadow = join(task, 'shadow/step01_mask');
  await mkdir(shadow, { recursive: true });
  await writeFile(join(shadow, 'character-shadowed.png'), await readFile(join(task, 'character-assembly/step01/character-assembled.png')));
  await copyFile(join(task, 'character-assembly/step01/character-assembled.kra'), join(shadow, 'character-shadowed.kra'));
  assert.equal((await resolveTurnInput('case', root)).source.id, 'character-assembly/step01', '未完成的阴影不作来源');
  await writeFile(join(shadow, '.completed'), JSON.stringify({ stamp: 'shadow-1', inputs: {} }));
  const input = await resolveTurnInput('case', root);
  assert.equal(input.source.id, 'shadow/step01_mask');
  assert.equal(input.color, join(shadow, 'character-shadowed.png'));
});

test('转头提示词向左；生视频只用自己的接口，不读生图接口', async () => {
  assert.equal(loadWorkflowEnvironment({}).videoApi, undefined);
  assert.equal(loadWorkflowEnvironment({ openai_image_base_url: 'https://image.example/v1', openai_image_api_key: 'i' }).videoApi, undefined);
  assert.throws(() => loadWorkflowEnvironment({ video_base_url: 'https://video.example/v1' }), Error);
  assert.equal(loadWorkflowEnvironment({ layering_video_base_url: 'https://video.example/v1', layering_video_api_key: 'k' }).videoApi, undefined);
  assert.deepEqual(loadWorkflowEnvironment({ video_base_url: 'https://video.example/v1', video_api_key: 'k' }).videoApi,
    { provider:'volcengine',baseUrl: 'https://video.example/v1', apiKey: 'k', model: 'doubao-seedance-2-5-260628' });
  assert.deepEqual(loadWorkflowEnvironment({ openai_image_base_url: 'https://image.example/v1', openai_image_api_key: 'i',
    video_base_url: 'https://video.example/v1', video_api_key: 'k', nine_axis_view_video_model: 'seedance-2-fast' }).videoApi,
    { provider:'volcengine',baseUrl: 'https://video.example/v1', apiKey: 'k', model: 'seedance-2-fast' });
  await assert.rejects(ffmpegPath({ PATH: '' }), (error: unknown) => error instanceof MissingDependencyError);
});

test('生视频提交、轮询并下载，错误中不含密钥', async t => {
  const requests: string[] = [];
  let polls = 0;
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url} ${request.headers.authorization}`);
    let body = ''; request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      if (request.method === 'POST') {
        const json = JSON.parse(body);
        assert.equal(json.model, 'seedance-test'); assert.equal(json.seconds, '5'); assert.match(json.input_reference, /^data:image\/png;base64,/);
        // Reproduce a gateway that breaks the job receipt when compression is allowed.
        if (request.headers['accept-encoding'] !== 'identity') { response.destroy(); return; }
        response.end(JSON.stringify({ id: 'v1', status: 'queued' }));
      } else if (request.url === '/videos/v1') response.end(JSON.stringify({ id: 'v1', status: ++polls < 2 ? 'in_progress' : 'completed' }));
      else if (request.url === '/videos/v1/content') response.end('mp4');
      else { response.statusCode = 500; response.end('bad secret-key'); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const api = { provider:'openai' as const, baseUrl: base, apiKey: 'secret-key', model: 'seedance-test' };
  const video = await generateVideo(api, 'turn', Buffer.from('png'), { poll: 1 });
  assert.equal(video.bytes.toString(), 'mp4');
  assert.equal(requests[0], 'POST /videos Bearer secret-key');
  await assert.rejects(generateVideo({ provider:'openai', ...api, baseUrl: base + '/x' }, 'turn', Buffer.from('png'), { poll: 1 }),
    (error: Error) => !error.message.includes('secret-key') && error.message.includes('[redacted]'));
});

async function testVideo(t: TestContext, path: string) {
  const ffmpeg = await ffmpegPath().catch(() => undefined);
  if (!ffmpeg) { t.skip('没有 ffmpeg'); return undefined; }
  assert.equal(spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=32x32:rate=10', '-frames:v', '61', '-pix_fmt', 'yuv420p', path]).status, 0);
  return ffmpeg;
}

test('the two video and frame-selection stages run in sequence without the legacy model', async t => {
  const { root, task } = await fixture(t), sample = join(root, 'sample.mp4');
  const ffmpeg = await testVideo(t, sample);
  if (!ffmpeg) return;
  const clips = await readFile(sample), signal = new AbortController().signal;
  const names = { nine_axis_view_frames: ['left', 'up', 'down'], nine_axis_frames: ['left-up', 'left-down'] } as const;
  const dispatched: string[] = [];
  let generated = 0;
  const frameAgent = {
    async run({ step, tools, outputDirectory }: AgentTask) {
      assert.ok(step === 'nine_axis_view_frames' || step === 'nine_axis_frames');
      assert.deepEqual(tools?.map(tool => tool.name), ['view_bitmap', 'extract_video_frame']);
      dispatched.push(step);
      const [bitmap, extract] = tools!;
      const selected: Record<string, unknown> = {};
      for (const [index, view] of names[step].entries()) {
        const output = join(outputDirectory!, view + '.png'), overlay = join(outputDirectory!, 'overlays', view + '.png');
        const frameIndex = 10 + index;
        const result = await extract.execute({ video: view, frameIndex, output, overlay }, signal);
        const item = result.contentItems[0];
        assert.equal(item.type, 'inputText');
        if (item.type !== 'inputText') assert.fail('missing extraction result');
        const saved = JSON.parse(item.text);
        assert.equal(saved.overlay, overlay);
        const preview = await bitmap.execute({ path: overlay }, signal);
        assert.equal(preview.contentItems[1].type, 'inputImage');
        assert.notDeepEqual(await readFile(overlay), await readFile(output));
        selected[view] = { video: saved.video, path: view + '.png', frameIndex, reason: 'Fixture frame' };
      }
      await writeFile(join(outputDirectory!, 'selected-frames.json'), JSON.stringify({ version: 1, frames: selected }));
      return { text: '{"error":null}', images: [] };
    },
  };
  const deps = {
    environment: loadWorkflowEnvironment({}), prepareFFmpeg: async () => ffmpeg, frameAgent,
    async generate() { return { id: String(++generated), status: { status: 'completed' }, bytes: clips }; },
  };
  const options = { name: 'case', dir: root };
  for (const step of ['step01_video', 'step02_frames', 'step03_angles/video']) {
    await runWorkflow({ ...options, step }, deps);
  }
  const nine = join(task, 'nine-axis');
  assert.equal((await readStep(join(nine, 'step03_angles'))).status, 'running');
  assert.equal((await readStep(join(nine, 'step03_angles/model'))).status, 'absent');
  await runWorkflow({ ...options, selection: { fromStep: 'step04_frames' } }, deps);
  for (const step of ['step01_video', 'step02_frames', 'step03_angles/video', 'step04_frames']) {
    assert.equal((await readStep(join(nine, step))).status, 'completed');
    await runWorkflow({ ...options, step }, deps);
  }
  assert.equal(generated, 5);
  assert.deepEqual(dispatched, ['nine_axis_view_frames', 'nine_axis_frames']);
});

test('frame tool applies only explicit offsets, preserves raw video pixels and generates the registered overlay', async t => {
  const ffmpeg = await ffmpegPath().catch(() => undefined);
  if (!ffmpeg) { t.skip('没有 ffmpeg'); return; }
  const task = await mkdtemp(join(tmpdir(), 'astra-register-frame-'));
  t.after(() => rm(task, { recursive: true, force: true }));
  const front = join(task, 'nine-axis/step01_video'), videos = join(task, 'nine-axis/step03_angles/video');
  const directory = join(task, 'nine-axis/step04_frames');
  const size = 16, grey = 128, axis = 7;
  for (const path of [front, videos]) await mkdir(path, { recursive: true });
  const original = Buffer.from(Array.from({ length: size * size * 3 }, (_, i) => i % 239));
  const base = Buffer.alloc(original.length, 96);
  const png = (data: Buffer) => sharp(data, { raw: { width: size, height: size, channels: 3 } }).png();
  const input = join(task, 'frame.png'), video = join(videos, 'left-up.mp4');
  await png(original).toFile(input);
  await png(base).toFile(join(front, 'upper-body.png'));
  const cropPath = join(front, 'crop.json'), box = { x: 12, y: 10, size };
  await writeFile(cropPath, JSON.stringify({ box }));
  await assert.rejects(frameOverlay(await png(original).toBuffer(), task, size), /固定中轴/);
  await writeFile(cropPath, JSON.stringify({ box, axis: axis + box.x }));
  const encoded = spawnSync(ffmpeg, ['-v', 'error', '-y', '-i', input, '-c:v', 'png', '-f', 'mov', video]);
  assert.equal(encoded.status, 0, encoded.stderr?.toString());

  const tool = createFrameTool({ ffmpeg, taskRoot: task, directory, videos, names: ['left-up'], size, overlay: (frame, size) => frameOverlay(frame, task, size) });
  const signal = new AbortController().signal, output = join(directory, 'left-up.png'), overlay = join(directory, 'overlays/left-up.png');
  for (const [offsetX, offsetY] of [[0, 0], [3, -4], [-5, 2], [size + 1, 0]]) {
    const args = { video: 'left-up', frameIndex: 0, output, overlay, ...(offsetX || offsetY ? { offsetX, offsetY } : {}) };
    const item = (await tool.execute(args, signal)).contentItems[0];
    assert.ok(item.type === 'inputText');
    const rawFrame = join(directory, 'frames/left-up.png');
    assert.deepEqual(JSON.parse(item.text), { video, path: output, rawFrame, frameIndex: 0, size, offsetX, offsetY, overlay });
    assert.deepEqual(await sharp(rawFrame).raw().toBuffer(), original);
    const expected = Buffer.alloc(original.length, grey);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const sx = x - offsetX, sy = y - offsetY;
      if (sx >= 0 && sx < size && sy >= 0 && sy < size) {
        const src = (sy * size + sx) * 3;
        original.copy(expected, (y * size + x) * 3, src, src + 3);
      }
    }
    assert.deepEqual(await sharp(output).raw().toBuffer(), expected);
    const blended = expected.map((value, index) => Math.round((value + base[index]) / 2));
    for (let y = 0; y < size; y++) if (y % 8 < 5) blended.set([0, 220, 255], (y * size + axis) * 3);
    assert.deepEqual(await sharp(overlay).raw().toBuffer(), blended);
  }
});

test('frame tool validates offsets and keeps normalized frames and overlays in separate step paths', async () => {
  const root = join(tmpdir(), 'frame-invalid-args'), directory = join(root, 'step04_frames');
  const tool = createFrameTool({ ffmpeg: 'unused', taskRoot: root, directory, videos: root, names: ['left-up'], size: 16, overlay: async () => assert.fail('invalid arguments') });
  const valid = { video: 'left-up', frameIndex: 0, output: 'step04_frames/left-up.png' };
  const signal = new AbortController().signal;
  for (const [args, error] of [
    [{ offsetX: 1.2 }, /offsetX/], [{ offsetY: '5' }, /offsetY/], [{ offsetY: Infinity }, /offsetY/],
    [{ output: 'elsewhere/frame.png' }, /output/], [{ overlay: 'elsewhere/frame.png' }, /overlay/],
    [{ overlay: valid.output }, /overlay/], [{ overlay: 'step04_frames/frames/frame.png' }, /frames/],
    [{ overlay: 'step04_frames/overlay.jpg' }, /overlay/], [{ timeSeconds: 0 }, /两者只选一个/],
  ] as const) await assert.rejects(tool.execute({ ...valid, ...args }, signal), error);
});

test('九轴提示词按方向装配，并从任务根解析参考与交付路径', () => {
  const root = '/task';
  const hasPaths = (prompt: string, paths: string[]) => {
    for (const path of paths) assert.ok(prompt.includes(join(root, 'nine-axis', path)), path);
    assert.doesNotMatch(prompt, /\{(?:uri:|reference:|[a-z][a-z0-9_]*\})/);
  };

  const axis = stepKnowledge('nine-axis', 'step03_angles');
  const trace = stepKnowledge('nine-axis', 'step03_outline');
  const video = stepKnowledge('nine-axis', 'step03_angles/video');
  for (const direction of ['left', 'up', 'down'] as const) {
    const output = `step03_angles/model/${direction}`;
    hasPaths(axis.render('main', { group_id: direction }, { taskRoot: root, group: direction }), [
      `step02_frames/${direction}.png`,
      `step01_video/${direction}.mp4`, `${output}/outline`, `${output}/face-${direction}.json`,
    ]);
    assert.deepEqual(axis.files('main', direction), [join(axis.directory, 'prompts/groups', direction, '方向任务.md')]);
    assert.deepEqual(trace.files('main', direction), [join(trace.directory, 'prompts/描边.md')]);
    hasPaths(trace.render('main', { group_id: direction }, { taskRoot: root, group: direction }), [
      `step02_frames/${direction}.png`, `step01_video/${direction}.mp4`, `${output}/outline`,
    ]);
  }

  for (const corner of ['left-up', 'left-down'] as const) {
    const prompt = trace.render('main', { group_id: corner }, { taskRoot: root, group: corner });
    hasPaths(prompt, [`step04_frames/${corner}.png`, `step03_angles/video/${corner}.mp4`, `step05_angle-xy/outline/${corner}`]);
    assert.deepEqual(trace.files('main', corner), [join(trace.directory, 'prompts/groups', corner, '描边.md')]);
    assert.deepEqual(video.files('main', corner), [join(video.directory, 'prompts/groups', corner, '斜角视频.md')]);
  }

  hasPaths(viewFramesPrompt(root), ['step01_video/left.mp4', 'step01_video/up.mp4', 'step01_video/down.mp4']);
  hasPaths(cornerFramesPrompt(root), ['step03_angles/video/left-up.mp4', 'step03_angles/video/left-down.mp4']);
});

for (const useShadow of [false, true]) test(`step01_video crops the ${useShadow ? 'shadow' : 'assembly'} KRA without Krita or FFmpeg`, async t => {
  const { root, task } = await fixture(t), videos = join(task, 'nine-axis/step01_video');
  const source = useShadow ? 'shadow/step01_mask/character-shadowed.kra' : 'character-assembly/step01/character-assembled.kra';
  const composite = await sharp({ create: { width: 200, height: 400, channels: 3, background: useShadow ? '#765432' : '#fedcba' } }).png().toBuffer();
  await mkdir(join(task, source, '..'), { recursive: true });
  await writeFixtureKra(join(task, source), composite, originalLayers);
  // Prove the video uses pixels from the saved KRA, even with a stale or missing companion.
  if (useShadow) await writeFile(join(task, 'shadow/step01_mask/.completed'), '');
  await writeFile(join(task, 'part-layering/parts/face.svg'), rect(200, 400, 81, 60, 39, 50));
  const expectedBox = { x: 41, y: 23, size: 120 }, axis = 100.5;
  const expectedCrop = await cropUpperBody(composite, expectedBox);
  const supplied: Buffer[] = [];
  await runWorkflow({ name: 'case', dir: root, step: 'step01_video', krita: '/unavailable/krita' }, {
    environment: loadWorkflowEnvironment({}),
    prepareFFmpeg: async () => assert.fail('video generation must not provision FFmpeg'),
    viewFramesHead: async () => assert.fail('video generation must not select frames'),
    generate: async (_prompt, image) => {
      supplied.push(image);
      return { id: `v${supplied.length}`, status: { status: 'completed' }, bytes: Buffer.from('video') };
    },
  });
  assert.deepEqual(supplied, [expectedCrop, expectedCrop, expectedCrop]);
  assert.deepEqual(await readFile(join(videos, 'upper-body.png')), expectedCrop);
  assert.deepEqual(JSON.parse(await readFile(join(videos, 'crop.json'), 'utf8')), {
    version: 1, source, sourceDocument: source, parts: ['part-layering/parts/face.svg', 'part-layering/parts/hair.svg'],
    canvas: [200, 400], box: expectedBox, axis, background: 128,
  });
  const overlay = await frameOverlay(expectedCrop, task, expectedBox.size);
  const pixels = await sharp(overlay).raw().toBuffer();
  const index = Math.round(axis - expectedBox.x) * 3;
  assert.deepEqual([...pixels.subarray(index, index + 3)], [0, 220, 255]);
  for (const view of ['left', 'up', 'down']) await access(join(videos, `${view}.mp4`));
  await access(join(videos, '.completed'));
  await assert.rejects(access(join(task, 'nine-axis/step02_frames')), { code: 'ENOENT' });
  await assert.rejects(access(join(task, 'nine-axis/step01_preparation')), { code: 'ENOENT' });
});

for (const action of ['continue', 'resume', 'retry'] as const) test(`step01_video ${action} handles saved clips and provider checkpoints`, async t => {
  const { root, task } = await fixture(t), step = 'step01_video', directory = join(task, 'nine-axis', step);
  const options = { name: 'case', dir: root, step };
  const job = { version: 1, id: 'pending-down', requestHash: 'a'.repeat(64) };
  const firstRun = {
    environment: loadWorkflowEnvironment({}),
    prepareFFmpeg: async () => assert.fail('video recovery must not provision FFmpeg'),
    async generate(prompt: string, _image: Buffer, options?: Parameters<typeof generateVideo>[3]) {
      if (prompt === videoPrompt('down')) {
        await options!.checkpoint!.write(job);
        throw Error('provider disconnected');
      }
      return { id: prompt === videoPrompt() ? 'left' : 'up', status: { status: 'completed' }, bytes: Buffer.from('saved clip') };
    },
  };
  await assert.rejects(runWorkflow(options, firstRun), /provider disconnected/);
  assert.equal((await readStep(directory)).status, 'running');
  const cropped = await readFile(join(directory, 'upper-body.png'));
  await applyStepAction({ ...options, section: 'nine-axis', action });
  const calls: string[] = [];
  await runWorkflow(options, {
    ...firstRun,
    async generate(prompt, image, run) {
      calls.push(prompt);
      assert.deepEqual(image, cropped);
      assert.deepEqual(await run?.checkpoint?.read(), action === 'retry' ? undefined : job);
      return { id: 'returned', status: { status: 'completed' }, bytes: Buffer.from('new clip') };
    },
  });
  if (action === 'retry') {
    assert.equal(calls[0], videoPrompt());
    assert.deepEqual(calls.slice(1).sort(), [videoPrompt('up'), videoPrompt('down')].sort());
  } else {
    assert.deepEqual(calls, [videoPrompt('down')]);
  }
  assert.equal((await readStep(directory)).status, 'completed');
  assert.equal(await readFile(join(directory, 'left.mp4'), 'utf8'), action === 'retry' ? 'new clip' : 'saved clip');
  assert.equal(await readFile(join(directory, 'up.mp4'), 'utf8'), action === 'retry' ? 'new clip' : 'saved clip');
  assert.equal(await readFile(join(directory, 'down.mp4'), 'utf8'), 'new clip');
  await assert.rejects(access(join(directory, 'down.job.json')), { code: 'ENOENT' });
});

for (const marked of [true, false]) test(`unmarked angle parent recovers copied corner videos with ${marked ? 'a completed marker' : 'only deliveries'}`, async t => {
  const { root, task } = await fixture(t), nine = join(task, 'nine-axis');
  const parent = join(nine, 'step03_angles'), directory = join(parent, 'video'), frames = join(nine, 'step02_frames');
  await mkdir(directory, { recursive: true });
  await mkdir(frames, { recursive: true });
  await writeFile(join(frames, 'up.png'), 'up-first');
  await writeFile(join(frames, 'down.png'), 'down-first');
  let seeded = 0;
  await produceCornerVideos(directory, frames, async () => {
    const id = `saved-${++seeded}`;
    return { id, status: { status: 'completed' }, bytes: Buffer.from(id) };
  }, { up: 'up', down: 'down' }, { model: 'fixture' });
  if (marked) await writeFile(join(directory, '.completed'), '');
  await rm(join(frames, 'up.png'));
  await rm(join(frames, 'down.png'));
  await writeFile(join(parent, 'notes.txt'), 'retain unrelated notes');
  const files = ['left-up.mp4', 'left-down.mp4'];
  const before = await Promise.all(files.map(name => readFile(join(directory, name))));
  const records = async () => JSON.parse(await readFile(join(directory, 'videos.json'), 'utf8'));
  const savedRecords = await records();
  await runWithFFmpeg({ name: 'case', dir: root, step: 'step03_angles/video' }, {
    environment: loadWorkflowEnvironment({}),
    resolveInput: async () => assert.fail('saved corner videos do not need the original artwork'),
  });
  const result = await records();
  assert.deepEqual(await Promise.all(files.map(name => readFile(join(directory, name)))), before);
  for (const direction of ['left-up', 'left-down']) assert.equal(result[direction].videoId, savedRecords[direction].videoId);
  assert.equal((await readStep(directory)).status, 'completed');
  assert.equal((await readStep(parent)).status, 'running');
  assert.equal(await readFile(join(parent, 'notes.txt'), 'utf8'), 'retain unrelated notes');
  assert.equal((await readStep(join(parent, 'model'))).status, 'absent');
});

test('俯仰以实际 MP4 为准，修改提示词不自动废弃已有视频', async t => {
  const { root, task } = await fixture(t), nine = join(task, 'nine-axis'), front = join(nine, 'step01_video'), pitch = join(nine, 'pitch');
  const sample = join(root, 'sample.mp4'), ffmpeg = await testVideo(t, sample);
  if (!ffmpeg) return;
  await mkdir(front, { recursive: true });
  await writeFile(join(front, 'upper-body.png'), await sharp({ create: { width: 96, height: 96, channels: 3, background: '#888' } }).png().toBuffer());
  let generated = 0;
  const generate = async () => ({ id: `v${++generated}`, status: { status: 'completed' }, bytes: await readFile(sample) });
  const options = { model: 'fixture' };
  await producePitchVideos(pitch, front, generate, { up: 'up-a', down: 'down-a' }, options);
  const before = JSON.parse(await readFile(join(pitch, 'videos.json'), 'utf8')), down = await readFile(join(pitch, 'down.mp4'));
  await producePitchVideos(pitch, front, generate, { up: 'up-b', down: 'down-a' }, options);
  assert.equal(generated, 2);
  const after = JSON.parse(await readFile(join(pitch, 'videos.json'), 'utf8'));
  assert.equal(after.down.videoId, before.down.videoId);
  assert.equal(after.up.videoId, before.up.videoId);
  assert.deepEqual(await readFile(join(pitch, 'down.mp4')), down);
});

test('斜向以实际 MP4 为准，模型与提示词改变不触发自动重生成', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-corner-reuse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pitch = join(root, 'pitch'), corner = join(root, 'corners');
  await mkdir(pitch, { recursive: true }); await mkdir(corner, { recursive: true });
  await writeFile(join(pitch, 'up.png'), 'up-first'); await writeFile(join(pitch, 'down.png'), 'down-first');
  let generated = 0;
  const generate = async () => ({ id: `corner-${++generated}`, status: { status: 'completed' }, bytes: Buffer.from(`video-${generated}`) });
  const prompts = { up: 'up-a', down: 'down-a' };
  await produceCornerVideos(corner, pitch, generate, prompts, { model: 'fixture' });
  const initial = JSON.parse(await readFile(join(corner, 'videos.json'), 'utf8'));
  const down = await readFile(join(corner, 'left-down.mp4'));
  await produceCornerVideos(corner, pitch, generate, prompts, { model: 'fixture' });
  assert.equal(generated, 2);
  const reused = JSON.parse(await readFile(join(corner, 'videos.json'), 'utf8'));
  assert.equal(reused['left-down'].videoId, initial['left-down'].videoId);
  assert.deepEqual(await readFile(join(corner, 'left-down.mp4')), down);
  const changed = { ...prompts, up: 'up-b' };
  await produceCornerVideos(corner, pitch, generate, changed, { model: 'fixture' });
  assert.equal(generated, 2, '暂不实现提示词变化触发重生成');
  await produceCornerVideos(corner, pitch, generate, changed, { model: 'changed-model' });
  assert.equal(generated, 2, '暂不实现模型变化触发重生成');
});

test('视频失败时 step01 不完成', async t => {
  const { root, task } = await fixture(t);
  const generate = async () => { throw new Error('模型拒绝'); };
  await assert.rejects(runWithFFmpeg({ name: 'case', dir: root, step: 'step01_video' }, { environment: loadWorkflowEnvironment({}), generate }), Error);
  await assert.rejects(access(join(task, 'nine-axis/step01_video/.completed')));
});

test('没有生视频接口时 step01 报错', async t => {
  const { root } = await fixture(t);
  await assert.rejects(runWithFFmpeg({ name: 'case', dir: root, step: 'step01_video' }, { environment: loadWorkflowEnvironment({}) }), Error);
});

test('only the two frame-selection steps provision FFmpeg', async t => {
  const { root, task } = await fixture(t);
  for (const step of ['step01_video', 'step03_angles', 'step03_angles/video', 'step05_angle-xy', 'step13_head-coupling']) {
    assert.equal(needsNineAxisFFmpeg({ step }), false, step);
  }
  for (const step of ['step02_frames', 'step04_frames']) {
    assert.equal(needsNineAxisFFmpeg({ step }), true, step);
    assert.equal(needsNineAxisFFmpeg({ step, dryRun: true }), false, step);
    await assert.rejects(runWorkflow({ name: 'case', dir: root, step }, {
      environment: loadWorkflowEnvironment({}),
      prepareFFmpeg: async () => { throw new Error('download failed'); },
    }), /download failed/);
    await assert.rejects(access(join(task, 'nine-axis', step)), { code: 'ENOENT' });
  }
  assert.equal(needsNineAxisFFmpeg({ selection: { toStep: 'step01_video' } }), false);
  assert.equal(needsNineAxisFFmpeg({ selection: { toStep: 'step02_frames' } }), true);
});

test('nine-axis clones codex options without mutating baseEnvironment.codex and preserves FFmpeg PATH precedence', { skip: process.platform === 'win32' }, async t => {
  const { root, task } = await fixture(t);
  await mkdir(join(task, 'nine-axis', 'step01_video'), { recursive: true });
  await writeFile(join(task, 'nine-axis', 'step01_video', '.completed'), JSON.stringify({ stamp: 'v1', inputs: {} }));
  const ffmpegDir = join(root, 'managed-ffmpeg-bin'), seenPath = join(root, 'codex-path.txt');
  await mkdir(ffmpegDir, { recursive: true });
  const fakeCodex = join(root, 'fake-codex.mjs');
  await writeFile(fakeCodex, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
if (process.argv.includes('layering-capabilities')) {
  writeFileSync(${JSON.stringify(seenPath)}, process.env.PATH ?? '');
  console.log(JSON.stringify({ version: 1, failed_error_event_version: 1 }));
} else if (process.argv.includes('--version')) {
  console.log('codex 1.0.0');
} else {
  process.exit(1);
}
`);
  await chmod(fakeCodex, 0o755);
  const previous = process.env.ASTRA_TEST_CODEX_EXECUTABLE;
  process.env.ASTRA_TEST_CODEX_EXECUTABLE = fakeCodex;
  t.after(() => {
    if (previous === undefined) delete process.env.ASTRA_TEST_CODEX_EXECUTABLE;
    else process.env.ASTRA_TEST_CODEX_EXECUTABLE = previous;
  });

  const baseEnvironment = loadWorkflowEnvironment({ PATH: '/base/bin', nine_axis_view_frames_agent_model: 'gpt-6.2-sol-medium' }, root);
  baseEnvironment.codex.env = { PATH: '/codex/bin' };
  await assert.rejects(runWorkflow({ name: 'case', dir: root, step: 'step02_frames' }, {
    environment: baseEnvironment,
    prepareFFmpeg: async () => join(ffmpegDir, 'ffmpeg'),
  }), /step02_frames 缺少输入/);

  assert.equal(baseEnvironment.codex.codexPathOverride, undefined);
  assert.equal(baseEnvironment.codex.env.PATH, '/codex/bin');
  const probedEntries = (await readFile(seenPath, 'utf8')).split(delimiter);
  assert.equal(probedEntries[0], ffmpegDir);
  assert.ok(probedEntries.includes('/codex/bin'));
});

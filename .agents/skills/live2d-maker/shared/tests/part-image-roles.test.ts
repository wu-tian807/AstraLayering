import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { usesPatchedImageTool } from '../agents/codex-images.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { imageGenerationTool, validateImageSelection } from '../agents/images.ts';
import { imageModelKey } from '../agents/models.ts';
import { preflightAgentSteps } from '../agents/preflight.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { fakeAppServer } from '../../part-layering/tests/fake-app-server.ts';
import { fixture } from '../../part-layering/tests/layering-fixture.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { toolDefinition } from '../harness/tool-config.ts';

const outlines = ['part_outline', 'clothing_outline'] as const;

test('blank outline selections inherit API defaults and require an explicit Codex native selection', async t => {
  const f = await fixture(t);
  const blank = loadWorkflowEnvironment({}, f.directory);
  for (const step of outlines) {
    const key = imageModelKey(step);
    assert.equal(blank.stepImages[step], undefined);
    assert.throws(() => validateImageSelection(blank, step), new RegExp(key + '.*default_image_model'));
    await assert.rejects(preflightAgentSteps(blank, [step]), new RegExp(key + '.*default_image_model'));
    const native = loadWorkflowEnvironment({ [key]: 'codex-native' }, f.directory);
    validateImageSelection(native, step);
    assert.equal(imageGenerationTool(native, step, f.directory), undefined);
    const inherited = loadWorkflowEnvironment({ default_image_model: 'gpt-image-2.5-flare', [key]: '',
      openai_image_base_url: 'https://fixture.invalid/v1', openai_image_api_key: 'fixture' }, f.directory);
    assert.equal(inherited.stepImages[step], 'gpt-image-2.5-flare');
    validateImageSelection(inherited, step);
  }
});

test('Codex receives exactly one registered imagegen for each outline and the function saves API output', async t => {
  nodeExecutables(t);
  const f = await fixture(t);
  const image = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#0000' } }).png().toBuffer();
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /gemini-nano-banana-3:generateContent$/);
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: image.toString('base64') } }] } }] });
  });
  const environment = loadWorkflowEnvironment({ default_image_model: 'gemini-nano-banana-3',
    google_image_base_url: 'https://fixture.invalid/v1beta', google_image_api_key: 'fixture' }, f.directory);
  for (const step of outlines) {
    const output_path = join(f.directory, step + '.png');
    const server = await fakeAppServer(f.directory, [{ tool: 'imagegen', arguments: {
      prompt: 'fixture', input_images: [f.references.baseSubject], output_path, background: 'transparent',
    } }]);
    assert.equal(usesPatchedImageTool(environment, step), false);
    const agents = new AgentDispatcher({ environment, codexPathOverride: server.executable, cwd: f.directory });
    const tool = imageGenerationTool(environment, step, f.directory)!;
    assert.deepEqual(tool.inputSchema, toolDefinition('imagegen').inputSchema);
    assert.ok(!Object.hasOwn(tool.inputSchema.properties as object, 'size'));
    await assert.rejects(tool.execute({ prompt: 'fixture', input_images: [], size: '2K' }, AbortSignal.timeout(5000)), /遵循工具 schema/);
    await agents.run({ step, name: step, prompt: 'fixture', tools: [tool] });
    const protocol = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const thread = protocol.find(message => message.method === 'thread/start');
    assert.equal(thread.params.config['features.image_generation'], false);
    assert.deepEqual(thread.params.dynamicTools.map((item: { name: string }) => item.name), ['imagegen']);
    assert.deepEqual(await readFile(output_path), image);
  }
  assert.equal(fetchMock.mock.callCount(), 2);
});

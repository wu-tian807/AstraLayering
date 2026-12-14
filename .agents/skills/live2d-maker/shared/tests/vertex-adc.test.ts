import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GoogleAuth } from 'google-auth-library';
import sharp from 'sharp';
import { applyAgvAdc } from '../agents/google-adc.ts';
import { generateImage, imageGenerationTool, validateImageSelection } from '../agents/images.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';

test('AGV keeps subscription, gateway and explicit ADC routing distinct', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-vertex-adc-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const local = { GOOGLE_CLOUD_PROJECT: 'fixture-project', GOOGLE_CLOUD_LOCATION: 'global' };
  const inherited = loadWorkflowEnvironment(local, directory);
  assert.equal(inherited.providers?.agv.connection, 'inherited');
  assert.equal(inherited.agvAdc, undefined);
  assert.equal(inherited.env.AGY_ADC_AUTH, undefined);
  const native = loadWorkflowEnvironment({ ...local, AGY_ADC_AUTH: 'true' }, directory);
  assert.equal(native.providers?.agv.connection, 'inherited');
  assert.equal(native.env.AGY_ADC_AUTH, 'true');

  const gatewayConfig = { agv_api_key: 'fixture', agv_base_url: 'https://gateway.invalid' };
  const selected = loadWorkflowEnvironment({ ...local, ...gatewayConfig, agv_protocol: 'vertex',
    AGY_LLM_GATEWAY_URL: 'https://legacy.invalid', GOOGLE_GEMINI_BASE_URL: 'https://key.invalid',
    GEMINI_API_KEY: 'unused-developer-key' }, directory);
  assert.equal(selected.providers?.agv.connection, 'vertex-adc');
  assert.equal(selected.providers?.agv.protocol, 'vertex');
  assert.equal(selected.providers?.agv.baseUrl, undefined);
  assert.equal(selected.providers?.agv.apiKey, undefined);
  const env = { ...selected.env };
  applyAgvAdc(env, selected.agvAdc!);
  assert.equal(env.AGY_ADC_AUTH, 'true');
  assert.equal(env.GEMINI_API_KEY, undefined);
  assert.equal(env.GOOGLE_GEMINI_BASE_URL, undefined);
  assert.equal(env.AGY_LLM_GATEWAY_URL, undefined);
  assert.equal(env.AGY_LLM_GATEWAY_WIRE_PROTOCOL, undefined);

  const gateway = loadWorkflowEnvironment({ ...local, ...gatewayConfig, AGY_ADC_AUTH: 'true' }, directory);
  assert.equal(gateway.providers?.agv.connection, 'unified');
  assert.equal(gateway.providers?.agv.protocol, 'genai');
  assert.equal(gateway.env.AGY_ADC_AUTH, undefined);
});

test('Nano sends the existing contents and image parts to the Vertex endpoint with ADC', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-vertex-image-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const adc = join(directory, 'adc.json');
  await writeFile(adc, JSON.stringify({ quota_project_id: 'fixture-project' }));
  await writeFile(join(directory, '.env'), 'GOOGLE_CLOUD_QUOTA_PROJECT=workflow-quota\n');
  const env = loadWorkflowEnvironment({ google_image_protocol: 'vertex', GOOGLE_APPLICATION_CREDENTIALS: adc,
    google_image_base_url: 'https://not-vertex.invalid', google_image_api_key: 'unused-developer-key' }, directory);
  const api = env.imageApis.google!;
  assert.equal(api.protocol, 'vertex');
  const model = 'gemini-nano-banana-2.1';
  const url = `https://aiplatform.googleapis.com/v1/projects/fixture-project/locations/global/publishers/google/models/${model}:generateContent`;
  const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
  const draft = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'black' } }).png().toBuffer();
  t.mock.method(GoogleAuth.prototype, 'getRequestHeaders', async (target: string) => {
    assert.equal(target, url);
    return new Headers({ authorization: 'Bearer fixture-adc', 'x-goog-user-project': 'credential-quota' });
  });
  const fetch = t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    assert.equal(target, url);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer fixture-adc');
    assert.equal(headers.get('x-goog-user-project'), 'credential-quota');
    assert.equal(headers.get('x-goog-api-key'), null);
    assert.deepEqual(JSON.parse(String(init.body)), {
      contents: [{ role: 'user', parts: [
        { text: 'fixture prompt' }, { inlineData: { mimeType: 'image/png', data: pixel.toString('base64') } },
      ] }],
      safetySettings: [
        { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'OFF' },
        { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'OFF' },
        { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'OFF' },
        { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' },
      ],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
    });
    return Response.json({ candidates: [{ content: { parts: [
      { thought: true, inlineData: { data: draft.toString('base64') } },
      { inlineData: { data: pixel.toString('base64') } },
    ] } }] });
  });
  const result = await generateImage(api, model, { prompt: 'fixture prompt', background: 'opaque' },
    [{ bytes: pixel, mime: 'image/png' }], new AbortController().signal);
  assert.equal((await sharp(result).metadata()).width, 1);
  assert.equal(fetch.mock.callCount(), 1);
});

test('人物和服装轮廓的 Nano Banana 3 使用独立 Vertex ADC 和原生透明输出', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-nano3-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = loadWorkflowEnvironment({
    default_image_model: 'gemini-nano-banana-3', GOOGLE_CLOUD_PROJECT: 'fixture-project',
    GOOGLE_CLOUD_LOCATION: 'us-central1',
  }, directory);
  const api = settings.vertexImageApi!;
  assert.equal(api.protocol, 'vertex');
  assert.equal(settings.imageApis.google, undefined);
  assert.equal(api.protocol === 'vertex' && api.adc.location, 'us-central1');
  for (const step of ['part_outline', 'clothing_outline', 'nine_axis_head'] as const) {
    assert.equal(settings.stepImages[step], 'gemini-nano-banana-3');
    validateImageSelection(settings, step);
  }
  const png = await sharp({ create: { width: 3, height: 3, channels: 4, background: '#0000' } }).png().toBuffer();
  t.mock.method(GoogleAuth.prototype, 'getRequestHeaders', async () => new Headers({ authorization: 'Bearer fixture' }));
  const fetchMock = t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    assert.match(target, /\/locations\/global\/publishers\/google\/models\/gemini-nano-banana-3:generateContent$/);
    assert.deepEqual(JSON.parse(String(init.body)).generationConfig, {
      responseModalities: ['IMAGE'],
      imageConfig: { background: 'TRANSPARENT', imageOutputOptions: { mimeType: 'image/png' } },
    });
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString('base64') } }] } }] });
  });
  const input = join(directory, 'reference.png');
  await writeFile(input, png);
  const signal = new AbortController().signal;
  for (const step of ['part_outline', 'clothing_outline', 'nine_axis_head'] as const) {
    const tool = imageGenerationTool(settings, step, directory)!;
    const output_path = join(directory, step + '.png');
    await tool.execute({ prompt: 'fixture extraction', input_images: [input], background: 'transparent', output_path }, signal);
    assert.equal((await sharp(output_path).stats()).isOpaque, false);
  }
  assert.equal(fetchMock.mock.callCount(), 3);
});

test('Nano Banana 3 使用 Gemini API Key 时省略 Vertex 专属 imageOutputOptions 并保留原生透明输出', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-nano3-gemini-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const settings = loadWorkflowEnvironment({
    part_outline_image_model: 'gemini-nano-banana-3',
    raster_step01_image_model: 'gemini-nano-banana-3',
    google_image_protocol: 'gemini',
    google_image_base_url: 'https://generativelanguage.googleapis.com/v1beta',
    google_image_api_key: 'fixture-gemini-key',
    GOOGLE_CLOUD_PROJECT: 'unused-adc-project',
  }, directory);
  assert.equal(settings.vertexImageApi, undefined);
  assert.equal(settings.imageApis.google?.protocol, 'gemini');
  const png = await sharp({ create: { width: 3, height: 3, channels: 4, background: '#0000' } }).png().toBuffer();
  const fetchMock = t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    assert.equal(target, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent');
    assert.equal(new Headers(init.headers).get('x-goog-api-key'), 'fixture-gemini-key');
    assert.deepEqual(JSON.parse(String(init.body)).generationConfig, {
      responseModalities: ['IMAGE'],
      imageConfig: { background: 'TRANSPARENT' },
    });
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString('base64') } }] } }] });
  });
  const input = join(directory, 'reference.png');
  await writeFile(input, png);
  const signal = new AbortController().signal;
  for (const step of ['part_outline', 'raster_step01'] as const) {
    const tool = imageGenerationTool(settings, step, directory)!;
    const output_path = join(directory, step + '.png');
    await tool.execute({ prompt: 'fixture generation', input_images: [input], background: 'transparent', output_path }, signal);
    assert.equal((await sharp(output_path).stats()).isOpaque, false);
  }
  assert.equal(fetchMock.mock.callCount(), 2);
});

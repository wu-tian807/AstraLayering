import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { agyImageDelivery, validatedNativePng } from '../agents/agy-images.ts';
import { verifyAgySubscriptionLogin } from '../agents/cli.ts';
import { preflightAgentSteps } from '../agents/preflight.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { imageGenerationTool, imageGenerationToolName, validateImageSelection } from '../agents/images.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'agy-native-image-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function executableFixture(root: string, name: string, script: string): Promise<string> {
  const launcher = join(root, process.platform === 'win32' ? name + '.cmd' : name);
  if (process.platform === 'win32') {
    const scriptName = name + '.cjs';
    await writeFile(join(root, scriptName), script);
    await writeFile(launcher, '@echo off\r\n"' + process.execPath + '" "%~dp0' + scriptName + '" %*\r\n');
  } else {
    await writeFile(launcher, '#!' + process.execPath + '\n' + script, { mode: 0o700 });
  }
  return launcher;
}

const configuration = {
  part_draw_agent_model: 'gemini-4-argon-high',
  part_outline_image_model: 'agy-native',
  clothing_outline_image_model: 'agy-native',
};

test('AGY subscription native image route requires matching harness and no paid gateway', async t => {
  const root = await fixture(t);
  const settings = loadWorkflowEnvironment(configuration, root);
  for (const step of ['part_outline', 'clothing_outline'] as const) {
    validateImageSelection(settings, step);
    assert.equal(imageGenerationTool(settings, step, root), undefined);
    assert.match(imageGenerationToolName(settings, step), /invoke_subagent.*image-generator/);
  }
  const codex = loadWorkflowEnvironment({ part_outline_image_model: 'codex-native' }, root);
  assert.equal(imageGenerationToolName(codex, 'part_outline'), '`image_gen.imagegen`');
  assert.equal(imageGenerationToolName(loadWorkflowEnvironment({ part_outline_image_model: 'gemini-nano-banana-3' }, root), 'part_outline'), '`imagegen`');
  assert.throws(() => validateImageSelection(loadWorkflowEnvironment({ part_outline_image_model: 'agy-native' }, root), 'part_outline'), /Antigravity harness/);
  const invalidProvider = [
    { AGY_ADC_AUTH: 'true' },
    { AGY_ADC_AUTH: '1' },
    { GEMINI_API_KEY: 'fixture' },
    { GOOGLE_API_KEY: 'fixture' },
    { GOOGLE_GEMINI_BASE_URL: 'https://fixture.invalid' },
    { agv_protocol: 'vertex', GOOGLE_CLOUD_PROJECT: 'fixture-project' },
    { agv_api_key: 'fixture', agv_base_url: 'https://fixture.invalid' },
    { AGY_LLM_GATEWAY_API_KEY: 'fixture', AGY_LLM_GATEWAY_URL: 'https://fixture.invalid' },
  ];
  for (const credentials of invalidProvider) {
    assert.throws(() => validateImageSelection(loadWorkflowEnvironment({ ...configuration, ...credentials }, root), 'part_outline'), /订阅登录/);
  }
  assert.throws(() => validateImageSelection(settings, 'part_outline', { harness: 'agv', model: 'vendor-model' }), /Gemini/);
  assert.throws(() => validateImageSelection(codex, 'part_outline', { harness: 'agv', model: 'gemini-4-hydrogen' }), /Codex/);
  assert.throws(() => validateImageSelection(codex, 'part_outline', { harness: 'codex', model: 'vendor-model' }), /GPT/);
  for (const config of [
    { OPENAI_API_KEY: 'fixture' },
    { CODEX_API_KEY: 'fixture' },
    { OPENAI_BASE_URL: 'https://fixture.invalid' },
    { CHATGPT_BASE_URL: 'https://fixture.invalid' },
    { codex_api_key: 'fixture', codex_base_url: 'https://fixture.invalid/v1' },
  ]) {
    assert.throws(() => validateImageSelection(loadWorkflowEnvironment({
      part_outline_image_model: 'codex-native', ...config,
    }, root), 'part_outline'), /订阅路线/);
  }
});

test('native image handoff rejects outside, stale and mislabeled files, and is idempotent', async t => {
  const root = await fixture(t);
  const data = join(root, 'data'), workspace = join(root, 'workspace'), saved: string[] = [];
  await mkdir(data);
  const delivery = await agyImageDelivery(workspace, data, async ({ savedPath }) => { saved.push(savedPath); });
  const abort = new AbortController().signal;
  const call = (path: string) => delivery.tool.execute({ path }, abort);
  const source = join(delivery.directory, 'image.png');
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="4"><rect width="3" height="2"/></svg>')).png().toBuffer();
  await writeFile(source, png);
  const outside = join(root, 'reference.png');
  await writeFile(outside, png);
  await assert.rejects(call(outside), /路径不在/);
  const stale = join(data, 'old.png');
  await writeFile(stale, png);
  await utimes(stale, new Date(0), new Date(0));
  await assert.rejects(call(stale), /不能提交以前/);
  const jpeg = join(delivery.directory, 'not-png.png');
  await sharp(png).jpeg().toFile(jpeg);
  await assert.rejects(call(jpeg), /须为 PNG/);
  await assert.rejects(validatedNativePng(jpeg, true), /须为 PNG/);
  assert.deepEqual(await validatedNativePng(source, true), png);
  const allTransparent = join(delivery.directory, 'empty.png');
  await sharp({ create: { width: 5, height: 4, channels: 4, background: '#0000' } }).png().toFile(allTransparent);
  await assert.rejects(validatedNativePng(allTransparent, true), /前景/);
  const [first, duplicate] = await Promise.all([call(source), call(source)]);
  assert.deepEqual(first, duplicate);
  assert.equal(saved.length, 1);
  assert.deepEqual(await readFile(saved[0]), png);
});

test('dispatcher resolves the tool-name variable and records the native AGY image through the CLI bridge', async t => {
  const root = await fixture(t);
  const png = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="5" height="4"><rect width="3" height="2"/></svg>')).png().toBuffer();
  const executable = await executableFixture(root, 'agy', `const fs = require('node:fs');
const path = require('node:path');
if (process.argv.includes('login') && process.argv.includes('--status')) process.exit(0);
(async () => {
  let line = '';
  for await (const chunk of process.stdin) line += chunk;
  const text = JSON.parse(line).message.content[0].text;
  if (!text.includes('invoke_subagent') || !text.includes('image-generator') || text.includes('{image_generation_tool_name}')) throw Error(text);
  const req = async (method, params) => (await (await fetch(process.env.LAYERING_MCP_URL, {
    method: 'POST', headers: { authorization: 'Bearer ' + process.env.LAYERING_MCP_TOKEN },
    body: JSON.stringify({ id: 1, method, params }),
  })).json()).result;
  const tools = (await req('tools/list')).tools;
  const delivery = tools.find(t => t.name === 'deliver_agy_image');
  if (!delivery || !tools.some(t => t.name === 'report_blocker') || tools.some(t => t.name === 'submit_review') || !tools.some(t => t.name === 'video_view')) throw Error(JSON.stringify(tools));
  if (text.includes('TypeName') || text.includes('本轮指定交付目录：')) throw Error(text);
  const directory = delivery.description.split('本轮指定交付目录：').at(-1);
  const artifact = path.join(directory, 'native.png');
  fs.writeFileSync(artifact, Buffer.from('${png.toString('base64')}', 'base64'));
  const result = await req('tools/call', { name:'deliver_agy_image', arguments:{path: artifact} });
  if (result.isError) throw Error(result.content[0].text);
  console.log(JSON.stringify({ event:'init', conversation_id:'parent-id' }));
  console.log(JSON.stringify({ event:'step_update', step_update:{ conversation_id:'parent-id', step_index:2, state:'DONE', step_type:'tool', subagent_info:{conversation_id:'child-id'} } }));
  console.log(JSON.stringify({ event:'result', result:{ conversation_id:'parent-id', status:'SUCCESS', response:'done' } }));
})().catch(error => { console.error(error);process.exitCode=1; });
`);
  const settings = loadWorkflowEnvironment({ ...configuration, HOME: root, agv_path: executable }, root);
  const received: string[] = [];
  const agents = new AgentDispatcher({ cwd: root, environment: settings });
  const result = await agents.run({ step: 'part_outline', name: 'native fixture',
    prompt: '工具：{image_generation_tool_name}',
    onImageSaved: async ({ savedPath }) => { received.push(savedPath); } });
  assert.equal(result.threadId, 'parent-id');
  assert.deepEqual(result.images.map(image => image.savedPath), received);
  assert.equal(received.length, 1);
  assert.deepEqual(await readFile(received[0]), png);
});

test('AGY startup probes login once for native images and skips it for a separate image API', async t => {
  const root = await fixture(t);
  const agv_path = await executableFixture(root, 'agy', `
    if (process.argv.includes('--version')) console.log('agy 1.2.3');
    else if (process.argv.slice(2).join(' ') === 'login --status') {
      require('node:fs').appendFileSync(process.env.CAPTURE, 'login\\n');
      process.exit(process.env.SIGNED_IN === 'yes' ? 0 : 1);
    } else process.exit(2);
  `);
  const env = { ...configuration, agv_path, CAPTURE: join(root, 'logins') };
  await assert.rejects(preflightAgentSteps(loadWorkflowEnvironment(env, root), ['part_outline']), /没有可验证的账号登录/);
  await preflightAgentSteps(loadWorkflowEnvironment({ ...env, SIGNED_IN: 'yes' }, root), ['part_outline', 'clothing_outline']);
  await preflightAgentSteps(loadWorkflowEnvironment({ ...env, part_outline_image_model: 'gpt-image-2.5-flare',
    openai_image_base_url: 'https://images.example/v1', openai_image_api_key: 'fixture' }, root), ['part_outline']);
  assert.equal(await readFile(env.CAPTURE, 'utf8'), 'login\nlogin\n');
});

test('AGY must actually be signed in on the effective CLI environment', async t => {
  const root = await fixture(t);
  const executable = await executableFixture(root, 'agy-login', `process.exit(process.argv.slice(2).join(' ') === 'login --status' && process.env.FIXTURE_LOGIN === 'yes' ? 0 : 1);
`);
  const signal = AbortSignal.timeout(5000);
  await verifyAgySubscriptionLogin(executable, root, { FIXTURE_LOGIN: 'yes' }, signal);
  await assert.rejects(verifyAgySubscriptionLogin(executable, root, {}, signal), /没有可验证的账号登录/);
});

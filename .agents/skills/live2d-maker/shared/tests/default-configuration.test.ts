import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm, access, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { imageSteps, modelSlotKey, modelSlots, stepModelSlots } from '../agents/models.ts';
import { validateImageSelection } from '../agents/images.ts';
import { requireVideoApi } from '../video.ts';
import { validateProviderModel } from '../agents/providers.ts';

const templateUrl = new URL('../../example.env', import.meta.url);
const replace = (text:string, key:string, value:string) => text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`);
async function fixture(t:{after(fn:()=>Promise<unknown>):void}) {
  const root=await mkdtemp(join(tmpdir(),'skill-defaults-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('absent and blank settings use the subscription defaults without writing a local configuration', async t => {
  const root = await fixture(t);
  const local = join(root, '.env');
  const initial = loadWorkflowEnvironment({}, root);
  await assert.rejects(access(local), { code: 'ENOENT' });
  const blank = "preparation_agent_model='   '\ndefault_image_model=\ncodex_api_key=\ncodex_base_url=\n";
  await writeFile(local, blank);
  const settings = loadWorkflowEnvironment({ preparation_agent_model: ' ', default_image_model: '', codex_api_key: ' ' }, root);
  assert.deepEqual(settings.stepModels, initial.stepModels);
  assert.deepEqual(settings.stepImages, initial.stepImages);
  assert.equal(settings.providers!.codex.connection, 'inherited');
  assert.deepEqual(settings.codex.config, {});
  assert.deepEqual(settings.imageApis, {});
  for (const model of Object.values(settings.stepModels)) assert.equal(model.harness, 'codex');
  for (const step of imageSteps()) {
    assert.equal(settings.stepImages[step], 'codex-native');
    validateImageSelection(settings, step);
  }
  assert.equal(await readFile(local, 'utf8'), blank);
});

test('copying the Gemini preset selects agy for every role and every native image step', async t => {
  const root = await fixture(t);
  await copyFile(new URL('../../references/gemini.example.env', import.meta.url), join(root, '.env'));
  const settings = loadWorkflowEnvironment({}, root);
  assert.equal(settings.providers!.agv.connection, 'inherited');
  assert.deepEqual(settings.imageApis, {});
  assert.equal(settings.videoApi, undefined);
  for (const model of Object.values(settings.stepModels)) {
    assert.equal(model.harness, 'agv');
    assert.ok(['gemini-4-neon', 'gemini-4-hydrogen'].includes(model.model));
    validateProviderModel(settings.providers, model);
  }
  for (const step of ['part_outline', 'clothing_outline'] as const) {
    assert.equal(settings.stepModels[step].model, 'gemini-4-hydrogen');
    assert.equal(settings.stepModels[step].effort, 'high');
  }
  assert.equal(settings.stepModels.nine_axis_head.model, 'gemini-4-neon');
  for (const step of imageSteps()) {
    assert.equal(settings.stepImages[step], 'agy-native');
    validateImageSelection(settings, step);
  }
});

test('Claude and Gemini roles inherit CLI login without enabling a gateway or changing image services', async t => {
  const root = await fixture(t);
  await writeFile(join(root, '.env'), 'claude_api_key=\nclaude_base_url=\nagv_api_key=\nagv_base_url=\n');
  const settings = loadWorkflowEnvironment({
    part_groups_agent_model: 'claude-sonnet-5-5-high', part_draw_agent_model: 'gemini-4-argon-high',
    part_outline_image_model: 'agy-native', openai_image_base_url: 'https://image.example/v1', google_image_api_key: 'fixture',
  }, root);
  assert.equal(settings.stepModels.part_initial_groups.harness, 'claude');
  assert.equal(settings.stepModels.part_outline.harness, 'agv');
  for (const harness of ['claude', 'agv'] as const) {
    assert.equal(settings.providers![harness].connection, 'inherited');
    assert.equal(settings.providers![harness].apiKey, undefined);
  }
  for (const key of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'AGY_LLM_GATEWAY_URL', 'AGY_LLM_GATEWAY_API_KEY']) {
    assert.equal(settings.env[key], undefined);
  }
  validateImageSelection(settings, 'part_initial_groups');
  validateImageSelection(settings, 'part_outline');
  assert.equal(settings.stepImages.part_simplify, 'codex-native');
  validateImageSelection(settings, 'part_simplify');
  settings.stepImages.part_simplify = 'gpt-image-2.5-flare';
  assert.throws(() => validateImageSelection(settings, 'part_simplify'), /openai/);
});

test('blank connection defaults block only consumers of the corresponding service', async t => {
  const root = await fixture(t);
  let template = await readFile(templateUrl, 'utf8');
  for (const key of ['codex_base_url', 'claude_base_url', 'agv_protocol', 'google_image_protocol']) {
    template = replace(template, key, '');
  }
  await writeFile(join(root, 'example.env'), template);
  const settings = loadWorkflowEnvironment({ claude_api_key: 'fixture', part_groups_agent_model: 'claude-sonnet-5-5-high',
    agv_api_key: 'fixture', agv_base_url: 'https://example.invalid', part_depth_agent_model: 'gemini-4-argon-high',
    part_simplify_image_model: 'gemini-nano-banana-2.1' }, root);
  validateProviderModel(settings.providers, settings.stepModels.part_outline);
  validateImageSelection(settings, 'part_outline');
  assert.throws(() => validateProviderModel(settings.providers, settings.stepModels.part_children), /claude_base_url/);
  assert.throws(() => validateProviderModel(settings.providers, settings.stepModels.part_occlusion), /agv_protocol/);
  assert.throws(() => validateImageSelection(settings, 'part_simplify'), /google_image_protocol/);
});

test('blank video defaults have no code fallback and are required only when using the service', async t => {
  const root = await fixture(t);
  const template = replace(replace(await readFile(templateUrl, 'utf8'), 'video_provider', ''), 'nine_axis_view_video_model', '');
  await writeFile(join(root, 'example.env'), template);
  const connection = { video_base_url: 'https://video.example/v1', video_api_key: 'fixture' };
  const settings = loadWorkflowEnvironment(connection, root);
  assert.equal(settings.videoApi, undefined);
  assert.throws(() => requireVideoApi(settings), /video_provider、nine_axis_view_video_model/);
  await writeFile(join(root, '.env'), 'video_provider=openai\nnine_axis_view_video_model=custom-video\n');
  assert.equal(requireVideoApi(loadWorkflowEnvironment(connection, root)).model, 'custom-video');
});

test('the skill template drives missing .env, missing role keys, standalone agents and image defaults on each load', async t => {
  const root=await fixture(t);
  let template=await readFile(templateUrl,'utf8');
  for(const slot of modelSlots)template=replace(template,modelSlotKey(slot),'gpt-6-astra-high');
  template=replace(template,'default_image_model','gpt-image-2.5-flare');
  template=replace(template,'part_base_subject_image_model','gemini-nano-banana-2.1');
  template=replace(template,'google_image_protocol','openai');
  await writeFile(join(root,'example.env'),template);
  const first=loadWorkflowEnvironment({},root);
  for(const step of Object.keys(stepModelSlots) as (keyof typeof stepModelSlots)[]) {
    assert.equal(first.stepModels[step].model,'gpt-6-astra');assert.equal(first.stepModels[step].effort,'high');
  }
  assert.deepEqual(first.unscopedModel,first.stepModels.part_outline);
  for(const step of imageSteps())assert.equal(first.stepImages[step],
    step==='part_base_subject'?'gemini-nano-banana-2.1':'gpt-image-2.5-flare');
  await assert.rejects(access(join(root,'.env')),{code:'ENOENT'});
  await writeFile(join(root,'.env'),template);
  assert.deepEqual(loadWorkflowEnvironment({},root).stepModels,first.stepModels);
  assert.deepEqual(loadWorkflowEnvironment({},root).stepImages,first.stepImages);
  // Blank startup values do not replace nonempty local settings.
  const explicit=loadWorkflowEnvironment({preparation_agent_model:'gpt-6.1-sol-low',part_base_subject_image_model:''},root);
  assert.equal(explicit.stepModels.part_standardize.model,'gpt-6.1-sol');
  assert.equal(explicit.stepImages.part_base_subject,'gemini-nano-banana-2.1');
  await writeFile(join(root,'.env'),'# partial config\nshadow_agent_model=gpt-6.1-sol-medium\n');
  template=replace(template,'preparation_agent_model','gpt-6.1-sol-xhigh');
  await writeFile(join(root,'example.env'),template);
  const updated=loadWorkflowEnvironment({openai_image_base_url:'https://images.example/v1',openai_image_api_key:'fixture',google_image_base_url:'https://images.example/v1',google_image_api_key:'fixture'},root);
  assert.equal(updated.stepModels.part_standardize.effort,'xhigh');
  assert.equal(updated.stepModels.shadow_mask.effort,'medium');
  assert.equal(updated.stepImages.part_simplify,'gpt-image-2.5-flare');
  assert.equal(updated.imageApis.google?.protocol,'openai');
  assert.equal(await readFile(join(root,'.env'),'utf8'),'# partial config\nshadow_agent_model=gpt-6.1-sol-medium\n');
});

test('invalid or incomplete defaults identify the skill template and preserve the user file', async t => {
  const root=await fixture(t),template=await readFile(templateUrl,'utf8');
  const user='# user settings\n';await writeFile(join(root,'.env'),user);
  await writeFile(join(root,'example.env'),replace(template,'preparation_agent_model',''));
  assert.throws(()=>loadWorkflowEnvironment({},root),Error);
  await writeFile(join(root,'example.env'),replace(template,'default_image_model','unsupported'));
  assert.throws(()=>loadWorkflowEnvironment({},root),Error);
  await writeFile(join(root,'example.env'),template.replace(/^raster_step01_image_model=[^\r\n]*\r?\n/m,''));
  assert.throws(()=>loadWorkflowEnvironment({},root),Error);
  assert.equal(await readFile(join(root,'.env'),'utf8'),user);
});

test('all scalar runtime defaults come from the template and partial local settings retain those defaults',async t=>{
 const root=await fixture(t);let template=await readFile(templateUrl,'utf8');
 for(const [key,value] of Object.entries({agv_image_compact_threshold:'12',codex_request_compact_mib:'4',claude_image_deduplicate:'true',krita_max_instances:'7'}))template=replace(template,key,value);
 await writeFile(join(root,'example.env'),template);await writeFile(join(root,'.env'),'# partial\n');
 const actual=loadWorkflowEnvironment({},root);
 assert.equal(actual.imageBudgets!.agv.images,12);assert.equal(actual.imageBudgets!.codex.bytes,4*1048576);assert.equal(actual.imageBudgets!.claude.deduplicate,true);
 assert.equal(actual.env.krita_max_instances,'7');
 await writeFile(join(root,'.env'),'agv_image_compact_threshold=8\nclaude_image_deduplicate=false\n');
 const local=loadWorkflowEnvironment({agv_image_compact_threshold:'9'},root);assert.equal(local.imageBudgets!.agv.images,9);assert.equal(local.imageBudgets!.claude.deduplicate,undefined);
 await writeFile(join(root,'example.env'),template.replace(/^video_api_key=[^\r\n]*\r?\n/m,''));assert.throws(()=>loadWorkflowEnvironment({},root),Error);
});

test('an installed skill without its template fails immediately rather than inventing defaults',async t=>{
 const root=await fixture(t),shared=join(root,'shared');await mkdir(shared);
 for(const name of ['default-configuration.ts','configuration-sources.ts','paths.ts'])await copyFile(new URL('../'+name,import.meta.url),join(shared,name));
 const installed=await import(pathToFileURL(join(shared,'default-configuration.ts')).href);
 assert.throws(()=>installed.readDefaultConfiguration(),Error);
});

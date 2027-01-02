import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse as parseToml } from 'smol-toml';
import { createFunctionToolSession } from '../codex/tool-agent.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { fakeDebug } from './fake-codex.ts';

test('Codex checks video once per section, including slow and failed discovery, and isolates the official connector', { timeout: 30_000 }, async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'codex-profile-wire-')); t.after(() => rm(root, { recursive: true, force: true }));
  const native = join(root, 'native'), capture = join(root, 'launches.jsonl'), executable = join(root, 'codex.mjs');
  await mkdir(native); await writeFile(join(native, 'auth.json'), '{"fixture":"credential"}');
  await writeFile(join(native, 'AGENTS.md'), 'private agent instructions');
  await writeFile(join(native, 'config.toml'), 'developer_instructions="private instructions"\napps.personal.enabled=true');
  await writeFile(executable, `#!${process.execPath}
import {createInterface} from 'node:readline';
import {appendFile,readFile,readdir,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const args=process.argv.slice(2);
await appendFile(${JSON.stringify(capture)},JSON.stringify({args,profile:process.env.CODEX_HOME})+'\\n');
${fakeDebug()}
const emit=m=>console.log(JSON.stringify(m));
let threadId;
for await(const line of createInterface({input:process.stdin})){
 const m=JSON.parse(line);
 if(m.method==='initialize')emit({id:m.id,result:{}});
 if(m.method==='app/installed'){
  const inventory=process.env.TEST_VIDEO;
  if(m.params.forceRefresh!==true||args.at(-1)!=='apps.connector_openai_video_tool.tools.get_metadata.enabled=false')throw Error('invalid discovery');
  await appendFile(${JSON.stringify(capture)},JSON.stringify({inventory})+'\\n');
  if(inventory==='slow')await new Promise(resolve=>setTimeout(resolve,5200));
  if(inventory==='error'){emit({id:m.id,error:{code:-32603,message:'inventory unavailable'}});continue;}
  const apps=inventory==='absent'?[]:[{id:'connector_openai_video_tool',enabled:true,callable:true}];
  emit({id:m.id,result:{apps}});
 }
 if(m.method==='thread/start'||m.method==='thread/resume'){
  threadId=m.params.threadId??'thread-'+(await readdir(process.env.CODEX_HOME)).filter(p=>p.startsWith('saved-')).length;
  const saved=join(process.env.CODEX_HOME,'saved-'+threadId);
  if(m.method==='thread/resume')await readFile(saved);
  await writeFile(saved,'native history');
  await appendFile(${JSON.stringify(capture)},JSON.stringify({method:m.method,config:m.params.config,tools:m.params.dynamicTools,profile:process.env.CODEX_HOME})+'\\n');
  if(m.method==='thread/resume'&&await realpath(m.params.path)!==await realpath(saved))throw Error('resume did not select private history');
  emit({id:m.id,result:{thread:{id:threadId,path:m.method==='thread/resume'?null:saved}}});
 }
 if(m.method==='turn/start'){
  emit({id:m.id,result:{turn:{id:'turn',status:'inProgress'}}});
  emit({method:'item/completed',params:{threadId,turnId:'turn',item:{type:'agentMessage',text:'done'}}});
  emit({method:'turn/completed',params:{threadId,turn:{id:'turn',status:'completed'}}});
 }
}
`, { mode: 0o700 });
  const settings = (mode: string) => {
    const env = loadWorkflowEnvironment({ CODEX_HOME: native, TEST_VIDEO: mode }, root);
    env.codex.codexPathOverride = executable;
    return env;
  };
  const environment = settings('slow');
  const options = { environment, codexPathOverride: executable, cwd: root, logDirectory: join(root, 'agents'),
    configOverrides: ['apps.personal.enabled=true', 'features.apps=false'],
    config: { model_provider: 'fixture', model_providers: { fixture: { name: 'Fixture', base_url: 'https://fixture.invalid/v1', wire_api: 'responses' } },
      apps: { personal: { enabled: true } }, 'apps._default.enabled': true,
      features: { apps: false, plugins: true, hooks: true, memories: true }, project_doc_max_bytes: 9999, 'skills.include_instructions': true } };
  const task = { name: 'profile', cwd: root, outputDirectory: 'step', prompt: 'formal workflow task' };
  const preview = { ...task, tools: [{ name: 'view_rig', description: 'preview', inputSchema: { type: 'object' },
    async execute() { return { success: true, contentItems: [] }; } }] };
  const first = createFunctionToolSession(options);
  let id: string;
  try { id = (await first.run(task, t.signal)).threadId!; } finally { await first.close(); }
  const resumed = createFunctionToolSession(options, id);
  try { assert.equal((await resumed.run(task, t.signal)).threadId, id); } finally { await resumed.close(); }
  assert.match(JSON.parse(await readFile(join(root, 'agents/sessions.json'), 'utf8'))[id].rollout, /saved-thread/);
  const again = createFunctionToolSession(options);
  try { await again.run(preview, t.signal); } finally { await again.close(); }
  const absent = settings('absent');
  const fresh = createFunctionToolSession({ ...options, environment: absent });
  try { await fresh.run(preview, t.signal); } finally { await fresh.close(); }
  const failed = settings('error');
  const unavailable = createFunctionToolSession({ ...options, environment: failed });
  try { await unavailable.run(preview, t.signal); } finally { await unavailable.close(); }
  const launches = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const servers = launches.filter(row => row.args?.[0] === 'app-server');
  assert.equal(servers.length, 5);
  assert.deepEqual(launches.flatMap(row => row.inventory ?? []), ['slow', 'absent', 'error']);
  assert.equal(servers[0].profile, servers[1].profile); assert.notEqual(servers[0].profile, servers[2].profile);
  assert.ok(servers.every(row => row.profile.startsWith(join(root, 'agents'))));
  assert.ok(launches.filter(row => row.args).every(row => row.profile !== native));
  for (const row of servers) assert.ok(row.args.includes('model_provider="fixture"'));
  const threads = launches.filter(row => row.config);
  assert.deepEqual(threads.map(row => row.method), ['thread/start', 'thread/resume', 'thread/start', 'thread/start', 'thread/start']);
  assert.ok(threads.every(row => !Object.keys(row.config).some(key => key.startsWith('mcp_servers.'))));
  assert.deepEqual(threads.map(row => row.tools.map((t: { name: string }) => t.name)), [
    ['report_blocker'], ['report_blocker'], ['view_rig', 'report_blocker'],
    ['view_rig', 'report_blocker', 'video_view'], ['view_rig', 'report_blocker'],
  ]);
  const video = threads[3].tools.find((tool: { name: string }) => tool.name === 'video_view');
  assert.equal(video.type, 'function');
  assert.ok(video.description && video.inputSchema.properties.fps);
  for (const [index, row] of threads.entries()) {
    assert.equal(row.config.project_doc_max_bytes, 0); assert.equal(row.config['skills.include_instructions'], false);
    for (const key of ['plugins', 'hooks', 'memories']) assert.equal(row.config['features.' + key], false);
    const expected = {
      _default: { enabled: false },
      connector_openai_video_tool: { enabled: true, omit_tools_from: ['deferred'], default_tools_enabled: false,
        tools: { get_metadata: { enabled: true }, video_view: { enabled: true } } },
    };
    const args = servers[index].args.filter((arg: string) => /^(apps\.|features\.)/.test(arg));
    if ([0, 3, 4].includes(index)) assert.equal(args.pop(), 'apps.connector_openai_video_tool.tools.get_metadata.enabled=false');
    const entries = Object.entries(row.config).filter(([key]) => key.startsWith('apps.') || key.startsWith('features.'));
    const fromThread = entries.map(([key, value]) => key + '=' + JSON.stringify(value));
    for (const source of [await readFile(join(row.profile, 'config.toml'), 'utf8'), args.join('\n'), fromThread.join('\n')]) {
      // Compare the same JSON values as the app-server wire protocol, without TOML table prototypes.
      const config = JSON.parse(JSON.stringify(parseToml(source)));
      assert.equal(config.features.apps, true);
      assert.equal(config.features.plugins, false);
      assert.deepEqual(config.apps, expected);
    }
  }
  assert.equal(await readFile(join(native, 'auth.json'), 'utf8'), '{"fixture":"credential"}');
  assert.equal(await readFile(join(servers[0].profile, 'auth.json'), 'utf8'), '{"fixture":"credential"}');
  await assert.rejects(readFile(join(servers[0].profile, 'AGENTS.md')), { code: 'ENOENT' });
});

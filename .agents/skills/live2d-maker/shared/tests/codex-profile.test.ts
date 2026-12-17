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

test('Codex isolates profiles and grants only video reading with or without preview tools on start and resume', { timeout: 10_000 }, async t => {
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
 if(m.method==='mcpServerStatus/list'){
  if(m.params.connectorId!=='connector_openai_video_tool'||m.params.serverName!=='codex_apps')throw Error('unfiltered lookup');
  const n=(await readFile(${JSON.stringify(capture)},'utf8')).trim().split('\\n').map(line=>JSON.parse(line)).filter(r=>r.args?.[0]==='app-server').length;
  const tools=n<=2?['get_metadata','video_view']:['get_metadata'];
  emit({id:m.id,result:{data:n===3?[]:[{name:'codex_apps',tools:Object.fromEntries(tools.map(name=>[name,{name:'video_understanding.'+name}]))}]}});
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
  const environment = loadWorkflowEnvironment({ CODEX_HOME: native }, root);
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
  const fresh = createFunctionToolSession(options);
  try { await fresh.run(preview, t.signal); } finally { await fresh.close(); }
  const launches = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const servers = launches.filter(row => row.args?.[0] === 'app-server');
  assert.equal(servers.length, 3);
  assert.equal(servers[0].profile, servers[1].profile); assert.notEqual(servers[0].profile, servers[2].profile);
  assert.ok(servers.every(row => row.profile.startsWith(join(root, 'agents'))));
  assert.ok(launches.filter(row => row.args).every(row => row.profile !== native));
  for (const row of servers) assert.ok(row.args.includes('model_provider="fixture"'));
  const threads = launches.filter(row => row.config);
  assert.deepEqual(threads.map(row => row.method), ['thread/start', 'thread/resume', 'thread/start']);
  assert.ok(threads.every(row => !Object.keys(row.config).some(key => key.startsWith('mcp_servers.'))));
  assert.deepEqual(threads.map(row => row.tools.map((t: { name: string }) => t.name)), [['report_blocker'], ['report_blocker'], ['view_rig', 'report_blocker', 'video_view']]);
  const video = threads[2].tools.find((tool: { name: string }) => tool.name === 'video_view');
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

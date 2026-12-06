import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCliTask } from '../agents/cli.ts';
import { parseAgentModel } from '../agents/models.ts';
import { AgentRuntime, recoverableAgentError } from '../agents/runtime.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';

for (const harness of ['claude', 'agv'] as const) test(harness + ': resume preserves schema and artifacts and rejects a silently replaced session', { timeout: 10_000 }, async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'cli-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'cli.mjs'), capture = join(root, 'capture.jsonl');
  await writeFile(executable, `#!${process.execPath}
import {appendFile} from 'node:fs/promises';
const args=process.argv.slice(2), resume=args.indexOf(${JSON.stringify(harness === 'claude' ? '--resume' : '--conversation')});
const id=process.env.TEST_WRONG_SESSION==='true'?'unexpected-session':resume<0?'saved-session':args[resume+1];
let input='';for await(const chunk of process.stdin)input+=chunk;
await appendFile(${JSON.stringify(capture)},JSON.stringify({args,input})+'\\n');
console.log(JSON.stringify(${harness === 'claude'
    ? "{type:'result',session_id:id,result:'done'}"
    : "{event:'result',result:{conversation_id:id,status:'SUCCESS',response:'done'}}"}));
`, { mode: 0o700 });
  const env = { [`${harness}_path`]: executable, CLAUDE_CONFIG_DIR: join(root, 'empty-user') };
  const settings = loadWorkflowEnvironment(env, root), options = { cwd: root, logDirectory: join(root, 'agents') };
  const model = parseAgentModel(harness === 'claude' ? 'claude-sonnet-5-5-high' : 'gemini-4-argon-high', 'test');
  const schema = { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] };
  const task = { name: 'resume', prompt: 'continue saved work', cwd: root, outputSchema: schema };
  const first = await runCliTask(task, model, settings, options, new AbortController().signal);
  await writeFile(join(root, 'keep.kra'), 'saved artifact');
  const second = await runCliTask(task, model, settings, options, new AbortController().signal, first.threadId!);
  assert.equal(second.threadId, first.threadId);
  const records = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  for (const record of records) assert.deepEqual(JSON.parse(record.args[record.args.indexOf('--json-schema') + 1]), schema);
  const flag = harness === 'claude' ? '--resume' : '--conversation';
  assert.equal(records[1].args[records[1].args.indexOf(flag) + 1], first.threadId);
  if (harness === 'claude') assert.match(records[1].args[records[1].args.indexOf('--disallowedTools') + 1], /ScheduleWakeup.*CronCreate/);
  const wrong = loadWorkflowEnvironment({ ...env, TEST_WRONG_SESSION: 'true' }, root);
  await assert.rejects(runCliTask(task, model, wrong, options, new AbortController().signal, first.threadId!), error => {
    assert.equal(recoverableAgentError(error), 'unavailableSession'); return true;
  });
  assert.equal(await readFile(join(root, 'keep.kra'), 'utf8'), 'saved artifact');
});

for (const harness of ['claude', 'agv'] as const) test(harness + ': changing native login updates the next turn of the same session', { timeout: 10_000 }, async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'cli-credential-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const native = join(root, 'native'), app = join(native, 'antigravity-cli');
  await mkdir(app, { recursive: true });
  const names = harness === 'claude' ? ['.credentials.json'] : ['oauth_creds.json', 'google_accounts.json', 'antigravity-cli/jetski_state.pbtxt'];
  for (const name of names) await writeFile(join(native, name), 'first:' + name);
  const executable = join(root, 'cli.mjs'), capture = join(root, 'capture.jsonl');
  await writeFile(executable, `#!${process.execPath}
import {appendFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
const args=process.argv.slice(2), flag=${JSON.stringify(harness === 'claude' ? '--resume' : '--conversation')};
const at=args.indexOf(flag), id=at<0?'saved-session':args[at+1];
let input='';for await(const chunk of process.stdin)input+=chunk;
const root=process.env[${JSON.stringify(harness === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'ANTIGRAVITY_GEMINI_DIR')}];
const names=${JSON.stringify(names)}, values=[];
for(const name of names)try{values.push(await readFile(join(root,name),'utf8'));}catch(e){if(e.code==='ENOENT')values.push(null);else throw e;}
await appendFile(${JSON.stringify(capture)},JSON.stringify({id,root,values})+'\\n');
console.log(JSON.stringify(${harness === 'claude' ? "{type:'result',session_id:id,result:'done'}" : "{event:'result',result:{conversation_id:id,status:'SUCCESS',response:'done'}}"}));
`, { mode: 0o700 });
  const env = { [`${harness}_path`]: executable, CLAUDE_CONFIG_DIR: native, ANTIGRAVITY_GEMINI_DIR: native, ANTIGRAVITY_APP_DATA_DIR: app };
  const settings = loadWorkflowEnvironment(env, root), options = { cwd: root, logDirectory: join(root, 'agents') };
  const model = parseAgentModel(harness === 'claude' ? 'claude-sonnet-5-5-high' : 'gemini-4-argon-high', 'test');
  const task = { name: 'resume', prompt: 'continue', cwd: root };
  const first = await runCliTask(task, model, settings, options, new AbortController().signal);
  for (const name of names) await writeFile(join(native, name), 'second:' + name);
  const second = await runCliTask(task, model, settings, options, new AbortController().signal, first.threadId!);
  const beforeRefresh = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  for (const name of names) await writeFile(join(beforeRefresh[1].root, name), 'refreshed:' + name);
  const third = await runCliTask(task, model, settings, options, new AbortController().signal, second.threadId!);
  await rm(join(native, names[0]));
  const fourth = await runCliTask(task, model, settings, options, new AbortController().signal, third.threadId!);
  const records = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(records.every(record => record.id === first.threadId && record.root === records[0].root));
  assert.deepEqual(records[0].values, names.map(name => 'first:' + name));
  assert.deepEqual(records[1].values, names.map(name => 'second:' + name));
  assert.deepEqual(records[2].values, names.map(name => 'refreshed:' + name));
  assert.deepEqual(records[3].values, names.map((name, i) => i ? 'refreshed:' + name : null));
  assert.equal(fourth.threadId, first.threadId);
});

for (const harness of ['claude', 'agv'] as const) test(harness + ': unknown failure backs off and resumes the saved session', { timeout: 10_000 }, async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'cli-unknown-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'cli.mjs'), capture = join(root, 'capture.jsonl'), artifact = join(root, 'keep.kra');
  await writeFile(artifact, 'saved artifact');
  await writeFile(executable, `#!${process.execPath}
import {appendFile,readFile} from 'node:fs/promises';
const args=process.argv.slice(2), flag=${JSON.stringify(harness === 'claude' ? '--resume' : '--conversation')};
const at=args.indexOf(flag), id=at<0?'saved-session':args[at+1];
let input='';for await(const chunk of process.stdin)input+=chunk;
let first=false;try{await readFile(${JSON.stringify(capture)});}catch(e){if(e.code==='ENOENT')first=true;else throw e;}
await appendFile(${JSON.stringify(capture)},JSON.stringify({args,input,id})+'\\n');
console.log(JSON.stringify(${harness === 'claude'
    ? "first?{type:'result',session_id:id,is_error:true,subtype:'error_during_execution',result:'opaque provider failure'}:{type:'result',session_id:id,result:'done'}"
    : "{event:'result',result:{conversation_id:id,status:first?'ERROR':'SUCCESS',...(first?{error:'opaque provider failure'}:{response:'done'})}}"}));
if(first)process.exitCode=1;
`, { mode: 0o700 });
  const settings = loadWorkflowEnvironment({ [`${harness}_path`]: executable, CLAUDE_CONFIG_DIR: join(root, 'empty-user') }, root);
  const selectedModel = parseAgentModel(harness === 'claude' ? 'claude-sonnet-5-5-high' : 'gemini-4-argon-high', 'test');
  const waits: number[] = [];
  const agents = new AgentDispatcher({ environment: settings, selectedModel, cwd: root, logDirectory: join(root, 'agents'), runtime: new AgentRuntime(1, async ms => { waits.push(ms); }, () => 1) });
  const session = agents.createSession();
  try {
    const result = await session.run({ name: 'unknown', prompt: 'continue saved work', cwd: root });
    assert.equal(result.text, 'done'); assert.equal(result.threadId, 'saved-session');
    assert.deepEqual(waits, [5000]);
    const records = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(records.length, 2);
    const flag = harness === 'claude' ? '--resume' : '--conversation';
    assert.equal(records[1].args[records[1].args.indexOf(flag) + 1], 'saved-session');
    assert.equal(await readFile(artifact, 'utf8'), 'saved artifact');
  } finally { await session.close(); }
});

test('agv: macOS subscription links Library/Keychains only when inheriting subscription, and native AGY_ADC_AUTH preserves default ADC path', { timeout: 10_000 }, async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'agv-auth-isolation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hostHome = join(root, 'host-home');
  const hostKeychains = join(hostHome, 'Library', 'Keychains');
  const hostAppData = join(hostHome, 'AppData', 'Roaming');
  const hostGcloud = process.platform === 'win32' ? join(hostAppData, 'gcloud') : join(hostHome, '.config', 'gcloud');
  const adcFile = join(hostGcloud, 'application_default_credentials.json');
  await mkdir(hostKeychains, { recursive: true });
  await mkdir(hostGcloud, { recursive: true });
  await writeFile(adcFile, JSON.stringify({ project_id: 'fixture-project' }));

  const executable = join(root, 'agy.mjs'), capture = join(root, 'capture.jsonl');
  await writeFile(executable, `#!${process.execPath}
import { appendFile, lstat, readlink } from 'node:fs/promises';
import { join } from 'node:path';
const args = process.argv.slice(2);
const at = args.indexOf('--conversation'), id = at < 0 ? 'saved-session' : args[at + 1];
let input = ''; for await (const chunk of process.stdin) input += chunk;
const target = join(process.env.HOME, 'Library', 'Keychains');
let keychainLink = null;
try { if ((await lstat(target)).isSymbolicLink()) keychainLink = await readlink(target); } catch (e) { if (e.code !== 'ENOENT') throw e; }
await appendFile(${JSON.stringify(capture)}, JSON.stringify({
  id, home: process.env.HOME, keychainLink,
  adcAuth: process.env.AGY_ADC_AUTH ?? null,
  googleCreds: process.env.GOOGLE_APPLICATION_CREDENTIALS ?? null,
}) + '\\n');
console.log(JSON.stringify({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: 'done' } }));
`, { mode: 0o700 });

  const options = { cwd: root, logDirectory: join(root, 'agents') };
  const model = parseAgentModel('gemini-4-hydrogen-medium', 'test');
  const task = { name: 'agv-auth', prompt: 'continue', cwd: root };

  const baseEnv = { agv_path: executable, HOME: hostHome, USERPROFILE: hostHome, APPDATA: hostAppData };

  // 1. Inherited subscription: on macOS exposes host Library/Keychains symlink.
  const subEnv = loadWorkflowEnvironment(baseEnv, root);
  const first = await runCliTask(task, model, subEnv, options, new AbortController().signal);

  // 2. Same session switches to native AGY_ADC_AUTH=true: resolves host ADC and removes Keychains symlink.
  const nativeAdcEnv = loadWorkflowEnvironment({ ...baseEnv, AGY_ADC_AUTH: 'true' }, root);
  const second = await runCliTask(task, model, nativeAdcEnv, options, new AbortController().signal, first.threadId!);

  // 3. Same session switches back to subscription: re-links Library/Keychains on macOS.
  const third = await runCliTask(task, model, subEnv, options, new AbortController().signal, second.threadId!);

  // 4. Same session switches to explicit Vertex ADC protocol: keeps resolved ADC and removes Keychains symlink.
  const vertexEnv = loadWorkflowEnvironment({ ...baseEnv, agv_protocol: 'vertex', GOOGLE_CLOUD_PROJECT: 'fixture-project' }, root);
  const fourth = await runCliTask(task, model, vertexEnv, options, new AbortController().signal, third.threadId!);

  // 5. Same session switches to explicit gateway: removes Keychains symlink too.
  const gatewayEnv = loadWorkflowEnvironment({ ...baseEnv, agv_protocol: 'openai', agv_api_key: 'fixture-key', agv_base_url: 'https://gateway.invalid/v1' }, root);
  const fifth = await runCliTask(task, model, gatewayEnv, options, new AbortController().signal, fourth.threadId!);

  const records = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records.length, 5);
  assert.ok(records.every(r => r.id === first.threadId && r.home === records[0].home));
  assert.equal(fifth.threadId, first.threadId);
  if (process.platform === 'darwin') {
    assert.equal(records[0].keychainLink, hostKeychains);
    assert.equal(records[1].keychainLink, null);
    assert.equal(records[2].keychainLink, hostKeychains);
    assert.equal(records[3].keychainLink, null);
    assert.equal(records[4].keychainLink, null);
  }
  assert.equal(records[1].adcAuth, 'true');
  assert.equal(records[1].googleCreds, adcFile);
  assert.equal(records[3].adcAuth, 'true');
  assert.equal(records[3].googleCreds, adcFile);
});

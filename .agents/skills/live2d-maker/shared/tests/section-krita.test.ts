import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SectionKrita, kritaLimit, kritaSlotsInUse, readKritaRecord } from '../krita/section-krita.ts';
import { BridgeError, submitJob } from '../krita/bridge/client.mjs';
import { createKritaTool } from '../krita/tool.ts';
import { submitReadOnlyJob } from '../krita/prepare-bridge.ts';
import { nodeExecutables } from '../../clothing-part-layering/tests/node-executables.ts';
import type { TestContext } from 'node:test';

// Speaks the bridge protocol without Krita: a job whose source is "crash"
// kills the process; any other job returns its source as the result.
const fakeKrita = `#!/usr/bin/env node
const { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const root = process.env.ASTRA_KRITA_BRIDGE, jobs = join(root, 'jobs');
const attempts = process.env.FAKE_KRITA_ATTEMPTS;
if (attempts) {
  const previous = existsSync(attempts) ? readFileSync(attempts, 'utf8').trim().split('\\n').length : 0;
  appendFileSync(attempts, root + '\\n');
  if (previous < Number(process.env.FAKE_KRITA_FAILURES)) process.exit(17);
}
mkdirSync(jobs, { recursive: true });
writeFileSync(root + '/ready.json.tmp', JSON.stringify({ protocol: 1, pid: process.pid, version: '0.fake', jobs }));
renameSync(root + '/ready.json.tmp', root + '/ready.json');
setInterval(() => {
  if (existsSync(join(root, 'quit'))) process.exit(0);
  for (const name of readdirSync(jobs).filter(name => name.endsWith('.py'))) {
    const source = readFileSync(join(jobs, name), 'utf8').trim();
    if (source === 'crash') process.exit(3);
    if (source === 'crash-once' && !existsSync(attempts + '.ran')) {
      writeFileSync(attempts + '.ran', '1');
      process.exit(3);
    }
    renameSync(join(jobs, name), join(jobs, name + '.done'));
    const result = name.includes('-startup-') ? { startup: true } : source;
    writeFileSync(join(jobs, name.slice(0, -3) + '.json'), JSON.stringify({ ok: true, result, hints: [], dialogs: [] }));
    if (source === 'reply-and-quit') process.exit(3);
  }
}, 20);
`;

async function fixtureKrita(t: TestContext, root: string) {
  nodeExecutables(t);
  const windows = process.platform === 'win32';
  const executable = join(root, windows ? 'bin/krita.cjs' : 'krita');
  if (windows) await Promise.all(['bin', 'lib', 'share/krita'].map(path => mkdir(join(root, path), { recursive: true })));
  await writeFile(executable, fakeKrita);
  await chmod(executable, 0o755);
  return executable;
}

const exists = (path: string) => stat(path).then(() => true, () => false);
const parse = (result: { contentItems: { type: string; text?: string }[] }) => JSON.parse(result.contentItems[0]!.text!);

async function recoveryFixture(t: TestContext, failures: number, onWait?: () => void) {
  const root = await mkdtemp(join(tmpdir(), 'section-krita-recovery-'));
  const krita = await fixtureKrita(t, root), attempts = join(root, 'attempts'), slots = join(root, 'slots');
  const waits: number[] = [];
  const section = new SectionKrita({
    section: root, krita, slotsDirectory: slots,
    env: { ...process.env, DISPLAY: ':fixture', FAKE_KRITA_ATTEMPTS: attempts, FAKE_KRITA_FAILURES: String(failures) },
    sleep: async ms => {
      if (ms >= 2000) { waits.push(ms); onWait?.(); }
      else await new Promise(resolve => setTimeout(resolve, 20));
    },
  });
  t.after(async () => { await section.release(); await rm(root, { recursive: true, force: true }); });
  await section.reserve();
  return { root, section, slots, waits, launches: async () => (await readFile(attempts, 'utf8')).trim().split('\n') };
}

test('Krita startup crash: concurrent callers share the replacement profile and keep one slot', async t => {
  const { section, slots, waits, launches } = await recoveryFixture(t, 1);
  const [a, b] = await Promise.all([section.start(), section.start()]);
  assert.equal(a.bridge, b.bridge);
  assert.equal(a.restarts, 1);
  assert.deepEqual(waits, [2000]);
  const profiles = await launches();
  assert.equal(profiles.length, 2);
  assert.notEqual(profiles[0], profiles[1]);
  assert.equal(profiles[1], a.bridge);
  assert.equal(await kritaSlotsInUse(slots), 1);
  await section.release();
  assert.equal(await kritaSlotsInUse(slots), 0);
});

test('Krita startup crash: cap attempts and report the final exit', async t => {
  const { section, waits, launches } = await recoveryFixture(t, 8);
  await assert.rejects(section.start(), /17/);
  assert.equal(section.status().lastExit?.code, 17);
  assert.deepEqual(waits, [2000, 5000, 10000]);
  assert.equal((await launches()).length, 4);
});

test('Krita startup crash: cancellation during backoff never launches again', async t => {
  const controller = new AbortController();
  const { section, launches } = await recoveryFixture(t, 1, () => controller.abort(new Error('cancelled')));
  await assert.rejects(section.start(controller.signal), /cancelled/);
  assert.equal((await launches()).length, 1);
});

test('Krita retries a lost read once, collects a reply on exit and never repeats an agent script', async t => {
  const { root, section, launches } = await recoveryFixture(t, 0);
  const script = join(root, 'read.py');
  await writeFile(script, 'crash-once');
  assert.equal((await submitReadOnlyJob(section, script)).result, 'crash-once');
  assert.equal((await launches()).length, 2);
  await writeFile(script, 'reply-and-quit');
  const reply = await submitJob(section.bridge!, script, {
    sleep: async () => {
      const until = Date.now() + 5000;
      while (section.bridge && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(section.bridge, undefined);
    },
  });
  assert.equal(reply.result, 'reply-and-quit');
  await writeFile(script, 'crash');
  const tool = createKritaTool(section, root);
  await assert.rejects(tool.execute({ action: 'run', script: 'read.py' }, t.signal));
  assert.equal((await launches()).length, 3);
});

test('a timed out read on a live shared bridge cannot interrupt a possible edit', async () => {
  const instance = { bridge: 'shared', restart: assert.fail } as unknown as SectionKrita;
  for (const kind of ['queued', 'timeout'] as const) {
    const failure = new BridgeError('timeout', kind, instance.bridge);
    await assert.rejects(submitReadOnlyJob(instance, 'read.py', undefined, {
      prepare: async () => ({ id: 'ready', ok: true }),
      submit: async () => { throw failure; },
    }), error => error === failure);
  }
});

test('section Krita: lazy start through the tool, crash and restart, release on section end', async t => {
  const root = await mkdtemp(join(tmpdir(), 'section-krita-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const krita = await fixtureKrita(t, root);
  const record = join(root, 'krita.json');
  const section = new SectionKrita({ section: root, krita, record, env: { ...process.env, DISPLAY: ':fixture' }, slotsDirectory: join(root, 'slots') });
  t.after(() => section.release());
  const tool = createKritaTool(section, root), signal = new AbortController().signal;

  // Without the section's slot nothing can start; with it, nothing starts yet.
  await assert.rejects(tool.execute({ action: 'start' }, signal), Error);
  await section.reserve();
  assert.equal(section.reserved, true);
  assert.equal(parse(await tool.execute({}, signal)).state, 'stopped');
  // The record shows the held slot before Krita starts.
  assert.equal((await readKritaRecord(record))?.state, 'reserved');

  await writeFile(join(root, 'ok.py'), 'hello');
  const first = await tool.execute({ action: 'run', script: 'ok.py' }, signal);
  assert.equal(first.success, true);
  assert.equal(parse(first).result, 'hello');
  const running = parse(await tool.execute({ action: 'status' }, signal));
  assert.equal(running.state, 'running');
  assert.equal(running.version, '0.fake');
  const runningRecord = await readKritaRecord(record);
  assert.equal(runningRecord?.state, 'running');
  assert.equal(runningRecord?.state === 'running' && runningRecord.pid, running.pid);
  const profile = join(running.bridge, '..');

  // A script that kills Krita: the agent learns it and restarts it itself.
  await writeFile(join(root, 'crash.py'), 'crash');
  await assert.rejects(tool.execute({ action: 'run', script: 'crash.py' }, signal), Error);
  const crashed = parse(await tool.execute({}, signal));
  assert.equal(crashed.state, 'crashed');
  assert.equal(crashed.lastExit.code, 3);
  // The slot stays with the section after a crash.
  assert.equal((await readKritaRecord(record))?.state, 'reserved');
  // Crash status is immediate; removing the private profile is asynchronous.
  const cleanupDeadline = Date.now() + 5_000;
  while (await exists(profile) && Date.now() < cleanupDeadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(await exists(profile), false);
  const restarted = parse(await tool.execute({ action: 'restart' }, signal));
  assert.equal(restarted.state, 'running');
  assert.equal(restarted.restarts, 1);
  assert.notEqual(restarted.pid, running.pid);

  // The section ends: Krita, its profile and its record go away.
  await section.release();
  assert.equal(section.status().state, 'stopped');
  assert.throws(() => process.kill(restarted.pid, 0));
  assert.equal(await exists(record), false);
  assert.equal(await exists(join(restarted.bridge, '..')), false);
  await assert.rejects(tool.execute({ action: 'start' }, signal), Error);
});

// The queue notification precedes the asynchronous rename that publishes the record.
async function waitForQueuedRecord(path: string) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const record = await readKritaRecord(path);
    if (record?.state === 'waiting') return record;
    if (Date.now() >= deadline) assert.fail(`Expected waiting record at ${path}, got ${record?.state ?? 'no record'}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

test('section Krita: machine-wide cap queues sections until a slot is free', async t => {
  const root = await mkdtemp(join(tmpdir(), 'section-krita-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const krita = await fixtureKrita(t, root), slots = join(root, 'slots');
  // A slot left by a process that died is reclaimed.
  await mkdir(slots);
  await writeFile(join(slots, '0.lock'), '999999999');
  const env = { ...process.env, DISPLAY: ':fixture', krita_max_instances: '1' };
  const first = new SectionKrita({ section: 'a', krita, env, slotsDirectory: slots });
  const secondRecord = join(root, 'b.json');
  const second = new SectionKrita({ section: 'b', krita, env, slotsDirectory: slots, record: secondRecord });
  t.after(() => Promise.all([first.release(), second.release()]));
  await first.reserve();
  // The slot belongs to the section: a restart keeps it.
  assert.equal((await first.start()).state, 'running');
  assert.equal((await first.restart()).state, 'running');

  const messages: string[] = [];
  const queued = second.reserve(undefined, message => messages.push(message));
  const waiting = await waitForQueuedRecord(secondRecord);
  assert.equal(second.reserved, false);
  assert.match(second.status().waiting ?? '', /krita_max_instances/);
  assert.equal(messages.length, 1);
  assert.deepEqual([waiting.state, waiting.limit, await kritaSlotsInUse(slots)], ['waiting', 1, 1]);
  await first.release();
  await queued;
  assert.equal(second.reserved, true);
  assert.equal((await readKritaRecord(secondRecord))?.state, 'reserved');
  assert.equal(second.status().waiting, undefined);
  assert.equal((await second.start()).state, 'running');

  // A section that ends while queued gives up its place.
  const thirdRecord = join(root, 'c.json');
  const third = new SectionKrita({ section: 'c', krita, env, slotsDirectory: slots, record: thirdRecord });
  const abandoned = assert.rejects(third.reserve(), Error);
  await waitForQueuedRecord(thirdRecord);
  await third.release();
  await abandoned;
  assert.equal(await exists(thirdRecord), false);
  // So does a wait given up through its signal.
  const fourthRecord = join(root, 'd.json'), stop = new AbortController();
  const fourth = new SectionKrita({ section: 'd', krita, env, slotsDirectory: slots, record: fourthRecord });
  const aborted = assert.rejects(fourth.reserve(stop.signal), { name: 'AbortError' });
  await waitForQueuedRecord(fourthRecord);
  stop.abort(new Error('stopped'));
  await aborted;
  assert.equal(await exists(fourthRecord), false);
  await second.release();
  assert.equal(await exists(secondRecord), false);

  assert.throws(() => kritaLimit({ krita_max_instances: '0' }), Error);
  assert.throws(() => kritaLimit({ krita_max_instances: '2.5' }), Error);
  assert.equal(kritaLimit({ krita_max_instances: ' 3 ' }), 3);
  // The default comes from example.env.
  assert.equal(kritaLimit({}), 4);
});

// Without -noreset, an Xvfb whose socket file another starting Xvfb unlinked
// stops serving clients once its first one leaves: concurrent sections hung.
test('section Krita: the shared Xvfb never resets between clients', { skip: process.platform !== 'linux' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'section-krita-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const krita = join(root, 'krita'), xvfb = join(root, 'Xvfb'), argv = join(root, 'argv');
  await writeFile(krita, fakeKrita); await chmod(krita, 0o755);
  await writeFile(xvfb, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argv}'\nprintf '93\\n'\nexec sleep 30\n`, { mode: 0o700 });
  const env: NodeJS.ProcessEnv = { ...process.env, ASTRA_STUDIO_XVFB: xvfb };
  delete env.DISPLAY; delete env.WAYLAND_DISPLAY; delete env.QT_QPA_PLATFORM;
  const section = new SectionKrita({ section: root, krita, env, slotsDirectory: join(root, 'slots') });
  t.after(() => section.release());
  await section.reserve();
  assert.equal((await section.start()).state, 'running');
  assert.ok((await readFile(argv, 'utf8')).split('\n').includes('-noreset'));
});

test('krita tool: argument errors', async () => {
  const tool = createKritaTool(new SectionKrita({ section: '/fixture', krita: '/fixture/krita' }), '/fixture');
  const signal = new AbortController().signal;
  await assert.rejects(tool.execute({ action: 'paint' }, signal), Error);
  await assert.rejects(tool.execute({ action: 'run' }, signal), Error);
  await assert.rejects(tool.execute({ action: 'run', script: 'a.py', timeout_seconds: 0 }, signal), Error);
});

test('bridge submitJob: OS sleep/clock jump does not expire active timeout budget, while sustained hangs still time out', async t => {
  const root = await mkdtemp(join(tmpdir(), 'krita-bridge-sleep-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bridge = join(root, 'bridge'), jobs = join(bridge, 'jobs'), script = join(root, 'export.py');
  await mkdir(jobs, { recursive: true });
  await writeFile(join(bridge, 'ready.json'), JSON.stringify({ protocol: 1, pid: process.pid, jobs }));
  await writeFile(script, 'result = 42\n');

  // Simulate a 7-hour OS hibernation/safe-sleep jump on tick 1, a backward NTP shift on tick 2,
  // and Krita completing on tick 3 after waking up.
  let clock = 1_000_000, ticks = 0;
  const reply = await submitJob(bridge, script, {
    timeoutSeconds: 5,
    now: () => clock,
    sleep: async ms => {
      ticks++;
      if (ticks === 1) clock += 7 * 3600 * 1000;
      else if (ticks === 2) clock -= 60_000;
      else {
        clock += ms;
        const job = (await readdir(jobs)).find(name => name.endsWith('.py'))!;
        await writeFile(join(jobs, job.replace(/\.py$/, '.json')), JSON.stringify({ ok: true, result: 'woke-up' }));
      }
    },
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.result, 'woke-up');
  assert.equal(ticks, 3);

  // Sustained awake hang exhausts the active timeout budget and reports timeout.
  let awakeClock = 2_000_000, awakeTicks = 0;
  await assert.rejects(submitJob(bridge, script, {
    timeoutSeconds: 0.3,
    now: () => awakeClock,
    sleep: async ms => { awakeTicks++; awakeClock += ms; },
  }), error => error instanceof BridgeError && /0\.3 秒/.test(error.message));
  assert.equal(awakeTicks, 3);

  // Non-finite timeout (e.g. NaN) fails immediately without spinning forever.
  let nanTicks = 0;
  await assert.rejects(submitJob(bridge, script, {
    timeoutSeconds: Number.NaN,
    sleep: async () => { nanTicks++; },
  }), BridgeError);
  assert.equal(nanTicks, 0);
});

test('section Krita: startup ready wait survives OS sleep jump while genuine startup hangs still time out', async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'section-krita-ready-sleep-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const windows = process.platform === 'win32';
  const krita = join(root, windows ? 'bin/krita.cjs' : 'krita');
  if (windows) await Promise.all(['bin', 'lib', 'share/krita'].map(path => mkdir(join(root, path), { recursive: true })));
  const gatedKrita = `#!/usr/bin/env node
const { mkdirSync, renameSync, writeFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const root = process.env.ASTRA_KRITA_BRIDGE, jobs = join(root, 'jobs'), gate = process.env.FAKE_KRITA_GATE;
mkdirSync(jobs, { recursive: true });
let ready = false;
setInterval(() => {
  if (existsSync(join(root, 'quit'))) process.exit(0);
  if (!ready && gate && existsSync(gate)) {
    ready = true;
    writeFileSync(root + '/ready.json.tmp', JSON.stringify({ protocol: 1, pid: process.pid, version: '0.fake', jobs }));
    renameSync(root + '/ready.json.tmp', root + '/ready.json');
  }
}, 10);
`;
  await writeFile(krita, gatedKrita);
  await chmod(krita, 0o755);

  const gate = join(root, 'release-ready');
  let clock = 1_000_000, ticks = 0;
  const waking = new SectionKrita({
    section: root, krita, readyTimeoutMs: 15_000, slotsDirectory: join(root, 'slots-wake'),
    env: { ...process.env, DISPLAY: ':fixture', FAKE_KRITA_GATE: gate },
    now: () => clock,
    sleep: async ms => {
      ticks++;
      if (ticks === 1) clock += 7 * 3600 * 1000;
      else if (ticks === 2) {
        await writeFile(gate, 'go');
        await new Promise(resolve => setTimeout(resolve, 40));
        clock += ms;
      } else {
        await new Promise(resolve => setTimeout(resolve, 20));
        clock += ms;
      }
    },
  });
  t.after(() => waking.release());
  await waking.reserve();
  assert.equal((await waking.start()).state, 'running');
  assert.ok(ticks >= 2);

  let stuckClock = 2_000_000, stuckTicks = 0;
  const stuck = new SectionKrita({
    section: root, krita, readyTimeoutMs: 450, slotsDirectory: join(root, 'slots-stuck'),
    env: { ...process.env, DISPLAY: ':fixture', FAKE_KRITA_GATE: join(root, 'never-created') },
    now: () => stuckClock,
    sleep: async ms => { stuckTicks++; stuckClock += ms; },
  });
  t.after(() => stuck.release());
  await stuck.reserve();
  await assert.rejects(stuck.start(), /桥接 .*未就绪/);
  assert.equal(stuck.status().restarts, 1);
  assert.equal(stuckTicks, 7); // Two sets of three polls and one backoff.

  let nanReadyTicks = 0;
  const nanReady = new SectionKrita({
    section: root, krita, readyTimeoutMs: Number.NaN, slotsDirectory: join(root, 'slots-nan'),
    env: { ...process.env, DISPLAY: ':fixture', FAKE_KRITA_GATE: join(root, 'never-created') },
    sleep: async () => { nanReadyTicks++; },
  });
  t.after(() => nanReady.release());
  await nanReady.reserve();
  await assert.rejects(nanReady.start(), /桥接 .*未就绪/);
  assert.equal(nanReadyTicks, 0);
});

test('section Krita: concurrent guarded restarts coalesce while unconditional restart still replaces', async t => {
  const root = await mkdtemp(join(tmpdir(), 'section-krita-coalesce-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const krita = await fixtureKrita(t, root);
  const section = new SectionKrita({
    section: root, krita, env: { ...process.env, DISPLAY: ':fixture' }, slotsDirectory: join(root, 'slots'),
  });
  t.after(() => section.release());
  await section.reserve();
  const [initial, concurrent] = await Promise.all([section.start(), section.restart(undefined, { ifBridge: null })]);
  assert.ok(initial.bridge);
  assert.equal(concurrent.pid, initial.pid);
  assert.equal(concurrent.restarts, 0);

  // Two concurrent recovery restarts referencing the same failed bridge coalesce into one restart,
  // and a concurrent start() waits for the restart instead of receiving the dying bridge.
  const [first, second, started] = await Promise.all([
    section.restart(undefined, { ifBridge: initial.bridge }),
    section.restart(undefined, { ifBridge: initial.bridge }),
    section.start(),
  ]);
  assert.equal(first.state, 'running');
  assert.equal(second.state, 'running');
  assert.equal(started.state, 'running');
  assert.equal(first.bridge, second.bridge);
  assert.equal(first.pid, second.pid);
  assert.equal(started.bridge, first.bridge);
  assert.equal(started.pid, first.pid);
  assert.notEqual(first.bridge, initial.bridge);
  assert.equal(section.status().restarts, 1);

  // A subsequent explicit restart without `ifBridge` still replaces the running Krita.
  const explicit = await section.restart();
  assert.equal(explicit.state, 'running');
  assert.notEqual(explicit.bridge, first.bridge);
  assert.equal(section.status().restarts, 2);
});

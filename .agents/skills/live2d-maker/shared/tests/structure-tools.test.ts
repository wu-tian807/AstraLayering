import { managedTask } from './managed-task.ts';
import { linkFile } from './link-fixture.ts';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { createStructureTools, validateRasterStructure } from '../raster/structure-tools.ts';
import { validateOcclusionDocument, type OcclusionLayer } from '../part/occlusion-plan.ts';
import { section as character } from '../../raster-layering/run.ts';
import { section as clothing } from '../../clothing-raster-layering/run.ts';
import { runWorkflow } from '../raster/workflow.ts';
import { seedUpstream } from './upstream-fixture.ts';
import { deliverRasterStep } from './raster-delivery.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { fakeAppServer } from '../../part-layering/tests/fake-app-server.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { createMcpBridge } from '../agents/mcp.ts';
import { prepareGenaiTools } from '../agents/agv-gateway.ts';
import { toolCatalog } from '../harness/tool-config.ts';
import { stepKnowledge } from '../knowledge.ts';

const signal = new AbortController().signal;
const row = (id: string, level: number): OcclusionLayer => ({ id, level, note: '按当前工程确认层序', check: { passed: true, note: '已独显检查' } });

test('人物和衣服的逐层步骤使用共享工具目录和当前参数', () => {
  const catalog = toolCatalog();
  const drawing = ['trace_part_alpha', 'edit_part_svg', 'copy_parent_region', 'preview_svg',
    'view_bitmap', 'read_svg', 'update_group_note', 'submit_part_svg'];
  const grouping = ['view_bitmap', 'preview_svg', 'submit_layer_groups'];
  for (const section of ['part-layering', 'clothing-part-layering']) {
    for (const [step, names] of [['step09_outline', drawing], ['step12_children', grouping]] as const) {
      const knowledge = stepKnowledge(section, step);
      assert.equal(knowledge.imageGeneration('main'), step === 'step09_outline');
      const available = names.map(name => ({ ...catalog.get(name), execute: async () => assert.fail('schema fixture') }));
      assert.deepEqual(knowledge.tools('main', available).map(tool => tool.name), names);
    }
  }
  const copy = catalog.get('copy_parent_region').inputSchema;
  assert.deepEqual(copy.required, ['groupId', 'keep']);
  const stripDescriptions = (value: unknown): unknown => Array.isArray(value)
    ? value.map(stripDescriptions)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'description').map(([k, v]) => [k, stripDescriptions(v)]))
      : value;
  assert.deepEqual(stripDescriptions(copy.properties), {
    groupId: { type: 'string', minLength: 1 },
    source: { enum: ['parent', 'candidate'] },
    keep: { type: 'array', maxItems: 256, items: {
      type: 'object', additionalProperties: false, required: ['d'],
      properties: { d: { type: 'string' }, fillRule: { enum: ['nonzero', 'evenodd'] } },
    } },
    directReason: { type: 'string', maxLength: 2000 },
  });
  assert.deepEqual(catalog.get('update_group_note').inputSchema.required, ['groupId', 'oldText', 'newText']);
  const submit = catalog.get('submit_part_svg').inputSchema;
  assert.deepEqual(submit.required, ['groupId']);
  assert.deepEqual(stripDescriptions(submit.properties), {
    groupId: { type: 'string', minLength: 1 }, outOfParent: { type: 'boolean' }, reuseExtraction: { type: 'boolean' },
  });
  for (const tool of ['submit_layer_groups', 'edit_groups']) {
    const schema = stripDescriptions(catalog.get(tool).inputSchema);
    assert.ok(!JSON.stringify(schema).includes('"outOfParent"'), tool);
  }
});

async function fixture(t: TestContext, section: typeof character | typeof clothing = character) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'structure-tools-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = await seedUpstream('case', section.inputSection, root);
  const task = join(root, 'case');
  const prefix = section === clothing ? 'clothing-' : '';
  const filePath = (name: string) => join(task, prefix + name);
  const input = { directory, parts: join(task, section === clothing ? 'parts/clothing' : 'parts/character'),
    ...(section === clothing ? { originalCharacter: join(task, 'clothing.png') } : {}) };
  const tools = createStructureTools(input);
  const tool = (name: string) => tools.find(tool => tool.name === name)!;
  const json = async (file: string) => JSON.parse(await readFile(filePath(file), 'utf8'));
  const snapshot = async () => Promise.all([filePath('groups.json'), filePath('occlusion.json'), join(input.parts, 'fixture.svg')].map(file => readFile(file, 'utf8')));
  return { root, directory, filePath, input, tool, tools, json, snapshot };
}

test('人物与衣服的栅格绘制和返修按步骤提供分组与遮挡编辑', async t => {
  for (const section of [character, clothing]) {
    const f = await fixture(t, section);
    for (const step of section.steps) {
      const output = join(f.root, 'case', section.id, step.id);
      for (const phase of ['draw', 'repair-01', 'review-01']) {
        const tools = section.tools!(output, f.input, step, phase);
        const review = phase.startsWith('review-');
        const canEdit = step.id === 'step01' && !review;
        assert.equal(tools.some(tool => tool.name === 'edit_groups'), canEdit);
        assert.equal(tools.some(tool => tool.name === 'prepare_part_reference'), canEdit);
        assert.equal(tools.some(tool => tool.name === 'edit_occlusion'), canEdit || step.id === 'step02' && !review);
        assert.equal(tools.some(tool => tool.name === 'annotate_review_regions'), step.id === 'step01' && review);
      }
    }
  }
});

test('深度工具保存多深度及逐区域依据，保留 sourceHash、分组和 SVG', async t => {
  const f = await fixture(t), before = await f.snapshot();
  const layers: OcclusionLayer[] = [{ id: 'fixture', note: '同一部件的前后片', levels: [
    { level: 0.5, region: '后片' }, { level: 2.5, region: '前片，与后片连续' },
  ], check: { passed: true, note: '同一运动部件', regions: [{ level: 0.5, note: '位于后方' }, { level: 2.5, note: '位于前方' }] } }];
  await f.tool('edit_occlusion').execute({ layers }, signal);
  const plan = validateOcclusionDocument(await f.json('occlusion.json'));
  assert.equal(plan.version, 3); assert.equal(plan.sourceHash, 'fixture');
  assert.deepEqual(plan.layers, layers);
  const after = await f.snapshot();
  assert.equal(after[0], before[0]); assert.equal(after[2], before[2]);
  await validateRasterStructure(f.input);
});

test('未知字段、重复深度、缺失区域或检查返回具体错误；失败不落盘，可在原工具中修正', async t => {
  const f = await fixture(t), before = await f.snapshot();
  const multi: any = { id: 'fixture', note: '依据', levels: [{ level: 0, region: '后' }, { level: 1, region: '前' }],
    check: { passed: true, note: '检查', regions: [{ level: 0, note: '后' }, { level: 1, note: '前' }] } };
  const cases: [unknown, RegExp][] = [
    [{ layers: [{ ...row('fixture', 0), layer: '051 | fixture' }] }, /layers\[0\]\.layer：不支持的字段/],
    [{ layers: [{ ...multi, levels: [{ ...multi.levels[0], layer: '051 | fixture' }, multi.levels[1]] }] }, /levels\[0\]\.layer：不支持的字段/],
    [{ layers: [{ ...multi, levels: [{ level: 0, region: '后' }, { level: 0, region: '前' }] }] }, /levels\[1\]\.level：深度值重复/],
    [{ layers: [{ ...multi, levels: [{ level: 0, region: '' }, multi.levels[1]] }] }, /levels\[0\]\.region：缺少区域描述/],
    [{ layers: [{ ...multi, check: { passed: true, note: '无效深度', regions: [{ level: 99, note: '不存在' }] } }] }, /多区域检查记录无效/],
    [{ layers: [row('unknown', 0)] }, /不是当前终止部件/],
    [{ layers: [row('fixture', -1)] }, /level：深度必须/],
    [{ layers: [row('fixture', NaN)] }, /level：深度必须/],
    [{ layers: [row('fixture', 0)], path: '../other/occlusion.json' }, /edit_occlusion.path：不支持的字段/],
  ];
  for (const [args, error] of cases) {
    await assert.rejects(f.tool('edit_occlusion').execute(args, signal), error);
    assert.deepEqual(await f.snapshot(), before);
  }
  await f.tool('edit_occlusion').execute({ layers: [row('fixture', 0.25)] }, signal);
  await validateRasterStructure(f.input);
});

test('分组工具保留 metadata 和未调整节点，旧记录中的 subject 读取时丢弃，终止 group 也参与深度覆盖', async t => {
  const f = await fixture(t);
  const groups = { groups: [{ id: 'fixture', kind: 'group', name: '原名称', note: '原说明', metadata: { control: 'face' }, groups: [] }] };
  await writeFile(f.filePath('groups.json'), JSON.stringify({ subject: 'character', ...groups }));
  groups.groups[0].note = '已修正职责';
  await f.tool('edit_groups').execute({ groups: groups.groups }, signal);
  assert.deepEqual(await f.json('groups.json'), groups);
  await validateRasterStructure(f.input);
  const before = await f.snapshot();
  for (const [nodes, error] of [
    [[{ id: '../other', groups: [] }], /安全的部件 ID/],
    [[...groups.groups, ...groups.groups], /重复 ID/],
    [[{ id: 'fixture', groups: [], steps: {} }], /steps：不支持的字段/],
    [[{ id: 'fixture', kind: 'part', groups: [{ id: 'fixture/child', groups: [] }] }], /part 不能包含子节点/],
  ] as const) {
    await assert.rejects(f.tool('edit_groups').execute({ groups: nodes }, signal), error);
    assert.deepEqual(await f.snapshot(), before);
  }
});

test('绘制分组只保留显隐信息，不接受越界开关，也不修改 SVG', async t => {
  for (const section of [character, clothing]) {
    const f = await fixture(t, section);
    const group = { id: 'fixture', kind: 'part', hiddenInReference: true, splitReason: '终止', groups: [] };
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" data-out-of-parent="true"/>';
    await writeFile(join(f.input.parts, 'fixture.svg'), svg);
    const edit = (node: object) => f.tool('edit_groups').execute({ groups: [node] }, signal);
    await edit(group);
    assert.deepEqual((await f.json('groups.json')).groups, [group]);
    await validateRasterStructure(f.input);
    const before = await f.snapshot();
    assert.equal(before[2], svg);
    await assert.rejects(edit({ ...group, hiddenInReference: 'true' }), /hiddenInReference/);
    await assert.rejects(edit({ ...group, outOfParent: true }), /outOfParent/);
    assert.deepEqual(await f.snapshot(), before);
  }
});

test('拆分必须联动完整深度表与已有 SVG；所有校验通过后才保存两个文件', async t => {
  const f = await fixture(t), before = await f.snapshot();
  const groups = [{ id: 'fixture', kind: 'group', groups: [{ id: 'fixture/left', kind: 'part', groups: [] }, { id: 'fixture/right', kind: 'part', groups: [] }] }];
  const layers = [row('fixture/left', 0), row('fixture/right', 1)];
  await assert.rejects(f.tool('edit_groups').execute({ groups }, signal), Error);
  await assert.rejects(f.tool('edit_groups').execute({ groups, layers }, signal), Error);
  assert.deepEqual(await f.snapshot(), before);
  await mkdir(join(f.input.parts, 'fixture'));
  for (const side of ['left', 'right']) await writeFile(join(f.input.parts, `fixture/${side}.svg`), `<svg>${side}</svg>`);
  await f.tool('edit_groups').execute({ groups, layers }, signal);
  assert.deepEqual((await f.json('groups.json')).groups, groups);
  assert.deepEqual((await f.json('occlusion.json')).layers, layers);
  assert.equal(await readFile(join(f.input.parts, 'fixture.svg'), 'utf8'), before[2]);
  await validateRasterStructure(f.input);
  // Recreated tools (including after a CLI switch) use the saved tree, not a
  // snapshot of its old leaves or an old grouping step.
  const fresh = createStructureTools(f.input);
  await fresh[1].execute({ layers: layers.map((r, i) => ({ ...r, level: i + 0.5 })) }, signal);
  await validateRasterStructure(f.input);
});

test('取消保留结构文件；SVG 支持指向外部文件的符号链接', async t => {
  const f = await fixture(t), before = await f.snapshot();
  const canceled = AbortSignal.abort(new Error('用户取消'));
  await assert.rejects(f.tool('edit_occlusion').execute({ layers: [row('fixture', 0)] }, canceled), Error);
  assert.deepEqual(await f.snapshot(), before);
  await t.test('允许引用外部 SVG 文件符号链接', async t => {
    await writeFile(join(f.root, 'outside.svg'), 'other task');
    await rm(join(f.input.parts, 'fixture.svg'));
    if (!await linkFile(t, join(f.root, 'outside.svg'), join(f.input.parts, 'fixture.svg'))) return;
    await f.tool('edit_occlusion').execute({ layers: [row('fixture', 0)] }, signal);
    assert.deepEqual((await f.snapshot())[0], before[0]);
    assert.deepEqual((await f.json('occlusion.json')).layers, [row('fixture', 0)]);
  });
});

test('两套 step01 结束时结构诊断仅记日志，保留完成状态并推进下一步', async t => {
  for (const section of [character, clothing]) {
    const f = await fixture(t, section), step = { ...section.steps[0], review: undefined };
    const original = await f.json('occlusion.json');
    const next = section.steps[1];
    const deps = { runsDirectory: f.root, environment: loadWorkflowEnvironment({}, f.root), steps: [step, next],
      preflight: async (executable: string) => ({ executable }) };
    const output = join(f.root, 'case', section.id, 'step01');
    const manager = await managedTask(join(f.root, 'case'));
    const messages: string[] = [], calls: string[] = [];
    await manager.run(() => runWorkflow(section, { name: 'case', krita: process.execPath, progress: message => messages.push(message) }, { ...deps, agent: async request => {
      const isFirst = request.step === step.modelStep;
      calls.push(isFirst ? 'step01' : 'step02');
      if (isFirst) {
        const bad = structuredClone(original); bad.layers[0].layer = '051 | fixture';
        await writeFile(f.filePath('occlusion.json'), JSON.stringify(bad));
      }
      return deliverRasterStep(request, isFirst ? step : next, 'original-drawing');
    } }));
    assert.deepEqual(calls, ['step01', 'step02']);
    assert.ok(messages.some(message => message.includes('layers[0].layer')));
    assert.equal((await manager.execution(section.id + '/step01')).state, 'completed');
    assert.equal((await manager.execution(section.id + '/step02')).state, 'completed');
    await assert.rejects(readFile(join(output, 'error.txt')), { code: 'ENOENT' });
    assert.equal((await f.json('occlusion.json')).layers[0].layer, '051 | fixture');
    // A retained completed step diagnoses the same issue without rerunning it.
    await manager.run(() => runWorkflow(section, { name: 'case', krita: process.execPath }, { ...deps, agent: async () => assert.fail('already completed') }));
  }
});

test('编辑工具真实注册到 Codex App Server 并执行校验写入', async t => {
  nodeExecutables(t);
  const f = await fixture(t);
  const server = await fakeAppServer(f.root, [{ tool: 'edit_occlusion', arguments: { layers: [row('fixture', 0.75)] } }]);
  const agents = new AgentDispatcher({ cwd: f.root, codexPathOverride: server.executable, environment: loadWorkflowEnvironment({}, f.root),
    logDirectory: join(f.root, 'logs') });
  await agents.run({ name: 'controlled edit', prompt: '保存深度', tools: f.tools });
  const protocol = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(protocol.find(message => message.method === 'thread/start').params.dynamicTools.map((tool: any) => tool.name), [...f.tools.map(tool => tool.name), 'report_blocker']);
  assert.equal((await f.json('occlusion.json')).layers[0].level, 0.75);
});

test('Claude 共用 MCP 与 AGV 注册同一 schema；错误反馈后可再次提交', async t => {
  const f = await fixture(t), bridge = await createMcpBridge(f.tools, signal);
  try {
    let id = 0;
    const call = async (method: string, params: unknown = {}) => {
      const response = await fetch(bridge.env.LAYERING_MCP_URL, { method: 'POST',
        headers: { authorization: `Bearer ${bridge.env.LAYERING_MCP_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
      return (await response.json()).result;
    };
    const listed = (await call('tools/list')).tools;
    assert.deepEqual(listed.map((tool: any) => tool.name), f.tools.map(tool => tool.name));
    const failed = await call('tools/call', { name: 'edit_occlusion', arguments: { layers: [{ ...row('fixture', 0), layer: 'bad' }] } });
    assert.equal(failed.isError, true); assert.ok(failed.content[0].text.includes('layers[0].layer'));
    assert.equal((await call('tools/call', { name: 'edit_occlusion', arguments: { layers: [row('fixture', 0.8)] } })).isError, false);
    assert.equal((await f.json('occlusion.json')).layers[0].level, 0.8);
    const body: any = {};
    await prepareGenaiTools(body, f.tools, f.root);
    assert.deepEqual(body.tools[0].functionDeclarations.map((tool: any) => ({ name: tool.name, inputSchema: tool.parametersJsonSchema })),
      listed.map((tool: any) => ({ name: tool.name, inputSchema: tool.inputSchema })));
  } finally { await bridge.close(); }
});

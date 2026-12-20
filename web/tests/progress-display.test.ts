import { partFiles, partSteps } from '../../.agents/skills/live2d-maker/shared/step-paths.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayStatus, groupArtifacts, groupPhases, groupPreviewArtifacts, groupSummary, publishedSvg, replacementGroupDraft, sectionSteps, stepArtifacts } from '../progress.js';

test('normal progress labels keep existing artifacts distinct from running and completion', () => {
  const group = { webPhases: Object.fromEntries(groupPhases.map(([id]) => [id, 'pending'])) };
  assert.equal(groupSummary(group).status, 'pending');
  group.webPhases.outline = 'done'; assert.equal(groupSummary(group).status, 'available');
  group.webPhases.children = 'throttled'; assert.equal(groupSummary(group).status, 'throttled');
  group.webPhases = Object.fromEntries(groupPhases.map(([id]) => [id, 'done']));
  assert.equal(groupSummary(group).status, 'done');
  // A failure shows once nothing in the group runs or waits any more.
  group.webPhases.outline = 'failed'; group.webPhases.children = 'running'; assert.equal(groupSummary(group).status, 'running');
  group.webPhases.children = 'throttled'; assert.equal(groupSummary(group).status, 'throttled');
  group.webPhases.children = 'done'; assert.equal(groupSummary(group).status, 'failed');
});

test('failure is explicit, while interrupted execution keeps its intermediate artifacts', () => {
  assert.equal(displayStatus('failed', true), 'failed');
  assert.equal(displayStatus('failed', false), 'failed');
  assert.equal(groupSummary({ webPhases: { outline: 'failed', children: 'available' } }).status, 'failed');
  for (const state of ['interrupted', 'unconfirmed']) {
    assert.equal(displayStatus(state, true), state);
    assert.equal(displayStatus(state, false), state);
  }
  assert.equal(displayStatus('unknown', true), 'available');
  assert.equal(displayStatus('unknown', false), 'pending');
});

test('collapsed group shows active descendants before saved parent progress', () => {
  const child = { webPhases: { outline: 'available', children: 'running' } };
  const group = { webPhases: Object.fromEntries(groupPhases.map(([id]) => [id, 'done'])),
    groups: [{ webPhases: { outline: 'available', children: 'pending' }, groups: [child] }] };
  assert.equal(groupSummary(group).status, 'running');
  child.webPhases.children = 'throttled';
  assert.equal(groupSummary(group).status, 'throttled');
  child.webPhases.children = 'failed';
  assert.equal(groupSummary(group).status, 'failed');
  child.webPhases.children = 'pending';
  assert.equal(groupSummary(group).status, 'available');
  assert.deepEqual(group.webPhases, { outline: 'done', children: 'done' });
  group.groups[0].webPhases = { outline: 'done', children: 'done' };
  child.webPhases = { outline: 'pending', children: 'pending' };
  assert.equal(groupSummary(group).status, 'available');
  child.webPhases = { outline: 'done', children: 'done' };
  assert.equal(groupSummary(group).status, 'done');
  group.webPhases.children = 'pending';
  assert.equal(groupSummary(group).status, 'available');
});

test('both part sections define the same two-stage plan and expose the formal depth preview', () => {
  for (const index of [0, 2]) {
    const layers = sectionSteps[index].find(step => step.id === 'layers')!;
    assert.deepEqual(layers.children.map(step => step.id), ['outline', 'children']);
    assert.ok(stepArtifacts[index].occlusion.some(item => item.path === (index === 0 ? 'occlusion.svg' : 'clothing-occlusion.svg') && item.kind === 'image'));
  }
});

for (const section of ['part-layering', 'clothing-part-layering']) {
  test(`${section}: a published preview uses the formal artifact independently of the draft label`, () => {
    const path = partFiles(section).preview;
    const artifact = stepArtifacts[section === 'part-layering' ? 0 : 2].merge.find(item => item.path === path);
    assert.ok(artifact);
    for (const draft of [`${section}/preview.draft.svg`, `workspace/${section}/${partSteps.merge}/step-42/preview.draft.svg`]) {
      assert.equal(publishedSvg(draft, new Set()), undefined);
      assert.deepEqual(publishedSvg(draft, new Set(['preview.svg', 'clothing-preview.svg'])), artifact);
    }
    const filename = 'Model "A" & B.svg';
    assert.equal(publishedSvg('other/Model "A" & B.draft.svg', new Set(['other/' + filename]))?.label, filename);
  });

  test(`${section}: compact preview follows the latest SVG and excludes newer PNGs and reports`, () => {
    const group = { id: 'body/bow', webWorkspace: `workspace/${section}/step09_outline/002/parts/body/bow`, webPhases: { outline: 'running' } };
    const artifacts = groupArtifacts(section, group), files = new Set<string>(), versions: Record<string, string> = {};
    const preview = () => groupPreviewArtifacts(group, artifacts, files, versions)[0]?.path;
    const save = (path: string, time: number) => { files.add(path); versions[path] = `${time}:1`; };
    const workspace = group.webWorkspace;
    const draft = `${workspace}/outline.draft.svg`, final = `${partFiles(section).parts}/body/bow.svg`;
    assert.equal(preview(), undefined);
    save(`${workspace}/extracted.png`, 100);
    assert.equal(preview(), undefined);
    save(draft, 10); assert.equal(preview(), draft);
    save(final, 20); assert.equal(preview(), final);
    save(`${section}/step12_children/body/children/bow/children.json`, 110);
    assert.equal(preview(), final);
    save(draft, 30); assert.equal(preview(), draft);
    group.webPhases.outline = 'pending';
    assert.equal(preview(), draft);
    files.delete(draft); assert.equal(preview(), final);
  });

  test(`${section}: a selected nested draft follows its published drawing`, () => {
    const group = { id: 'body/arm', webWorkspace: `workspace/${section}/step09_outline/002/parts/body/arm`, groups: [] }, groups = [{ id: 'body', groups: [group] }];
    const workspace = group.webWorkspace;
    const draft = `${workspace}/outline.draft.svg`, final = `${partFiles(section).parts}/body/arm.svg`;
    const files = new Set([final, `${workspace}/extracted.png`]);
    assert.equal(replacementGroupDraft(draft, section, groups, files)?.path, final);
    files.delete(final); assert.equal(replacementGroupDraft(draft, section, groups, files), null);
    assert.equal(replacementGroupDraft('other.draft.svg', section, groups, files), undefined);
  });
}

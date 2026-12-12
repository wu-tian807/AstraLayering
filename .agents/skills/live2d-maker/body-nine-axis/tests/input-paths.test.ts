import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { resolveBodyInput } from '../materials.ts';

test('body preparation resolves saved head inputs under a task with spaces and Unicode', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra 身体 输入 '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const savedDocument = 'nine-axis/step06_head-accessories/身体 画稿.kra';
  const document = join(root, ...savedDocument.split('/'));
  const model = join(root, 'nine-axis', 'step08_head-roll', 'deformers.json');
  await mkdir(dirname(document), { recursive: true });
  await mkdir(dirname(model), { recursive: true });
  await writeFile(document, '');
  await writeFile(join(dirname(model), '.completed'), '');
  await writeFile(model, JSON.stringify({ source: { document: savedDocument } }));

  const input = await resolveBodyInput(root);
  assert.equal(input.document, document);
  assert.equal(input.upstreamHeadModel, model);
});

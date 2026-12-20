import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const skillRoot = fileURLToPath(new URL('../../', import.meta.url));

function collectToolSchemas(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'fixtures') continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) collectToolSchemas(full, out);
    else if (entry.name === 'schema.json') out.push(full);
  }
  return out;
}

function findUndescribedNodes(
  node: unknown,
  trail: string,
  keyName: string | undefined,
  missing: string[],
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((item, index) => findUndescribedNodes(item, `${trail}[${index}]`, keyName, missing));
    return;
  }
  const record = node as Record<string, unknown>;
  const isEnum = Array.isArray(record.enum);
  const isBoolean = record.type === 'boolean';
  const isDiscriminatorOp = keyName === 'op' && isEnum;
  const isStructuralConst = Object.hasOwn(record, 'const');

  if ((isEnum || isBoolean) && !isDiscriminatorOp && !isStructuralConst) {
    if (typeof record.description !== 'string' || !record.description.trim()) {
      missing.push(`${trail} (${isEnum ? 'enum' : 'boolean'})`);
    }
  }

  if (record.properties && typeof record.properties === 'object' && !Array.isArray(record.properties)) {
    for (const [key, value] of Object.entries(record.properties as Record<string, unknown>)) {
      findUndescribedNodes(value, `${trail}.${key}`, key, missing);
    }
  }
  if (record.$defs && typeof record.$defs === 'object' && !Array.isArray(record.$defs)) {
    for (const [key, value] of Object.entries(record.$defs as Record<string, unknown>)) {
      findUndescribedNodes(value, `${trail}.$defs.${key}`, undefined, missing);
    }
  }
  if (record.items !== undefined) {
    findUndescribedNodes(record.items, `${trail}[]`, keyName, missing);
  }
  for (const keyword of ['oneOf', 'anyOf', 'allOf'] as const) {
    if (Array.isArray(record[keyword])) {
      (record[keyword] as unknown[]).forEach((branch, index) =>
        findUndescribedNodes(branch, `${trail}.${keyword}[${index}]`, keyName, missing));
    }
  }
}

test('every enum and boolean field in tool schemas carries a non-empty description', () => {
  const files = collectToolSchemas(skillRoot).sort();
  assert.ok(files.length > 0, 'Expected at least one tool schema.json');
  const violations: string[] = [];
  for (const file of files) {
    const schema = JSON.parse(readFileSync(file, 'utf8'));
    const rel = relative(skillRoot, file).replace(/\\/g, '/');
    findUndescribedNodes(schema, rel, undefined, violations);
  }
  assert.deepEqual(violations, [], `Undescribed enum/boolean schema fields:\n${violations.join('\n')}`);
});

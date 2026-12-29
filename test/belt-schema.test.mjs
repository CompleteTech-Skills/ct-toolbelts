import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const schema = JSON.parse(await readFile(new URL('../packages/core/src/belt.schema.json', import.meta.url), 'utf8'));
const docs = await readFile(new URL('../docs/belt-format.md', import.meta.url), 'utf8');
const exampleText = docs.match(/```json\n([\s\S]*?)\n```/)?.[1];
assert.ok(exampleText, 'reference page contains a JSON example');
const example = JSON.parse(exampleText);

function matches(value, rule, root = schema) {
  if (rule.$ref) {
    const target = rule.$ref.slice(2).split('/').reduce((v, key) => v[key], root);
    return matches(value, target, root);
  }
  if (rule.required && (value === null || typeof value !== 'object' || Array.isArray(value) || rule.required.some((key) => !Object.hasOwn(value, key)))) return false;
  if (rule.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    if (rule.additionalProperties === false && Object.keys(value).some((key) => !Object.hasOwn(rule.properties ?? {}, key))) return false;
    if (Object.entries(value).some(([key, child]) => rule.properties?.[key] && !matches(child, rule.properties[key], root))) return false;
  }
  if (rule.type === 'array') {
    if (!Array.isArray(value)) return false;
    if (rule.minItems !== undefined && value.length < rule.minItems) return false;
    if (rule.maxItems !== undefined && value.length > rule.maxItems) return false;
    if (rule.uniqueItems && new Set(value.map((entry) => JSON.stringify(entry))).size !== value.length) return false;
    if (rule.items && !value.every((entry) => matches(entry, rule.items, root))) return false;
  }
  if (rule.type === 'string') {
    if (typeof value !== 'string') return false;
    if (rule.minLength !== undefined && value.length < rule.minLength) return false;
    if (rule.maxLength !== undefined && value.length > rule.maxLength) return false;
    if (rule.pattern && !(new RegExp(rule.pattern).test(value))) return false;
  }
  if (rule.type === 'integer' && !Number.isInteger(value)) return false;
  if (rule.const !== undefined && value !== rule.const) return false;
  if (rule.enum && !rule.enum.includes(value)) return false;
  if (rule.oneOf && rule.oneOf.filter((candidate) => matches(value, candidate, root)).length !== 1) return false;
  if (rule.anyOf && !rule.anyOf.some((candidate) => matches(value, candidate, root))) return false;
  if (rule.not && matches(value, rule.not, root)) return false;
  return true;
}

test('schema is valid JSON and the documented mixed example conforms', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(matches(example, schema), true);
});

test('requires full skill commits and rejects floating package versions', () => {
  const shortCommit = structuredClone(example);
  shortCommit.items[0].commit = '0123456789abcdef';
  assert.equal(matches(shortCommit, schema), false);

  const floating = structuredClone(example);
  floating.items[1].package = 'npm:@example-org/site-tools@latest';
  assert.equal(matches(floating, schema), false);
});

test('rejects conflicting origins and unknown mode switches', () => {
  const conflict = structuredClone(example);
  conflict.items[1].url = 'https://mcp.example.org/site-tools';
  assert.equal(matches(conflict, schema), false);

  const switchField = { ...structuredClone(example), decision_model: true };
  assert.equal(matches(switchField, schema), false);
  const codeMode = { ...structuredClone(example), code_mode: true };
  assert.equal(matches(codeMode, schema), false);
});

test('enforces inclusive name, description and item count limits', () => {
  const maxName = structuredClone(example);
  maxName.name = 'a'.repeat(64);
  assert.equal(matches(maxName, schema), true);
  maxName.name += 'a';
  assert.equal(matches(maxName, schema), false);

  const maxDescription = structuredClone(example);
  maxDescription.description = 'd'.repeat(500);
  assert.equal(matches(maxDescription, schema), true);
  maxDescription.description += 'd';
  assert.equal(matches(maxDescription, schema), false);

  const maxItems = structuredClone(example);
  maxItems.items = Array.from({ length: 50 }, (_, index) => ({
    kind: 'skill', name: `s${index}`, repo: 'org/repo', path: `skills/s${index}`,
    commit: '0123456789abcdef0123456789abcdef01234567'
  }));
  assert.equal(matches(maxItems, schema), true);
  maxItems.items.push(structuredClone(maxItems.items[0]));
  assert.equal(matches(maxItems, schema), false);
});

test('permits an origin-less server as saved local data', () => {
  const local = structuredClone(example);
  delete local.items[1].package;
  assert.equal(matches(local, schema), true);
});

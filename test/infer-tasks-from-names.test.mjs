import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:name-fallback-example",
  name: "scan-dependencies",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("recovers tasks from clear verb-object names when description is missing", () => {
  const cases = [
    ["scan-dependencies", { verb: "scan", object: "dependencies" }],
    ["convert_pdf_to_text", { verb: "convert", object: "pdf to text" }],
    ["Check website links", { verb: "check", object: "website links" }],
    ["Extracting-PDF-tables", { verb: "extract", object: "PDF tables" }],
    ["audit__security--config", { verb: "audit", object: "security config" }],
    ["convert-mp4-to-mp3", { verb: "convert", object: "mp4 to mp3" }],
  ];
  for (const [name, expectedTask] of cases) {
    const result = inferFields(entry({ name }));
    assert.deepEqual(result.tasks, marked([expectedTask], "worked-out"));
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("falls back to listing name when description is generic prose", () => {
  const result = inferFields(
    entry({
      name: "summarize_meeting_notes",
      description: "A helpful utility for everyday team workflows.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "summarize", object: "meeting notes" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps useful description matches ahead of the name fallback", () => {
  const result = inferFields(
    entry({
      name: "scan-dependencies",
      description: "Audits repository permissions.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "audit", object: "repository permissions" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps a conflicting stated task and does not mutate input", () => {
  const input = entry({
    name: "scan-dependencies",
    tasks: marked([{ verb: "write", object: "a release note" }]),
  });
  const before = structuredClone(input);
  const result = inferFields(input);
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "write", object: "a release note" }]),
  );
  assert.deepEqual(input, before);
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("is idempotent across repeated inference and replaces stale worked-out tasks", () => {
  const input = entry({
    name: "convert-pdf-to-text",
    tasks: marked([{ verb: "write", object: "stale task" }], "worked-out"),
  });
  const once = inferFields(input);
  const twice = inferFields(once);
  assert.deepEqual(
    once.tasks,
    marked([{ verb: "convert", object: "pdf to text" }], "worked-out"),
  );
  assert.deepEqual(twice, once);
  assert.deepEqual(
    input.tasks,
    marked([{ verb: "write", object: "stale task" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(twice));
});

test("leaves ambiguous nouns, bare verbs, generic objects and opaque identifiers without a task", () => {
  const names = [
    "PDF converter",
    "security-scanner",
    "test_suite",
    "thermostat",
    "build",
    "scan-",
    "check_",
    "build-tool",
    "search_agent",
    "check-skill",
    "plan-helper",
    "analyze-ai",
    "constructor-api",
    "check-12345",
    "build-v2",
    "scan-0123456789abcdef",
    "find-3f2504e0-4f89-11d3-9a0c-0305e82c3301",
    "check-https://example.com",
    "scan-2026-01-01",
    "check-a-b-c-d-e-f-g-h-i",
    `check-${"x".repeat(121)}`,
  ];
  for (const name of names) {
    const result = inferFields(entry({ name }));
    assert.equal(result.tasks, undefined, `expected no task for "${name}"`);
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("respects the 120-character object limit on names", () => {
  const atLimit = inferFields(entry({ name: `check-${"x".repeat(120)}` }));
  assert.deepEqual(
    atLimit.tasks,
    marked([{ verb: "check", object: "x".repeat(120) }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(atLimit));
});

test("leaves category unchanged from existing rules", () => {
  const result = inferFields(entry({ name: "scan-dependencies" }));
  assert.deepEqual(result.category, marked("other", "worked-out"));
  assert.doesNotThrow(() => checkIndexEntry(result));
});

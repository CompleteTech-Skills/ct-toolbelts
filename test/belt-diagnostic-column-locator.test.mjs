import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function charColumn(line, needle, occurrence = 1) {
  let from = 0;
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = line.indexOf(needle, from);
    assert.notEqual(
      index,
      -1,
      `missing occurrence ${occurrence} of ${JSON.stringify(needle)} in ${JSON.stringify(line)}`,
    );
    from = index + needle.length;
  }
  return [...line.slice(0, index)].length + 1;
}

function assertPreservesReadBelt(text, mode) {
  const expected = readBelt(text, mode);
  const actual = readBeltWithDiagnosticColumns(text, mode);
  assert.equal(actual.ok, expected.ok);
  assert.equal(Object.hasOwn(actual, "belt"), expected.ok);
  if (expected.ok) {
    assert.deepEqual(actual.belt, expected.belt);
    return actual;
  }
  assert.equal(actual.problems.length, expected.problems.length);
  for (let i = 0; i < expected.problems.length; i++) {
    const exp = expected.problems[i];
    const act = actual.problems[i];
    assert.equal(act.line, exp.line);
    assert.equal(act.field, exp.field);
    assert.equal(act.message, exp.message);
    assert.equal(act.fix, exp.fix);
  }
  return actual;
}

test("valid belt passes through unchanged", () => {
  const yaml = [
    "format_version: 1",
    "name: valid-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, true);
});

test("locates several bad tools sharing one physical line of a YAML flow collection", () => {
  const itemsLine =
    'items: [{kind: tool, server: "alpha-tools", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool 1", fingerprint: "short"}, {name: "bad tool 2", fingerprint: "also-bad"}]}]';
  const yaml = [
    "format_version: 1",
    "name: multi-tool-flow",
    "version: 1.0.0",
    itemsLine,
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  assert.equal(
    byField.get("items[0].tools[0].name")?.column,
    charColumn(itemsLine, "name:", 1),
  );
  assert.equal(
    byField.get("items[0].tools[0].fingerprint")?.column,
    charColumn(itemsLine, "fingerprint:", 1),
  );
  assert.equal(
    byField.get("items[0].tools[1].name")?.column,
    charColumn(itemsLine, "name:", 2),
  );
  assert.equal(
    byField.get("items[0].tools[1].fingerprint")?.column,
    charColumn(itemsLine, "fingerprint:", 2),
  );

  for (const field of [
    "items[0].tools[0].name",
    "items[0].tools[0].fingerprint",
    "items[0].tools[1].name",
    "items[0].tools[1].fingerprint",
  ]) {
    assert.equal(byField.get(field)?.line, 4);
  }
});

test("ignores earlier quoted values containing the same key words", () => {
  const itemsLine =
    'items: [{kind: tool, server: "name: decoy, fingerprint: decoy", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "nope"}]}]';
  const yaml = [
    "format_version: 1",
    "name: quoted-decoy",
    "version: 1.0.0",
    itemsLine,
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  assert.equal(
    byField.get("items[0].tools[0].name")?.column,
    charColumn(itemsLine, "name:", 2),
  );
  assert.equal(
    byField.get("items[0].tools[0].fingerprint")?.column,
    charColumn(itemsLine, "fingerprint:", 2),
  );
});

test("counts one-based Unicode character columns accurately before the key", () => {
  const itemsLine =
    'items: [{kind: tool, server: "🧰 café 日本語", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "nope"}]}]';
  const yaml = [
    "format_version: 1",
    "name: unicode-columns",
    "version: 1.0.0",
    itemsLine,
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  const nameCol = byField.get("items[0].tools[0].name")?.column;
  const fpCol = byField.get("items[0].tools[0].fingerprint")?.column;

  assert.equal(nameCol, charColumn(itemsLine, "name:"));
  assert.equal(fpCol, charColumn(itemsLine, "fingerprint:"));
  // Ensure the surrogate pair 🧰 was counted as 1 character, not 2 UTF-16 code units.
  assert.notEqual(nameCol, itemsLine.indexOf("name:") + 1);
});

test("handles CRLF line endings identically for lines and columns", () => {
  const itemsLine =
    'items: [{kind: tool, server: "alpha-tools", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "bad"}]}]';
  const yaml = [
    "format_version: 1",
    "name: crlf-flow",
    "version: 1.0.0",
    itemsLine,
  ].join("\r\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  assert.equal(byField.get("items[0].tools[0].name")?.line, 4);
  assert.equal(
    byField.get("items[0].tools[0].name")?.column,
    charColumn(itemsLine, "name:"),
  );
  assert.equal(byField.get("items[0].tools[0].fingerprint")?.line, 4);
  assert.equal(
    byField.get("items[0].tools[0].fingerprint")?.column,
    charColumn(itemsLine, "fingerprint:"),
  );
});

test("ignores a leading BOM when locating first-line columns", () => {
  const yaml = [
    "\uFEFFformat_version: 2",
    "name: bom-columns",
    "version: 1.0.0",
    "items: []",
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);
  const formatVersion = result.problems.find(
    (problem) => problem.field === "format_version",
  );
  assert.ok(formatVersion);
  assert.equal(formatVersion.line, 1);
  assert.equal(formatVersion.column, 1);
});

test("omits column when a repeated nested key is ambiguous", () => {
  const yaml = [
    "format_version: 1",
    "name: duplicate-key",
    "version: 1.0.0",
    'items: [{kind: tool, server: "s", package: "npm:@example-org/s@1.0.0", tools: [{name: "first", name: "second", fingerprint: "bad"}]}]',
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0].field, "items[0].tools[0].name");
  assert.equal(Object.hasOwn(result.problems[0], "column"), false);
});

test("omits column when a required key is missing", () => {
  const yaml = [
    "format_version: 1",
    "name: missing-key",
    "version: 1.0.0",
    'items: [{kind: tool, server: "s", package: "npm:@example-org/s@1.0.0", tools: [{name: "ok_tool"}]}]',
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);
  const missing = result.problems.find(
    (p) => p.field === "items[0].tools[0].fingerprint",
  );
  assert.ok(missing);
  assert.equal(Object.hasOwn(missing, "column"), false);
});

test("locates single-line JSON flow diagnostics accurately and omits ambiguous keys", () => {
  const jsonLine =
    '{"format_version":1,"name":"json-belt","version":"1.0.0","items":[{"kind":"tool","server":"s","package":"npm:@example-org/s@1.0.0","tools":[{"name":"bad tool","fingerprint":"short"},{"name":"ok_tool","fingerprint":"bad"}]}]}';
  const result = assertPreservesReadBelt(jsonLine, "portable");
  assert.equal(result.ok, false);

  const byField = new Map(result.problems.map((p) => [p.field, p]));
  assert.equal(
    byField.get("items[0].tools[0].name")?.column,
    charColumn(jsonLine, '"name":', 2),
  );
  assert.equal(
    byField.get("items[0].tools[0].fingerprint")?.column,
    charColumn(jsonLine, '"fingerprint":', 1),
  );
  assert.equal(
    byField.get("items[0].tools[1].fingerprint")?.column,
    charColumn(jsonLine, '"fingerprint":', 2),
  );
});

test("never guesses a column for duplicate nested JSON keys", () => {
  const jsonLine =
    '{"format_version":1,"name":"dup","version":"1.0.0","items":[{"kind":"tool","server":"s","tools":[{"name":"a","name":"b","fingerprint":"bad"}]}]}';
  const result = assertPreservesReadBelt(jsonLine, "portable");
  assert.equal(result.ok, false);
  assert.equal(result.problems[0].field, "items[0].tools[0].name");
  assert.equal(Object.hasOwn(result.problems[0], "column"), false);
});

test("distinguishes repeated valid and invalid nested keys across items on one line", () => {
  const itemsLine = `items: [{kind: tool, server: "s1", package: "npm:@example-org/s1@1.0.0", tools: [{name: "good_one", fingerprint: "${VALID_FINGERPRINT}"}]}, {kind: tool, server: "s2", package: "npm:@example-org/s2@1.0.0", tools: [{name: "bad two", fingerprint: "nope"}]}]`;
  const yaml = [
    "format_version: 1",
    "name: cross-item-flow",
    "version: 1.0.0",
    itemsLine,
  ].join("\n");

  const result = assertPreservesReadBelt(yaml, "portable");
  assert.equal(result.ok, false);
  const byField = new Map(result.problems.map((p) => [p.field, p]));
  assert.equal(
    byField.get("items[1].tools[0].name")?.column,
    charColumn(itemsLine, "name:", 2),
  );
  assert.equal(
    byField.get("items[1].tools[0].fingerprint")?.column,
    charColumn(itemsLine, "fingerprint:", 2),
  );
});

test("preserves mode-specific validation rules without exposing a partial belt", () => {
  const yaml = [
    "format_version: 1",
    "name: mode-check",
    "version: 1.0.0",
    `items: [{kind: tool, server: "local-server", tools: [{name: "ok_tool", fingerprint: "${VALID_FINGERPRINT}"}]}]`,
  ].join("\n");

  const localResult = assertPreservesReadBelt(yaml, "local");
  assert.equal(localResult.ok, true);

  const portableResult = assertPreservesReadBelt(yaml, "portable");
  assert.equal(portableResult.ok, false);
  assert.equal(Object.hasOwn(portableResult, "belt"), false);
});

test("omits column on document-level errors and preserves malformed flow errors", () => {
  for (const docError of [
    "---\nformat_version: 1\n",
    "\tformat_version: 1\n",
    "",
  ]) {
    const result = assertPreservesReadBelt(docError, "portable");
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, "belt"), false);
    for (const problem of result.problems) {
      assert.equal(Object.hasOwn(problem, "column"), false);
    }
  }

  const malformedFlow = "format_version: 1\nitems: [unterminated\n";
  const flowResult = assertPreservesReadBelt(malformedFlow, "portable");
  assert.equal(flowResult.ok, false);
  assert.equal(Object.hasOwn(flowResult, "belt"), false);
  assert.equal(flowResult.problems[0].field, "items");
  assert.equal(flowResult.problems[0].column, 1);
});

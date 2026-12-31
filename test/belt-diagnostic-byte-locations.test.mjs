import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBeltWithDiagnosticColumns } from "../packages/core/src/belt-diagnostic-column-locator.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function assertPreservesColumns(text, mode) {
  const expected = readBeltWithDiagnosticColumns(text, mode);
  const actual = readBeltWithDiagnosticByteLocations(text, mode);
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
    assert.equal(Object.hasOwn(act, "column"), Object.hasOwn(exp, "column"));
    if (exp.column !== undefined) {
      assert.equal(act.column, exp.column);
    }
  }
  return actual;
}

function assertByteOffsetTargetsKey(
  text,
  byteOffset,
  expectedKeyText,
  expectedPrefixText,
) {
  assert.equal(typeof byteOffset, "number");
  assert.equal(Number.isInteger(byteOffset), true);
  const bytes = Buffer.from(text, "utf8");
  const prefix = bytes.subarray(0, byteOffset).toString("utf8");
  const suffix = bytes.subarray(byteOffset).toString("utf8");
  assert.equal(prefix, expectedPrefixText);
  assert.equal(suffix.startsWith(expectedKeyText), true);
}

function prefixBeforeOccurrence(text, needle, occurrence = 1) {
  let from = 0;
  let index = -1;
  for (let i = 0; i < occurrence; i++) {
    index = text.indexOf(needle, from);
    assert.notEqual(
      index,
      -1,
      `missing occurrence ${occurrence} of ${JSON.stringify(needle)} in ${JSON.stringify(text)}`,
    );
    from = index + needle.length;
  }
  return text.slice(0, index);
}

test("valid document passes through unchanged", () => {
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

  const result = assertPreservesColumns(yaml, "portable");
  assert.equal(result.ok, true);
});

test("locates repeated keys on different items by original UTF-8 byte offset", () => {
  const itemsLine = `items: [{kind: tool, server: "s1", package: "npm:@example-org/s1@1.0.0", tools: [{name: "good_one", fingerprint: "${VALID_FINGERPRINT}"}]}, {kind: tool, server: "s2", package: "npm:@example-org/s2@1.0.0", tools: [{name: "bad two", fingerprint: "nope"}]}]`;
  const yaml = [
    "format_version: 1",
    "name: cross-item-flow",
    "version: 1.0.0",
    itemsLine,
    "",
  ].join("\n");

  const result = assertPreservesColumns(yaml, "portable");
  assert.equal(result.ok, false);
  const byField = new Map(result.problems.map((p) => [p.field, p]));

  assertByteOffsetTargetsKey(
    yaml,
    byField.get("items[1].tools[0].name")?.byteOffset,
    "name:",
    prefixBeforeOccurrence(yaml, "name:", 3),
  );
  assertByteOffsetTargetsKey(
    yaml,
    byField.get("items[1].tools[0].fingerprint")?.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 2),
  );
});

test("computes accurate UTF-8 byte offsets with multibyte names before a flow field", () => {
  const itemsLine =
    'items: [{kind: tool, server: "🧰 café 日本語", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "nope"}]}]';
  const yaml = [
    "format_version: 1",
    "name: multibyte-flow",
    "version: 1.0.0",
    itemsLine,
  ].join("\n");

  const result = assertPreservesColumns(yaml, "portable");
  assert.equal(result.ok, false);
  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const nameProblem = byField.get("items[0].tools[0].name");
  const fpProblem = byField.get("items[0].tools[0].fingerprint");
  assert.ok(nameProblem);
  assert.ok(fpProblem);

  assertByteOffsetTargetsKey(
    yaml,
    nameProblem.byteOffset,
    "name:",
    prefixBeforeOccurrence(yaml, "name:", 2),
  );
  assertByteOffsetTargetsKey(
    yaml,
    fpProblem.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 1),
  );

  // Confirm UTF-8 byte offset exceeds UTF-16 code-unit index and code-point column - 1.
  assert.ok(
    nameProblem.byteOffset > prefixBeforeOccurrence(yaml, "name:", 2).length,
  );
  assert.ok(nameProblem.byteOffset > nameProblem.column - 1);
});

test("preserves carriage returns when computing offsets across mixed line endings", () => {
  const itemsLine =
    'items: [{kind: tool, server: "alpha-tools", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "bad"}]}]';
  const yaml =
    "format_version: 1\r\n" +
    "name: mixed-endings\r" +
    "version: 1.0.0\n" +
    itemsLine +
    "\r\n";

  const result = assertPreservesColumns(yaml, "portable");
  assert.equal(result.ok, false);
  const byField = new Map(result.problems.map((p) => [p.field, p]));

  const nameProblem = byField.get("items[0].tools[0].name");
  const fpProblem = byField.get("items[0].tools[0].fingerprint");
  assert.ok(nameProblem);
  assert.ok(fpProblem);

  assert.equal(nameProblem.line, 4);
  assert.equal(fpProblem.line, 4);

  assertByteOffsetTargetsKey(
    yaml,
    nameProblem.byteOffset,
    "name:",
    prefixBeforeOccurrence(yaml, "name:", 2),
  );
  assertByteOffsetTargetsKey(
    yaml,
    fpProblem.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 1),
  );
});

test("locates errors accurately on a final line without a trailing newline", () => {
  const itemsLine =
    'items: [{kind: tool, server: "🧰 s", package: "npm:@example-org/s@1.0.0", tools: [{name: "bad tool", fingerprint: "nope"}]}]';
  const yaml =
    "format_version: 1\r\n" +
    "name: no-trailing-newline\r\n" +
    "version: 1.0.0\r\n" +
    itemsLine;

  assert.equal(yaml.endsWith("\n"), false);
  assert.equal(yaml.endsWith("\r"), false);

  const result = assertPreservesColumns(yaml, "portable");
  assert.equal(result.ok, false);
  const byField = new Map(result.problems.map((p) => [p.field, p]));

  assertByteOffsetTargetsKey(
    yaml,
    byField.get("items[0].tools[0].name")?.byteOffset,
    "name:",
    prefixBeforeOccurrence(yaml, "name:", 2),
  );
  assertByteOffsetTargetsKey(
    yaml,
    byField.get("items[0].tools[0].fingerprint")?.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 1),
  );
});

test("counts a leading UTF-8 BOM in the absolute byte offset", () => {
  const yaml =
    "\uFEFFformat_version: 2\r\nname: bom-bytes\r\nversion: 1.0.0\r\nitems: []";
  const result = assertPreservesColumns(yaml, "portable");
  assert.equal(result.ok, false);
  const formatVersion = result.problems.find(
    (p) => p.field === "format_version",
  );
  assert.ok(formatVersion);
  assert.equal(formatVersion.line, 1);
  assert.equal(formatVersion.column, 1);
  assert.equal(formatVersion.byteOffset, 3);
  assertByteOffsetTargetsKey(
    yaml,
    formatVersion.byteOffset,
    "format_version:",
    "\uFEFF",
  );
});

test("leaves byteOffset unavailable for ambiguous duplicate keys and missing keys", () => {
  const duplicateYaml = [
    "format_version: 1",
    "name: duplicate-key",
    "version: 1.0.0",
    'items: [{kind: tool, server: "s", package: "npm:@example-org/s@1.0.0", tools: [{name: "first", name: "second", fingerprint: "bad"}]}]',
  ].join("\n");

  const dupResult = assertPreservesColumns(duplicateYaml, "portable");
  assert.equal(dupResult.ok, false);
  assert.equal(dupResult.problems.length, 1);
  assert.equal(dupResult.problems[0].field, "items[0].tools[0].name");
  assert.equal(Object.hasOwn(dupResult.problems[0], "byteOffset"), false);

  const duplicateJson =
    '{"format_version":1,"name":"dup","version":"1.0.0","items":[{"kind":"tool","server":"s","tools":[{"name":"a","name":"b","fingerprint":"bad"}]}]}';
  const dupJsonResult = assertPreservesColumns(duplicateJson, "portable");
  assert.equal(dupJsonResult.ok, false);
  assert.equal(dupJsonResult.problems[0].field, "items[0].tools[0].name");
  assert.equal(Object.hasOwn(dupJsonResult.problems[0], "byteOffset"), false);

  const missingYaml = [
    "format_version: 1",
    "name: missing-key",
    "version: 1.0.0",
    'items: [{kind: tool, server: "s", package: "npm:@example-org/s@1.0.0", tools: [{name: "ok_tool"}]}]',
  ].join("\n");
  const missingResult = assertPreservesColumns(missingYaml, "portable");
  assert.equal(missingResult.ok, false);
  const missing = missingResult.problems.find(
    (p) => p.field === "items[0].tools[0].fingerprint",
  );
  assert.ok(missing);
  assert.equal(Object.hasOwn(missing, "byteOffset"), false);
});

test("omits byteOffset on document-level errors and preserves mode checks without partial belts", () => {
  for (const docError of [
    "---\nformat_version: 1\n",
    "\tformat_version: 1\n",
    "",
  ]) {
    const result = assertPreservesColumns(docError, "portable");
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, "belt"), false);
    for (const problem of result.problems) {
      assert.equal(Object.hasOwn(problem, "byteOffset"), false);
    }
  }

  const modeYaml = [
    "format_version: 1",
    "name: mode-check",
    "version: 1.0.0",
    `items: [{kind: tool, server: "local-server", tools: [{name: "ok_tool", fingerprint: "${VALID_FINGERPRINT}"}]}]`,
  ].join("\r\n");

  const localResult = assertPreservesColumns(modeYaml, "local");
  assert.equal(localResult.ok, true);

  const portableResult = assertPreservesColumns(modeYaml, "portable");
  assert.equal(portableResult.ok, false);
  assert.equal(Object.hasOwn(portableResult, "belt"), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";

const goodCommit = "0123456789abcdef0123456789abcdef01234567";
const badCommit = "0123456789abcdef";
const badFingerprint = "sha256:bad";

function belt(items, name = "correction-session") {
  return [
    "format_version: 1",
    `name: ${name}`,
    'version: "1.0.0"',
    'description: "A belt for correction tests."',
    "items:",
    ...items,
    "",
  ].join("\n");
}

function skill(name, commit = goodCommit) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
  ];
}

function server(name, toolName, fingerprint = "sha256:" + "a".repeat(64)) {
  return [
    "  - kind: tool",
    `    server: ${name}`,
    `    package: npm:@example-org/${name}@1.0.0`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
}

function read(text) {
  return readBelt(text, "portable");
}

test("tracks a remaining problem through comments and inserted rows while preserving current advice", () => {
  const previousText = belt([
    ...skill("broken", badCommit),
    ...skill("healthy"),
  ]);
  const currentText = belt([
    "  # editor note before the affected row",
    ...skill("new-row", badCommit),
    ...skill("broken", badCommit),
    ...skill("healthy"),
  ]);
  const result = compareBeltCorrectionSession(
    read(previousText),
    previousText,
    read(currentText),
    currentText,
  );
  assert.equal(result.remaining.length, 1);
  assert.equal(result.remaining[0].field, "items[1].commit");
  assert.equal(result.remaining[0].line, 16);
  assert.match(result.remaining[0].fix, /40 or 64 lowercase hexadecimal/i);
  assert.equal(result.newlyReported.length, 1);
  assert.equal(result.newlyReported[0].field, "items[0].commit");
  assert.equal(result.resolved.length, 0);
});

test("keeps a diagnostic when mapping keys are reordered", () => {
  const previousText = belt([...skill("broken", badCommit)]);
  const currentText = [
    "format_version: 1",
    'name: "correction-session"',
    'version: "1.0.0"',
    'description: "A belt for correction tests."',
    "items:",
    "  - kind: skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/broken",
    "    name: broken",
    `    commit: ${badCommit}`,
    "",
  ].join("\n");
  const result = compareBeltCorrectionSession(
    read(previousText),
    previousText,
    read(currentText),
    currentText,
  );
  assert.deepEqual(
    result.remaining.map((problem) => problem.field),
    ["items[0].commit"],
  );
  assert.deepEqual(result.resolved, []);
  assert.deepEqual(result.newlyReported, []);
});

test("reports resolved and newly introduced problems in the same edit", () => {
  const previousText = belt([
    ...skill("repair-me", badCommit),
    ...server("alpha", "broken-tool", badFingerprint),
  ]);
  const currentText = belt([
    ...skill("repair-me", goodCommit),
    ...server("alpha", "broken-tool", badFingerprint),
    ...server("beta", "new-broken-tool", badFingerprint),
  ]);
  const result = compareBeltCorrectionSession(
    read(previousText),
    previousText,
    read(currentText),
    currentText,
  );
  assert.deepEqual(
    result.resolved.map((problem) => problem.field),
    ["items[0].commit"],
  );
  assert.deepEqual(
    result.remaining.map((problem) => problem.field),
    ["items[1].tools[0].fingerprint"],
  );
  assert.deepEqual(
    result.newlyReported.map((problem) => problem.field),
    ["items[2].tools[0].fingerprint"],
  );
});

test("uses server context for identical diagnostics and treats repeated identical rows conservatively", () => {
  const previousText = belt([
    ...server("alpha", "same-tool", badFingerprint),
    ...server("beta", "same-tool", badFingerprint),
  ]);
  const currentText = belt([
    ...server("beta", "same-tool", badFingerprint),
    ...server("alpha", "same-tool", badFingerprint),
  ]);
  const result = compareBeltCorrectionSession(
    read(previousText),
    previousText,
    read(currentText),
    currentText,
  );
  assert.deepEqual(
    result.remaining.map((problem) => problem.field),
    ["items[0].tools[0].fingerprint", "items[1].tools[0].fingerprint"],
  );
  assert.deepEqual(result.resolved, []);
  assert.deepEqual(result.newlyReported, []);

  const repeated = belt([
    ...skill("same", badCommit),
    ...skill("same", badCommit),
  ]);
  const ambiguous = compareBeltCorrectionSession(
    read(repeated),
    repeated,
    read(repeated),
    repeated,
  );
  assert.deepEqual(
    ambiguous.remaining.map((problem) => problem.message),
    ["Duplicate entry.", "Skill repository and path are repeated."],
  );
  assert.equal(
    ambiguous.resolved.filter((problem) => problem.field.endsWith(".commit"))
      .length,
    2,
  );
  assert.equal(
    ambiguous.newlyReported.filter((problem) =>
      problem.field.endsWith(".commit"),
    ).length,
    2,
  );
});

test("valid current input resolves all previous problems without exposing a partial belt", () => {
  const previousText = belt([...skill("repair-me", badCommit)]);
  const currentText = belt([...skill("repair-me", goodCommit)]);
  const result = compareBeltCorrectionSession(
    read(previousText),
    previousText,
    read(currentText),
    currentText,
  );
  assert.equal(read(currentText).ok, true);
  assert.deepEqual(result.remaining, []);
  assert.equal(result.resolved.length, 1);
  assert.deepEqual(result.newlyReported, []);
  assert.equal(Object.hasOwn(result, "belt"), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";
import { groupBeltProblemsByParent } from "../packages/core/src/belt-diagnostic-parent-groups.ts";
import { readGroupedBeltRepairs } from "../packages/core/src/grouped-repairs-original-byte-lines.ts";

const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function assertByteOffsetTargets(
  source,
  byteOffset,
  expectedKeyText,
  expectedPrefixText,
) {
  assert.equal(typeof byteOffset, "number");
  assert.equal(Number.isInteger(byteOffset), true);
  const bytes = Buffer.from(source, "utf8");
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
      `missing occurrence ${occurrence} of ${JSON.stringify(needle)}`,
    );
    from = index + needle.length;
  }
  return text.slice(0, index);
}

function assertMatchesComposedModules(source, mode) {
  const readerResult = readBelt(source, mode);
  const byteResult = readBeltWithDiagnosticByteLocations(source, mode);
  const groupedResult = groupBeltProblemsByParent(readerResult, source);
  const combined = readGroupedBeltRepairs(source, mode);

  assert.equal(combined.ok, readerResult.ok);
  assert.equal(combined.ok, byteResult.ok);
  assert.equal(combined.ok, groupedResult.ok);
  assert.equal(Object.hasOwn(combined, "belt"), readerResult.ok);

  if (readerResult.ok) {
    assert.deepEqual(combined.belt, readerResult.belt);
    assert.deepEqual(combined.groups, []);
    assert.equal(combined.totalProblems, 0);
    assert.equal(combined.affectedItems, 0);
    assert.equal(combined.distinctTools, 0);
    return combined;
  }

  assert.equal(combined.totalProblems, readerResult.problems.length);
  assert.equal(combined.affectedItems, groupedResult.affectedItems);
  assert.equal(combined.distinctTools, groupedResult.distinctTools);

  // Groups must remain ordered by firstOrdinal (reader problem order).
  for (let i = 1; i < combined.groups.length; i++) {
    assert.ok(
      combined.groups[i - 1].firstOrdinal < combined.groups[i].firstOrdinal,
    );
  }

  const flattened = combined.groups
    .flatMap((group) => group.problems)
    .sort((left, right) => left.ordinal - right.ordinal);

  assert.equal(flattened.length, readerResult.problems.length);
  for (let ordinal = 0; ordinal < readerResult.problems.length; ordinal++) {
    const entry = flattened[ordinal];
    const fromReader = readerResult.problems[ordinal];
    const fromBytes = byteResult.problems[ordinal];
    assert.equal(entry.ordinal, ordinal);
    assert.equal(entry.line, fromReader.line);
    assert.equal(entry.field, fromReader.field);
    assert.equal(entry.message, fromReader.message);
    assert.equal(entry.fix, fromReader.fix);
    assert.equal(
      Object.hasOwn(entry, "column"),
      Object.hasOwn(fromBytes, "column"),
    );
    if (fromBytes.column !== undefined) {
      assert.equal(entry.column, fromBytes.column);
    }
    assert.equal(
      Object.hasOwn(entry, "byteOffset"),
      Object.hasOwn(fromBytes, "byteOffset"),
    );
    if (fromBytes.byteOffset !== undefined) {
      assert.equal(entry.byteOffset, fromBytes.byteOffset);
    }
  }

  return combined;
}

test("valid belt passes through with belt and empty repair groups", () => {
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
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example-org/alpha@1.0.0",
    "    tools:",
    "      - name: good_tool",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "",
  ].join("\n");

  const combined = assertMatchesComposedModules(yaml, "portable");
  assert.equal(combined.ok, true);
  assert.equal(combined.belt.name, "valid-belt");
});

test("groups multiple tools on one flow line and preserves repeated messages", () => {
  const itemsLine =
    'items: [{kind: tool, server: "alpha", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "first bad", fingerprint: "bad"}, {name: "second bad", fingerprint: "bad"}]}]';
  const yaml = [
    "format_version: 1",
    "name: flow-multi-tool",
    "version: 1.0.0",
    itemsLine,
  ].join("\n");

  const combined = assertMatchesComposedModules(yaml, "portable");
  assert.equal(combined.ok, false);
  assert.equal(Object.hasOwn(combined, "belt"), false);
  assert.equal(combined.affectedItems, 1);
  assert.equal(combined.distinctTools, 2);
  assert.deepEqual(
    combined.groups.map(({ id, kind }) => [id, kind]),
    [
      ["items[0].tools[0]", "tool"],
      ["items[0].tools[1]", "tool"],
    ],
  );

  const firstTool = combined.groups[0].problems;
  const secondTool = combined.groups[1].problems;
  assert.equal(firstTool.length, 2);
  assert.equal(secondTool.length, 2);

  const fp0 = firstTool.find(
    (p) => p.field === "items[0].tools[0].fingerprint",
  );
  const fp1 = secondTool.find(
    (p) => p.field === "items[0].tools[1].fingerprint",
  );
  const name0 = firstTool.find((p) => p.field === "items[0].tools[0].name");
  const name1 = secondTool.find((p) => p.field === "items[0].tools[1].name");

  assert.ok(fp0 && fp1 && name0 && name1);
  assert.equal(fp0.message, fp1.message);
  assert.equal(fp0.fix, fp1.fix);
  assert.notEqual(fp0.ordinal, fp1.ordinal);
  assert.notEqual(fp0.byteOffset, fp1.byteOffset);
  assert.equal(name0.message, name1.message);
  assert.equal(name0.fix, name1.fix);
  assert.notEqual(name0.byteOffset, name1.byteOffset);

  assertByteOffsetTargets(
    yaml,
    name0.byteOffset,
    "name:",
    prefixBeforeOccurrence(yaml, "name:", 2),
  );
  assertByteOffsetTargets(
    yaml,
    fp0.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 1),
  );
  assertByteOffsetTargets(
    yaml,
    name1.byteOffset,
    "name:",
    prefixBeforeOccurrence(yaml, "name:", 3),
  );
  assertByteOffsetTargets(
    yaml,
    fp1.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 2),
  );
});

test("groups multiline skill entries with accurate original byte locations", () => {
  const yaml = [
    "format_version: 1",
    "name: multiline-skills",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: bad skill one",
    "    repo: GitHub.com/example-org/skills",
    "    path: ../escape-one",
    "    commit: short",
    "  - kind: skill",
    "    name: bad skill two",
    "    repo: GitHub.com/example-org/skills",
    "    path: ../escape-two",
    "    commit: short",
    "",
  ].join("\n");

  const combined = assertMatchesComposedModules(yaml, "portable");
  assert.equal(combined.ok, false);
  assert.equal(combined.affectedItems, 2);
  assert.equal(combined.distinctTools, 0);
  assert.deepEqual(
    combined.groups.map(({ id, kind, itemIndex }) => [id, kind, itemIndex]),
    [
      ["items[0]", "skill", 0],
      ["items[1]", "skill", 1],
    ],
  );

  const skill0Path = combined.groups[0].problems.find(
    (p) => p.field === "items[0].path",
  );
  const skill1Path = combined.groups[1].problems.find(
    (p) => p.field === "items[1].path",
  );
  const skill0Commit = combined.groups[0].problems.find(
    (p) => p.field === "items[0].commit",
  );
  const skill1Commit = combined.groups[1].problems.find(
    (p) => p.field === "items[1].commit",
  );

  assert.ok(skill0Path && skill1Path && skill0Commit && skill1Commit);
  assert.equal(skill0Path.line, 8);
  assert.equal(skill1Path.line, 13);
  assert.equal(skill0Commit.line, 9);
  assert.equal(skill1Commit.line, 14);
  assert.equal(skill0Commit.message, skill1Commit.message);
  assert.equal(skill0Commit.fix, skill1Commit.fix);
  assert.notEqual(skill0Commit.byteOffset, skill1Commit.byteOffset);

  assertByteOffsetTargets(
    yaml,
    skill0Path.byteOffset,
    "path:",
    prefixBeforeOccurrence(yaml, "path:", 1),
  );
  assertByteOffsetTargets(
    yaml,
    skill1Path.byteOffset,
    "path:",
    prefixBeforeOccurrence(yaml, "path:", 2),
  );
  assertByteOffsetTargets(
    yaml,
    skill0Commit.byteOffset,
    "commit:",
    prefixBeforeOccurrence(yaml, "commit:", 1),
  );
  assertByteOffsetTargets(
    yaml,
    skill1Commit.byteOffset,
    "commit:",
    prefixBeforeOccurrence(yaml, "commit:", 2),
  );
});

test("handles Unicode before errors when slicing original UTF-8 bytes", () => {
  const yaml = [
    "format_version: 1",
    "name: unicode-offsets",
    "version: 1.0.0",
    'description: "🧰 café 日本語 — repairs"',
    "items:",
    '  - {kind: tool, server: "αβγ-🔧", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool", fingerprint: "bad"}]}',
  ].join("\n");

  const combined = assertMatchesComposedModules(yaml, "portable");
  assert.equal(combined.ok, false);
  const serverGroup = combined.groups.find((g) => g.id === "items[0]");
  const toolGroup = combined.groups.find((g) => g.id === "items[0].tools[0]");
  assert.ok(serverGroup);
  assert.equal(serverGroup.kind, "server");
  assert.ok(toolGroup);
  assert.equal(toolGroup.kind, "tool");
  const toolProblems = toolGroup.problems;
  const nameProblem = toolProblems.find(
    (p) => p.field === "items[0].tools[0].name",
  );
  const fpProblem = toolProblems.find(
    (p) => p.field === "items[0].tools[0].fingerprint",
  );

  assert.ok(nameProblem && fpProblem);
  const namePrefix = prefixBeforeOccurrence(yaml, "name:", 2);
  assertByteOffsetTargets(yaml, nameProblem.byteOffset, "name:", namePrefix);
  assertByteOffsetTargets(
    yaml,
    fpProblem.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 1),
  );
  // UTF-8 byte offset must exceed UTF-16 length because of multibyte characters.
  assert.ok(nameProblem.byteOffset > namePrefix.length);
  assert.ok(nameProblem.byteOffset > nameProblem.column - 1);
});

test("counts a leading UTF-8 BOM and preserves mixed line endings", () => {
  const yaml =
    "\uFEFFformat_version: 2\r\n" +
    "name: bom-mixed\r" +
    "version: 1.0.0\n" +
    'description: "café 🧰"\r\n' +
    'items: [{kind: tool, server: "s1", package: "npm:@example-org/s1@1.0.0", tools: [{name: "bad tool", fingerprint: "bad"}]}]';

  const combined = assertMatchesComposedModules(yaml, "portable");
  assert.equal(combined.ok, false);
  assert.equal(Object.hasOwn(combined, "belt"), false);

  assert.deepEqual(
    combined.groups.map(({ id, kind }) => [id, kind]),
    [
      ["document:format_version", "document-field"],
      ["items[0].tools[0]", "tool"],
    ],
  );

  const formatVersion = combined.groups[0].problems[0];
  assert.equal(formatVersion.line, 1);
  assert.equal(formatVersion.column, 1);
  assert.equal(formatVersion.byteOffset, 3);
  assertByteOffsetTargets(
    yaml,
    formatVersion.byteOffset,
    "format_version:",
    "\uFEFF",
  );

  const toolName = combined.groups[1].problems.find(
    (p) => p.field === "items[0].tools[0].name",
  );
  const toolFp = combined.groups[1].problems.find(
    (p) => p.field === "items[0].tools[0].fingerprint",
  );
  assert.ok(toolName && toolFp);
  assert.equal(toolName.line, 5);
  assert.equal(toolFp.line, 5);

  assertByteOffsetTargets(
    yaml,
    toolName.byteOffset,
    "name:",
    prefixBeforeOccurrence(yaml, "name:", 2),
  );
  assertByteOffsetTargets(
    yaml,
    toolFp.byteOffset,
    "fingerprint:",
    prefixBeforeOccurrence(yaml, "fingerprint:", 1),
  );
});

test("keeps document-level errors unlocated and respects local vs portable mode without partial belts", () => {
  for (const broken of [
    "\tformat_version: 1\n",
    "---\nformat_version: 1\n",
    "",
  ]) {
    const result = assertMatchesComposedModules(broken, "portable");
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, "belt"), false);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].id, "document");
    assert.equal(result.groups[0].kind, "document");
    assert.equal(
      Object.hasOwn(result.groups[0].problems[0], "byteOffset"),
      false,
    );
  }

  const modeYaml = [
    "format_version: 1",
    "name: mode-check",
    "version: 1.0.0",
    `items: [{kind: tool, server: "local-server", tools: [{name: "ok_tool", fingerprint: "${VALID_FINGERPRINT}"}]}]`,
  ].join("\r\n");

  const localResult = assertMatchesComposedModules(modeYaml, "local");
  assert.equal(localResult.ok, true);

  const portableResult = assertMatchesComposedModules(modeYaml, "portable");
  assert.equal(portableResult.ok, false);
  assert.equal(Object.hasOwn(portableResult, "belt"), false);
});

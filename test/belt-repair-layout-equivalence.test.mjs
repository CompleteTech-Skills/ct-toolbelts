import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";

const BAD_COMMIT = "0123456789abcdef";
const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BAD_REPO = "github.com/Example-org/beta-skills";
const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;

const previousText = [
  "format_version: 1",
  'name: "layout-repair"',
  'version: "1.0.0"',
  'description: "First line\\nSecond line."',
  "items:",
  "  - kind: skill",
  '    name: "alpha-skill"',
  '    repo: "github.com/example-org/alpha-skills"',
  '    path: "skills/alpha"',
  `    commit: "${BAD_COMMIT}"`,
  "  - kind: skill",
  '    name: "beta-skill"',
  `    repo: "${BAD_REPO}"`,
  '    path: "skills/beta"',
  `    commit: "${GOOD_COMMIT}"`,
  "  - kind: tool",
  '    server: "grouped-tools"',
  '    package: "npm:@example-org/grouped-tools@1.0.0"',
  "    tools:",
  '      - name: "healthy-tool"',
  `        fingerprint: "${GOOD_FINGERPRINT}"`,
  '      - name: "broken-tool"',
  `        fingerprint: "${BAD_FINGERPRINT}"`,
  "",
].join("\n");

const editedText = [
  "# The escaped newline in the earlier description remains one source line.",
  'description: "First line\\nSecond line." # retained multiline value',
  "# Flow layout and key order changed while the repairs are edited.",
  'items: [{ path: "skills/beta", commit: "' +
    GOOD_COMMIT +
    '", kind: skill, repo: "' +
    BAD_REPO +
    '", name: "beta-skill" }, { tools: [{ fingerprint: "' +
    GOOD_FINGERPRINT +
    '", name: "healthy-tool" }, { name: "broken-tool", fingerprint: "' +
    BAD_FINGERPRINT +
    '" }], package: "npm:@example-org/grouped-tools@1.0.0", kind: tool, server: "grouped-tools" }, { repo: "github.com/example-org/alpha-skills", name: "alpha-skill", commit: "' +
    GOOD_COMMIT +
    '", kind: skill, path: "skills/alpha" }] # fixed alpha commit',
  'version: "1.0.0"',
  'name: "layout-repair"',
  "format_version: 1",
  "",
].join("\n");

function problemFor(result, field) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  const matches = result.problems.filter((problem) => problem.field === field);
  assert.equal(matches.length, 1, `expected one problem for ${field}`);
  return matches[0];
}

function assertAtSourceLine(problem, source, expectedLine, value) {
  const lines = source.split(/\r?\n/);
  assert.equal(lines[expectedLine - 1]?.includes(value), true);
  assert.equal(problem.line, expectedLine);
  assert.match(lines[problem.line - 1], /(?:^|[,{ ])[^,]*:/);
}

test("matches unfinished repairs across YAML layout changes by logical field", () => {
  const previous = readBelt(previousText, "portable");
  const edited = readBelt(editedText, "portable");
  const alphaBefore = problemFor(previous, "items[0].commit");
  const betaBefore = problemFor(previous, "items[1].repo");
  const toolBefore = problemFor(previous, "items[2].tools[1].fingerprint");
  assert.match(alphaBefore.fix, /40 or 64 lowercase hexadecimal/i);
  assert.match(betaBefore.fix, /github\.com\/owner\/repository/i);
  assert.match(
    toolBefore.fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );
  assert.equal(previous.problems.length, 3);
  assert.equal(Object.hasOwn(previous, "belt"), false);

  const betaAfter = problemFor(edited, "items[0].repo");
  const toolAfter = problemFor(edited, "items[1].tools[1].fingerprint");
  assert.match(betaAfter.fix, /github\.com\/owner\/repository/i);
  assert.match(
    toolAfter.fix,
    /sha256: followed by exactly 64 lowercase hexadecimal/i,
  );
  assert.equal(edited.problems.length, 2);
  assertAtSourceLine(betaAfter, editedText, 4, BAD_REPO);
  assertAtSourceLine(toolAfter, editedText, 4, BAD_FINGERPRINT);

  const session = compareBeltCorrectionSession(
    previous,
    previousText,
    edited,
    editedText,
  );
  assert.deepEqual(
    session.remaining.map(({ field }) => field),
    ["items[0].repo", "items[1].tools[1].fingerprint"],
  );
  assert.deepEqual(
    session.resolved.map(({ field }) => field),
    ["items[0].commit"],
  );
  assert.deepEqual(session.newlyReported, []);
  assert.equal(Object.hasOwn(session, "belt"), false);
  assert.equal(Object.hasOwn(edited, "belt"), false);

  const correctedText = editedText
    .replace(BAD_REPO, "github.com/example-org/beta-skills")
    .replace(BAD_FINGERPRINT, GOOD_FINGERPRINT);
  const local = readBelt(correctedText, "local");
  const portable = readBelt(correctedText, "portable");
  assert.equal(local.ok, true);
  assert.equal(portable.ok, true);
  if (local.ok && portable.ok) assert.deepEqual(local.belt, portable.belt);
});

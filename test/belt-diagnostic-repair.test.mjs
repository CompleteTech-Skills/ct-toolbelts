import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const INVALID_COMMIT = "0123456789abcdef";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const INVALID_FINGERPRINT = "sha256:bad";

const INTENDED_BELT = {
  format_version: 1,
  name: "launch-check",
  version: "1.0.0",
  description: "Check a small website before release.",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      commit: VALID_COMMIT,
      found_on: ["skills.sh"],
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [
        {
          name: "check_links",
          fingerprint: VALID_FINGERPRINT,
        },
      ],
    },
  ],
};

function lineOf(text, needle) {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.includes(needle));
  assert.notEqual(index, -1, `could not find ${JSON.stringify(needle)}`);
  return index + 1;
}

function assertFailureWithoutPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.ok(Array.isArray(result.problems));
  return result.problems;
}

function assertOutstanding(problems, expected) {
  assert.deepEqual(
    problems.map((problem) => problem.field),
    expected.map((item) => item.field),
  );
  for (const item of expected) {
    const problem = problems.find((entry) => entry.field === item.field);
    assert.ok(problem, `missing problem for ${item.field}`);
    assert.equal(problem.line, item.line, `line mismatch for ${item.field}`);
    assert.match(problem.message, item.message);
    assert.match(problem.fix, item.fix);
    assert.equal(problem.fix.includes(INVALID_COMMIT), false);
    assert.equal(problem.fix.includes(INVALID_FINGERPRINT), false);
  }
}

const COMMIT_FIX = /40 or 64 lowercase hexadecimal/i;
const SERVER_FIX = /add this required field/i;
const FINGERPRINT_FIX = /sha256: followed by exactly 64 lowercase hexadecimal/i;

function runRepairSequence(name, initialText, applyEdits) {
  test(`repairs an ordinary mixed belt step by step in ${name}`, () => {
    const stage0 = initialText;
    const { serverLineOf, edit1, edit2, edit3 } = applyEdits();
    const initialCommitLine = lineOf(stage0, INVALID_COMMIT);
    const initialServerLine = serverLineOf(stage0);
    const initialFingerprintLine = lineOf(stage0, INVALID_FINGERPRINT);
    assert.equal(
      new Set([initialCommitLine, initialServerLine, initialFingerprintLine])
        .size,
      3,
      "initial errors should be on distinct lines",
    );

    const problems0 = assertFailureWithoutPartialBelt(
      readBelt(stage0, "portable"),
    );
    assertOutstanding(problems0, [
      {
        field: "items[0].commit",
        line: initialCommitLine,
        message: /does not match the belt format/i,
        fix: COMMIT_FIX,
      },
      {
        field: "items[1].server",
        line: initialServerLine,
        message: /required field is missing/i,
        fix: SERVER_FIX,
      },
      {
        field: "items[1].tools[0].fingerprint",
        line: initialFingerprintLine,
        message: /does not match the belt format/i,
        fix: FINGERPRINT_FIX,
      },
    ]);

    // Edit 1 fixes items[0].commit and adds lines before items[1]
    const stage1 = edit1(stage0);
    const stage1LineDelta =
      stage1.split("\n").length - stage0.split("\n").length;
    assert.ok(stage1LineDelta > 0, "early edit must increase the line count");
    const stage1ServerLine = serverLineOf(stage1);
    const stage1FingerprintLine = lineOf(stage1, INVALID_FINGERPRINT);
    assert.equal(stage1ServerLine, initialServerLine + stage1LineDelta);
    assert.equal(
      stage1FingerprintLine,
      initialFingerprintLine + stage1LineDelta,
    );

    const problems1 = assertFailureWithoutPartialBelt(
      readBelt(stage1, "portable"),
    );
    assertOutstanding(problems1, [
      {
        field: "items[1].server",
        line: stage1ServerLine,
        message: /required field is missing/i,
        fix: SERVER_FIX,
      },
      {
        field: "items[1].tools[0].fingerprint",
        line: stage1FingerprintLine,
        message: /does not match the belt format/i,
        fix: FINGERPRINT_FIX,
      },
    ]);

    // Edit 2 adds the missing required server field to items[1]
    const stage2 = edit2(stage1);
    const stage2FingerprintLine = lineOf(stage2, INVALID_FINGERPRINT);
    assert.equal(stage2FingerprintLine, stage1FingerprintLine + 1);

    const problems2 = assertFailureWithoutPartialBelt(
      readBelt(stage2, "portable"),
    );
    assertOutstanding(problems2, [
      {
        field: "items[1].tools[0].fingerprint",
        line: stage2FingerprintLine,
        message: /does not match the belt format/i,
        fix: FINGERPRINT_FIX,
      },
    ]);

    // Edit 3 fixes the invalid nested tool fingerprint
    const stage3 = edit3(stage2);
    const finalResult = readBelt(stage3, "portable");
    assert.equal(finalResult.ok, true);
    assert.deepEqual(finalResult.belt, INTENDED_BELT);
  });
}

const INITIAL_JSON = [
  "{",
  '  "format_version": 1,',
  '  "name": "launch-check",',
  '  "version": "1.0.0",',
  '  "description": "Check a small website before release.",',
  '  "items": [',
  "    {",
  '      "kind": "skill",',
  '      "name": "site-check",',
  '      "repo": "github.com/example-org/sample-skills",',
  '      "path": "skills/site-check",',
  `      "commit": "${INVALID_COMMIT}"`,
  "    },",
  "    {",
  '      "kind": "tool",',
  '      "package": "npm:@example-org/site-tools@1.2.3",',
  '      "tools": [',
  "        {",
  '          "name": "check_links",',
  `          "fingerprint": "${INVALID_FINGERPRINT}"`,
  "        }",
  "      ]",
  "    }",
  "  ]",
  "}",
  "",
].join("\n");

const INITIAL_YAML = [
  "format_version: 1",
  "name: launch-check",
  'version: "1.0.0"',
  "description: Check a small website before release.",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  `    commit: ${INVALID_COMMIT}`,
  "  - kind: tool",
  "    package: npm:@example-org/site-tools@1.2.3",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${INVALID_FINGERPRINT}`,
  "",
].join("\n");

runRepairSequence("JSON", INITIAL_JSON, () => ({
  // Missing required fields are anchored at the opening `{` line of items[1].
  serverLineOf: (text) => lineOf(text, '      "kind": "tool",') - 1,
  edit1: (text) =>
    text.replace(
      `      "commit": "${INVALID_COMMIT}"`,
      [
        `      "commit": "${VALID_COMMIT}",`,
        '      "found_on": [',
        '        "skills.sh"',
        "      ]",
      ].join("\n"),
    ),
  edit2: (text) =>
    text.replace(
      '      "kind": "tool",',
      ['      "kind": "tool",', '      "server": "site-tools",'].join("\n"),
    ),
  edit3: (text) => text.replace(INVALID_FINGERPRINT, VALID_FINGERPRINT),
}));

runRepairSequence("block YAML", INITIAL_YAML, () => ({
  serverLineOf: (text) => lineOf(text, "  - kind: tool"),
  edit1: (text) =>
    text.replace(
      `    commit: ${INVALID_COMMIT}`,
      [
        `    commit: ${VALID_COMMIT}`,
        "    found_on:",
        "      - skills.sh",
      ].join("\n"),
    ),
  edit2: (text) =>
    text.replace(
      "  - kind: tool",
      ["  - kind: tool", "    server: site-tools"].join("\n"),
    ),
  edit3: (text) => text.replace(INVALID_FINGERPRINT, VALID_FINGERPRINT),
}));

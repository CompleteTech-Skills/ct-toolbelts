import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const KEEP_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FIRST_COMMIT = "1111111111111111111111111111111111111111";
const SECOND_COMMIT = "2222222222222222222222222222222222222222";
const THIRD_COMMIT = "3333333333333333333333333333333333333333";

const KEEP_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const SHARED_ONE_FINGERPRINT = `sha256:${"b".repeat(64)}`;
const SHARED_TWO_FINGERPRINT = `sha256:${"c".repeat(64)}`;

const CRLF = "\r\n";

function physicalLine(text, needle, occurrence = 1) {
  const lines = text.split(CRLF);
  let seen = 0;
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].includes(needle) && ++seen === occurrence)
      return index + 1;
  }
  assert.fail(`Could not find occurrence ${occurrence} of ${needle}`);
}

function assertNoUsableBelt(result, label) {
  assert.equal(result.ok, false, `${label}: expected read failure`);
  assert.equal(
    Object.hasOwn(result, "belt"),
    false,
    `${label}: failed read must not expose a belt property`,
  );
  assert.equal(result.belt, undefined, `${label}: belt must be undefined`);
}

function assertProblems(problems, expected, label) {
  assert.equal(
    problems.length,
    expected.length,
    `${label}: unexpected problem count (${JSON.stringify(problems)})`,
  );
  for (const spec of expected) {
    const matches = problems.filter(
      (problem) =>
        problem.field === spec.field && problem.message === spec.message,
    );
    assert.equal(
      matches.length,
      1,
      `${label}: expected ${spec.field} (${spec.message}) in ${JSON.stringify(problems)}`,
    );
    const problem = matches[0];
    assert.equal(
      problem.line,
      spec.line,
      `${label}: wrong physical line for ${spec.field}`,
    );
    if (spec.pointsTo) {
      assert.match(
        problem.fix,
        new RegExp(spec.pointsTo.field.replace(/[.[\]]/g, "\\$&")),
        `${label}: fix for ${spec.field} should name ${spec.pointsTo.field}`,
      );
      assert.match(
        problem.fix,
        new RegExp(`\\bline ${spec.pointsTo.line}\\b`),
        `${label}: fix for ${spec.field} should name line ${spec.pointsTo.line}`,
      );
    }
    if (spec.fix) {
      assert.equal(problem.fix, spec.fix, `${label}: unexpected fix text`);
    }
  }
}

function buildManifest(itemSections) {
  return [
    "format_version: 1",
    'name: "repeated-member-repairs"',
    "version: '1.0.0'",
    "# keep unrelated pins intact while editing duplicates",
    "items:",
    ...itemSections.flat(),
  ].join(CRLF);
}

const keepSkill = [
  "  # unrelated skill pin",
  "  - kind: skill",
  '    name: "keep-skill"',
  "    repo: 'github.com/example-org/unrelated-skills'",
  '    path: "skills/keep-me"',
  `    commit: ${KEEP_COMMIT}`,
];

const auditFirstInline = [
  "  # inline duplicate #1",
  `  - { kind: "skill", name: 'audit-first', repo: "github.com/example-org/sample-skills", path: 'skills/audit', commit: "${FIRST_COMMIT}" } # first audit entry`,
];

const auditSecondBlock = [
  "  # block duplicate #2",
  "  - kind: 'skill'",
  '    name: "audit-second"',
  "    # comment between name and repo",
  "    repo: 'github.com/example-org/sample-skills'",
  '    path: "skills/audit"',
  `    commit: '${SECOND_COMMIT}'`,
];

const auditSecondRepathedBlock = [
  "  # block edited to a distinct path",
  "  - kind: 'skill'",
  '    name: "audit-second"',
  "    # comment between name and repo",
  "    repo: 'github.com/example-org/sample-skills'",
  '    path: "skills/audit-extra"',
  `    commit: '${SECOND_COMMIT}'`,
];

const auditThirdBlock = [
  "  # block duplicate #3",
  "  - kind: skill",
  '    name: "audit-third"',
  '    repo: "github.com/example-org/sample-skills"',
  "    path: 'skills/audit'",
  `    commit: "${THIRD_COMMIT}"`,
];

const sharedToolNoOrigin = [
  "  # repeated server without origin (portable-mode error)",
  "  - kind: tool",
  "    # server line below is the first surviving occurrence",
  '    server: "shared-tools"',
  "    tools:",
  `      - { name: 'lint_docs', fingerprint: "${SHARED_ONE_FINGERPRINT}" }`,
];

const sharedToolWithOrigin = [
  "  # repeated server with origin",
  "  - kind: tool",
  "    # server line below is the first surviving occurrence",
  '    server: "shared-tools"',
  '    package: "npm:@example-org/shared-tools@1.2.3"',
  "    tools:",
  `      - { name: 'lint_docs', fingerprint: "${SHARED_ONE_FINGERPRINT}" }`,
];

const sharedToolInlineDuplicate = [
  "  # inline duplicate server",
  `  - { kind: "tool", server: 'shared-tools', package: "npm:@example-org/shared-tools@1.2.3", tools: [{ name: "lint_links", fingerprint: "${SHARED_TWO_FINGERPRINT}" }] }`,
];

const keepTool = [
  "  # unrelated tool server pin",
  "  - kind: tool",
  "    server: 'keep-tools'",
  '    package: "npm:@example-org/keep-tools@2.3.4"',
  "    tools:",
  "      - name: check_keep",
  `        fingerprint: '${KEEP_FINGERPRINT}'`,
];

test("duplicate fixes track the first surviving entry across successive CRLF edits", () => {
  // Stage 0: initial manifest with 3 occurrences of the same skill location
  // and 2 occurrences of the same server name (first lacks an origin).
  const initial = buildManifest([
    keepSkill,
    auditFirstInline,
    auditSecondBlock,
    auditThirdBlock,
    sharedToolNoOrigin,
    sharedToolInlineDuplicate,
    keepTool,
  ]);
  const initialLocal = readBelt(initial, "local");
  const initialPortable = readBelt(initial, "portable");
  assertNoUsableBelt(initialLocal, "stage 0 local");
  assertNoUsableBelt(initialPortable, "stage 0 portable");

  const s0Skill1 = physicalLine(initial, "name: 'audit-first'");
  const s0Skill2 = physicalLine(initial, "- kind: 'skill'");
  const s0Skill3 = physicalLine(initial, "  - kind: skill", 2);
  const s0Server1Item = physicalLine(initial, "  - kind: tool", 1);
  const s0Server1Name = physicalLine(initial, 'server: "shared-tools"');
  const s0Server2Name = physicalLine(initial, "server: 'shared-tools'");

  const s0DuplicateExpectations = [
    {
      field: "items[2]",
      message: "Skill repository and path are repeated.",
      line: s0Skill2,
      pointsTo: { field: "items[1]", line: s0Skill1 },
    },
    {
      field: "items[3]",
      message: "Skill repository and path are repeated.",
      line: s0Skill3,
      pointsTo: { field: "items[1]", line: s0Skill1 },
    },
    {
      field: "items[5].server",
      message: "Server name is repeated.",
      line: s0Server2Name,
      pointsTo: { field: "items[4].server", line: s0Server1Name },
    },
  ];
  assertProblems(
    initialLocal.problems,
    s0DuplicateExpectations,
    "stage 0 local",
  );
  assertProblems(
    initialPortable.problems,
    [
      {
        field: "items[4]",
        message: "Portable tool servers require an origin.",
        line: s0Server1Item,
        fix: "Add exactly one package or URL origin.",
      },
      ...s0DuplicateExpectations,
    ],
    "stage 0 portable",
  );

  // Stage 1: delete the original inline skill entry.
  // The duplicate fix must now point at the surviving second entry (now items[1]).
  const deletedOriginal = buildManifest([
    keepSkill,
    auditSecondBlock,
    auditThirdBlock,
    sharedToolNoOrigin,
    sharedToolInlineDuplicate,
    keepTool,
  ]);
  const s1Local = readBelt(deletedOriginal, "local");
  const s1Portable = readBelt(deletedOriginal, "portable");
  assertNoUsableBelt(s1Local, "stage 1 local");
  assertNoUsableBelt(s1Portable, "stage 1 portable");

  const s1Skill1 = physicalLine(deletedOriginal, "- kind: 'skill'");
  const s1Skill2 = physicalLine(deletedOriginal, "  - kind: skill", 2);
  const s1Server1Item = physicalLine(deletedOriginal, "  - kind: tool", 1);
  const s1Server1Name = physicalLine(deletedOriginal, 'server: "shared-tools"');
  const s1Server2Name = physicalLine(deletedOriginal, "server: 'shared-tools'");

  const s1DuplicateExpectations = [
    {
      field: "items[2]",
      message: "Skill repository and path are repeated.",
      line: s1Skill2,
      pointsTo: { field: "items[1]", line: s1Skill1 },
    },
    {
      field: "items[4].server",
      message: "Server name is repeated.",
      line: s1Server2Name,
      pointsTo: { field: "items[3].server", line: s1Server1Name },
    },
  ];
  assertProblems(s1Local.problems, s1DuplicateExpectations, "stage 1 local");
  assertProblems(
    s1Portable.problems,
    [
      {
        field: "items[3]",
        message: "Portable tool servers require an origin.",
        line: s1Server1Item,
        fix: "Add exactly one package or URL origin.",
      },
      ...s1DuplicateExpectations,
    ],
    "stage 1 portable",
  );

  // Stage 2: move the third skill block ahead of the second with an extra comment.
  // The duplicate fix must now point at audit-third (now items[1]).
  const movedBlock = buildManifest([
    keepSkill,
    ["  # moved block now sits first"],
    auditThirdBlock,
    auditSecondBlock,
    sharedToolNoOrigin,
    sharedToolInlineDuplicate,
    keepTool,
  ]);
  const s2Local = readBelt(movedBlock, "local");
  const s2Portable = readBelt(movedBlock, "portable");
  assertNoUsableBelt(s2Local, "stage 2 local");
  assertNoUsableBelt(s2Portable, "stage 2 portable");

  const s2Skill1 = physicalLine(movedBlock, "  - kind: skill", 2);
  const s2Skill2 = physicalLine(movedBlock, "- kind: 'skill'");
  const s2Server1Item = physicalLine(movedBlock, "  - kind: tool", 1);
  const s2Server1Name = physicalLine(movedBlock, 'server: "shared-tools"');
  const s2Server2Name = physicalLine(movedBlock, "server: 'shared-tools'");

  assert.ok(s2Skill1 < s2Skill2, "moved block should precede surviving peer");
  const s2DuplicateExpectations = [
    {
      field: "items[2]",
      message: "Skill repository and path are repeated.",
      line: s2Skill2,
      pointsTo: { field: "items[1]", line: s2Skill1 },
    },
    {
      field: "items[4].server",
      message: "Server name is repeated.",
      line: s2Server2Name,
      pointsTo: { field: "items[3].server", line: s2Server1Name },
    },
  ];
  assertProblems(s2Local.problems, s2DuplicateExpectations, "stage 2 local");
  assertProblems(
    s2Portable.problems,
    [
      {
        field: "items[3]",
        message: "Portable tool servers require an origin.",
        line: s2Server1Item,
        fix: "Add exactly one package or URL origin.",
      },
      ...s2DuplicateExpectations,
    ],
    "stage 2 portable",
  );

  // Stage 3: correct just one skill path so the skill duplicate clears
  // while the server duplicate and portable origin error remain.
  const correctedOnePath = buildManifest([
    keepSkill,
    ["  # moved block now sits first"],
    auditThirdBlock,
    auditSecondRepathedBlock,
    sharedToolNoOrigin,
    sharedToolInlineDuplicate,
    keepTool,
  ]);
  const s3Local = readBelt(correctedOnePath, "local");
  const s3Portable = readBelt(correctedOnePath, "portable");
  assertNoUsableBelt(s3Local, "stage 3 local");
  assertNoUsableBelt(s3Portable, "stage 3 portable");

  const s3Server1Item = physicalLine(correctedOnePath, "  - kind: tool", 1);
  const s3Server1Name = physicalLine(
    correctedOnePath,
    'server: "shared-tools"',
  );
  const s3Server2Name = physicalLine(
    correctedOnePath,
    "server: 'shared-tools'",
  );

  const s3ServerExpectation = [
    {
      field: "items[4].server",
      message: "Server name is repeated.",
      line: s3Server2Name,
      pointsTo: { field: "items[3].server", line: s3Server1Name },
    },
  ];
  assertProblems(s3Local.problems, s3ServerExpectation, "stage 3 local");
  assertProblems(
    s3Portable.problems,
    [
      {
        field: "items[3]",
        message: "Portable tool servers require an origin.",
        line: s3Server1Item,
        fix: "Add exactly one package or URL origin.",
      },
      ...s3ServerExpectation,
    ],
    "stage 3 portable",
  );

  // Stage 4: remove the duplicate server entry.
  // The remaining error depends solely on portable mode.
  const portableOnlyRemaining = buildManifest([
    keepSkill,
    ["  # moved block now sits first"],
    auditThirdBlock,
    auditSecondRepathedBlock,
    sharedToolNoOrigin,
    keepTool,
  ]);
  const s4Local = readBelt(portableOnlyRemaining, "local");
  const s4Portable = readBelt(portableOnlyRemaining, "portable");
  assert.equal(s4Local.ok, true, "stage 4 should pass in local mode");
  assertNoUsableBelt(s4Portable, "stage 4 portable");

  assertProblems(
    s4Portable.problems,
    [
      {
        field: "items[3]",
        message: "Portable tool servers require an origin.",
        line: physicalLine(portableOnlyRemaining, "  - kind: tool", 1),
        fix: "Add exactly one package or URL origin.",
      },
    ],
    "stage 4 portable",
  );

  // Stage 5: add the missing origin so both modes succeed while preserving unrelated pins.
  const repaired = buildManifest([
    keepSkill,
    ["  # moved block now sits first"],
    auditThirdBlock,
    auditSecondRepathedBlock,
    sharedToolWithOrigin,
    keepTool,
  ]);
  const s5Local = readBelt(repaired, "local");
  const s5Portable = readBelt(repaired, "portable");
  assert.equal(s5Local.ok, true, "stage 5 local should succeed");
  assert.equal(s5Portable.ok, true, "stage 5 portable should succeed");

  const expectedBelt = {
    format_version: 1,
    name: "repeated-member-repairs",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "keep-skill",
        repo: "github.com/example-org/unrelated-skills",
        path: "skills/keep-me",
        commit: KEEP_COMMIT,
      },
      {
        kind: "skill",
        name: "audit-third",
        repo: "github.com/example-org/sample-skills",
        path: "skills/audit",
        commit: THIRD_COMMIT,
      },
      {
        kind: "skill",
        name: "audit-second",
        repo: "github.com/example-org/sample-skills",
        path: "skills/audit-extra",
        commit: SECOND_COMMIT,
      },
      {
        kind: "tool",
        server: "shared-tools",
        package: "npm:@example-org/shared-tools@1.2.3",
        tools: [
          {
            name: "lint_docs",
            fingerprint: SHARED_ONE_FINGERPRINT,
          },
        ],
      },
      {
        kind: "tool",
        server: "keep-tools",
        package: "npm:@example-org/keep-tools@2.3.4",
        tools: [
          {
            name: "check_keep",
            fingerprint: KEEP_FINGERPRINT,
          },
        ],
      },
    ],
  };

  assert.deepEqual(s5Local.belt, expectedBelt);
  assert.deepEqual(s5Portable.belt, expectedBelt);
});

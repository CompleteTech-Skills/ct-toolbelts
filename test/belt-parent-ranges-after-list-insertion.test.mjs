import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { groupBeltProblemsByParent } from "../packages/core/src/belt-diagnostic-parent-groups.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";

const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BAD_FINGERPRINT = "sha256:short";
const HEADER = [
  "format_version: 1",
  "name: parent-ranges",
  "version: 1.0.0",
  `description: "wrapped description before edits ${"context ".repeat(10)}"`,
];

function server(name, tools) {
  return [
    "  - kind: tool",
    `    server: ${name}`,
    `    package: npm:@example/${name}@1.0.0`,
    "    tools:",
    ...tools.flatMap(({ name: toolName, fingerprint }) => [
      `      - name: ${toolName}`,
      `        fingerprint: ${fingerprint}`,
    ]),
  ];
}

function skill() {
  return [
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example/sample-skills",
    "    path: skills/sample-skill",
    "    commit: short",
  ];
}

function document(firstServer, secondServer, skillLines = skill()) {
  return [
    ...HEADER,
    "items:",
    ...firstServer,
    ...secondServer,
    ...skillLines,
    "",
  ].join("\n");
}

function lineOf(text, source) {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.includes(source));
  assert.notEqual(index, -1, `missing source line ${source}`);
  return index + 1;
}

function assertInvalidRevision(text, expectedGroups, expectedProblems) {
  const parsed = readBelt(text, "portable");
  assert.equal(
    parsed.ok,
    false,
    "an invalid revision must not yield a usable belt",
  );

  const groups = groupBeltProblemsByParent(parsed, text);
  assert.equal(groups.ok, false);
  assert.deepEqual(
    groups.groups.map(({ id, kind }) => [id, kind]),
    expectedGroups,
  );

  const selected = readBeltWithDiagnosticSelections(text, "portable");
  assert.equal(selected.ok, false);
  assert.deepEqual(
    selected.problems.map(({ field, line }) => [field, line]),
    expectedProblems.map(({ field, line }) => [field, line]),
  );
  for (const expected of expectedProblems) {
    const problem = selected.problems.find(
      ({ field, line }) => field === expected.field && line === expected.line,
    );
    assert.ok(problem, `missing ${expected.field} at line ${expected.line}`);
    assert.equal(problem.selection?.kind, "value");
    const lines = text.split("\n");
    const lineStart = lines
      .slice(0, problem.line - 1)
      .reduce((offset, line) => offset + line.length + 1, 0);
    const valueStart = lines[problem.line - 1].indexOf(expected.slice);
    assert.notEqual(
      valueStart,
      -1,
      `missing expected value on line ${problem.line}`,
    );
    assert.deepEqual(
      [problem.selection.start, problem.selection.end],
      [lineStart + valueStart, lineStart + valueStart + expected.slice.length],
      `selection for ${expected.field} must point to its expected occurrence on line ${problem.line}`,
    );
    assert.equal(
      text.slice(problem.selection.start, problem.selection.end),
      expected.slice,
      `selection for ${expected.field} must point into this revision`,
    );
    assert.equal(
      text.split("\n")[problem.line - 1].includes(expected.slice),
      true,
      `reported line for ${expected.field} must contain its selected source`,
    );
  }
}

test("parent groups and diagnostic ranges follow inserted and moved list entries", () => {
  const alpha = server("alpha", [
    { name: "alpha_bad", fingerprint: BAD_FINGERPRINT },
  ]);
  const beta = server("beta", [
    { name: "beta_bad", fingerprint: BAD_FINGERPRINT },
  ]);

  const initial = document(alpha, beta);
  assertInvalidRevision(
    initial,
    [
      ["items[0].tools[0]", "tool"],
      ["items[1].tools[0]", "tool"],
      ["items[2]", "skill"],
    ],
    [
      {
        field: "items[0].tools[0].fingerprint",
        line: lineOf(initial, `fingerprint: ${BAD_FINGERPRINT}`),
        slice: BAD_FINGERPRINT,
      },
      {
        field: "items[1].tools[0].fingerprint",
        line:
          lineOf(
            initial.slice(initial.indexOf("server: beta")),
            `fingerprint: ${BAD_FINGERPRINT}`,
          ) +
          initial.slice(0, initial.indexOf("server: beta")).split("\n").length -
          1,
        slice: BAD_FINGERPRINT,
      },
      {
        field: "items[2].commit",
        line: lineOf(initial, "commit: short"),
        slice: "short",
      },
    ],
  );

  const alphaWithSibling = server("alpha", [
    { name: "alpha_good", fingerprint: GOOD_FINGERPRINT },
    { name: "alpha_bad", fingerprint: BAD_FINGERPRINT },
  ]);
  const inserted = document(alphaWithSibling, beta);
  assertInvalidRevision(
    inserted,
    [
      ["items[0].tools[1]", "tool"],
      ["items[1].tools[0]", "tool"],
      ["items[2]", "skill"],
    ],
    [
      {
        field: "items[0].tools[1].fingerprint",
        line: lineOf(inserted, `fingerprint: ${BAD_FINGERPRINT}`),
        slice: BAD_FINGERPRINT,
      },
      {
        field: "items[1].tools[0].fingerprint",
        line:
          lineOf(
            inserted.slice(inserted.indexOf("server: beta")),
            `fingerprint: ${BAD_FINGERPRINT}`,
          ) +
          inserted.slice(0, inserted.indexOf("server: beta")).split("\n")
            .length -
          1,
        slice: BAD_FINGERPRINT,
      },
      {
        field: "items[2].commit",
        line: lineOf(inserted, "commit: short"),
        slice: "short",
      },
    ],
  );

  const moved = document(beta, alphaWithSibling);
  assertInvalidRevision(
    moved,
    [
      ["items[0].tools[0]", "tool"],
      ["items[1].tools[1]", "tool"],
      ["items[2]", "skill"],
    ],
    [
      {
        field: "items[0].tools[0].fingerprint",
        line: lineOf(moved, `fingerprint: ${BAD_FINGERPRINT}`),
        slice: BAD_FINGERPRINT,
      },
      {
        field: "items[1].tools[1].fingerprint",
        line:
          lineOf(
            moved.slice(moved.indexOf("server: alpha")),
            `fingerprint: ${BAD_FINGERPRINT}`,
          ) +
          moved.slice(0, moved.indexOf("server: alpha")).split("\n").length -
          1,
        slice: BAD_FINGERPRINT,
      },
      {
        field: "items[2].commit",
        line: lineOf(moved, "commit: short"),
        slice: "short",
      },
    ],
  );

  const correctedOne = document(
    beta.map((line) => line.replace(BAD_FINGERPRINT, GOOD_FINGERPRINT)),
    alphaWithSibling,
  );
  assertInvalidRevision(
    correctedOne,
    [
      ["items[1].tools[1]", "tool"],
      ["items[2]", "skill"],
    ],
    [
      {
        field: "items[1].tools[1].fingerprint",
        line:
          lineOf(
            correctedOne.slice(correctedOne.indexOf("server: alpha")),
            `fingerprint: ${BAD_FINGERPRINT}`,
          ) +
          correctedOne
            .slice(0, correctedOne.indexOf("server: alpha"))
            .split("\n").length -
          1,
        slice: BAD_FINGERPRINT,
      },
      {
        field: "items[2].commit",
        line: lineOf(correctedOne, "commit: short"),
        slice: "short",
      },
    ],
  );

  const finalText = document(
    beta.map((line) => line.replace(BAD_FINGERPRINT, GOOD_FINGERPRINT)),
    alphaWithSibling.map((line) =>
      line.replace(BAD_FINGERPRINT, GOOD_FINGERPRINT),
    ),
    skill().map((line) =>
      line.replace("commit: short", `commit: "${"0".repeat(40)}"`),
    ),
  );
  const final = readBelt(finalText, "portable");
  assert.equal(final.ok, true);
  assert.deepEqual(groupBeltProblemsByParent(final, finalText), {
    ok: true,
    groups: [],
    totalProblems: 0,
    affectedItems: 0,
    distinctTools: 0,
  });
  assert.equal(
    readBeltWithDiagnosticSelections(finalText, "portable").ok,
    true,
  );
});

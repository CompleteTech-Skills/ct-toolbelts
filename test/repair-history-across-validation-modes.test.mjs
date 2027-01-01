import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltDiagnosticModeOutline } from "../packages/core/src/belt-diagnostic-mode-outline.ts";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";

const BAD_COMMIT = "not-a-commit";
const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function skill(commit) {
  return [
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${commit}`,
  ];
}

function server({ packageLine = true, name = "site-tools" } = {}) {
  return [
    "  - kind: tool",
    `    server: ${name}`,
    ...(packageLine ? [`    package: npm:@example-org/${name}@1.2.3`] : []),
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${GOOD_FINGERPRINT}`,
  ];
}

function document(items) {
  return [
    "format_version: 1",
    'name: "validation-mode-history"',
    'version: "1.0.0"',
    'description: "Synthetic cross-mode repair history."',
    "items:",
    ...items,
    "",
  ].join("\n");
}

function signature(problem) {
  return [problem.line, problem.field, problem.message, problem.fix];
}

function sortedSignatures(problems) {
  return problems
    .map(signature)
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function outlineProblems(outline) {
  return outline.ok ? [] : outline.groups.flatMap((group) => group.problems);
}

function assertMatchesFreshReads(text, outline) {
  const local = readBelt(text, "local");
  const portable = readBelt(text, "portable");
  assert.equal(outline.ok, local.ok && portable.ok);

  const tagged = outlineProblems(outline);
  const shared = tagged.filter((problem) => problem.mode === "shared");
  const localOnly = tagged.filter((problem) => problem.mode === "local");
  const portableOnly = tagged.filter((problem) => problem.mode === "portable");
  const localProblems = local.ok ? [] : local.problems;
  const portableProblems = portable.ok ? [] : portable.problems;

  assert.deepEqual(outline.totals, {
    local: localProblems.length,
    portable: portableProblems.length,
    shared: shared.length,
    localOnly: localOnly.length,
    portableOnly: portableOnly.length,
  });
  assert.equal(
    outline.totals.shared + outline.totals.localOnly,
    localProblems.length,
  );
  assert.equal(
    outline.totals.shared + outline.totals.portableOnly,
    portableProblems.length,
  );
  assert.deepEqual(
    sortedSignatures([...shared, ...localOnly]),
    sortedSignatures(localProblems),
  );
  assert.deepEqual(
    sortedSignatures([...shared, ...portableOnly]),
    sortedSignatures(portableProblems),
  );

  if (outline.ok) {
    assert.ok(Object.hasOwn(outline, "belt"));
  } else {
    assert.equal(Object.hasOwn(outline, "belt"), false);
  }
}

test("repair undo history keeps shared and portable diagnostics distinct across edits", () => {
  const initial = document([
    ...skill(BAD_COMMIT),
    ...server({ packageLine: false }),
  ]);
  const packageFixed = document([...skill(BAD_COMMIT), ...server()]);
  const interrupted = packageFixed.replace(
    "  - kind: skill\n    name: site-check",
    "\t- kind: skill\n\t  name: site-check",
  );
  const allFixed = document([...skill(GOOD_COMMIT), ...server()]);
  const reorderedAndServerUndo = document([
    ...server({ packageLine: false }),
    ...skill(GOOD_COMMIT),
  ]);
  const revisions = [
    initial,
    packageFixed,
    interrupted,
    allFixed,
    reorderedAndServerUndo,
  ];

  const localHistory = buildBeltRepairUndoHistory(revisions, "local");
  const portableHistory = buildBeltRepairUndoHistory(revisions, "portable");
  assert.equal(Object.hasOwn(localHistory, "belt"), false);
  assert.equal(Object.hasOwn(portableHistory, "belt"), false);

  for (const [index, text] of revisions.entries()) {
    const local = readBelt(text, "local");
    const portable = readBelt(text, "portable");
    const outline = buildBeltDiagnosticModeOutline(text);
    assertMatchesFreshReads(text, outline);

    for (const [mode, fresh, history] of [
      ["local", local, localHistory],
      ["portable", portable, portableHistory],
    ]) {
      const entry = history.revisions[index];
      assert.equal(entry.ok, fresh.ok, `${mode} revision ${index}`);
      assert.equal(Object.hasOwn(entry, "belt"), false);
      assert.deepEqual(
        sortedSignatures(entry.diagnostics),
        sortedSignatures(fresh.ok ? [] : fresh.problems),
        `${mode} revision ${index} diagnostics must match a fresh read`,
      );
    }
  }

  const initialOutline = buildBeltDiagnosticModeOutline(initial);
  assert.equal(initialOutline.ok, false);
  assert.equal(initialOutline.totals.shared, 1);
  assert.equal(initialOutline.totals.localOnly, 0);
  assert.equal(initialOutline.totals.portableOnly, 1);
  const initialTagged = outlineProblems(initialOutline);
  assert.equal(
    initialTagged.find((problem) => problem.mode === "shared").field,
    "items[0].commit",
  );
  assert.equal(
    initialTagged.find((problem) => problem.mode === "portable").field,
    "items[1]",
  );

  const portableInitial = portableHistory.revisions[0];
  assert.deepEqual(
    portableInitial.diagnostics.map(({ field, status }) => [field, status]),
    [
      ["items[0].commit", "first-report"],
      ["items[1]", "first-report"],
    ],
  );
  assert.equal(
    portableInitial.diagnostics[1].message,
    outlineProblems(initialOutline).find(
      (problem) => problem.mode === "portable",
    ).message,
  );
  assert.equal(
    portableInitial.diagnostics[1].fix,
    outlineProblems(initialOutline).find(
      (problem) => problem.mode === "portable",
    ).fix,
  );

  const afterPackageFix = portableHistory.revisions[1];
  assert.equal(afterPackageFix.resolved.length, 1);
  assert.equal(afterPackageFix.resolved[0].field, "items[1]");
  assert.deepEqual(
    afterPackageFix.diagnostics.map(({ field, status }) => [field, status]),
    [["items[0].commit", "continuing"]],
  );

  const syntaxRevision = portableHistory.revisions[2];
  assert.equal(syntaxRevision.syntaxFailure, true);
  assert.equal(syntaxRevision.diagnostics.length, 1);
  assert.equal(syntaxRevision.diagnostics[0].field, "$");
  assert.deepEqual(syntaxRevision.resolved, []);
  assert.deepEqual(
    syntaxRevision.deferred.map(({ field }) => field),
    ["items[0].commit"],
  );

  const genuinelyFixed = portableHistory.revisions[3];
  assert.equal(genuinelyFixed.syntaxFailure, false);
  assert.equal(genuinelyFixed.ok, true);
  assert.deepEqual(genuinelyFixed.diagnostics, []);
  assert.equal(genuinelyFixed.resolved.length, 2);
  assert.deepEqual(genuinelyFixed.resolved.map(({ field }) => field).sort(), [
    "$",
    "items[0].commit",
  ]);

  const returnedPortableIssue = portableHistory.revisions[4];
  assert.equal(returnedPortableIssue.ok, false);
  assert.deepEqual(
    returnedPortableIssue.diagnostics.map(({ field, status }) => [
      field,
      status,
    ]),
    [["items[0]", "returned"]],
  );
  assert.equal(
    returnedPortableIssue.diagnostics[0].line,
    reorderedAndServerUndo
      .split("\n")
      .findIndex((line) => line === "  - kind: tool") + 1,
  );
  assert.match(returnedPortableIssue.diagnostics[0].fix, /package|origin/i);
  assert.equal(returnedPortableIssue.resolved.length, 0);

  const finalOutline = buildBeltDiagnosticModeOutline(reorderedAndServerUndo);
  assert.equal(finalOutline.ok, false);
  assert.deepEqual(finalOutline.totals, {
    local: 0,
    portable: 1,
    shared: 0,
    localOnly: 0,
    portableOnly: 1,
  });
  const finalProblem = outlineProblems(finalOutline)[0];
  assert.equal(finalProblem.mode, "portable");
  assert.equal(finalProblem.field, "items[0]");
  assert.equal(finalProblem.line, returnedPortableIssue.diagnostics[0].line);
  assert.equal(
    finalProblem.message,
    returnedPortableIssue.diagnostics[0].message,
  );
  assert.equal(finalProblem.fix, returnedPortableIssue.diagnostics[0].fix);

  assert.equal(readBelt(allFixed, "local").ok, true);
  assert.equal(readBelt(allFixed, "portable").ok, true);
  assert.equal(buildBeltDiagnosticModeOutline(allFixed).ok, true);
});

import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";

const BAD_VERSION = "not-semver";

function document(versionLines) {
  return [
    "format_version: 1",
    "name: scalar-style-repair",
    `description: ${BAD_VERSION}`,
    ...versionLines,
    "items:",
    "  - kind: skill",
    "    name: nearby-value",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/nearby-value",
    "    commit: 0123456789abcdef0123456789abcdef01234567",
    "",
  ].join("\n");
}

function sourceLine(text, line) {
  return text.split(/\r?\n/)[line - 1];
}

test("keeps repair diagnostics and selections tied to each scalar-style revision", () => {
  const revisions = [
    document([`version: ${BAD_VERSION}`]),
    document(["version: |", `  ${BAD_VERSION}`]),
    document([`version: "${BAD_VERSION}"`]),
    document(['version: "1.0.0"']),
    document(["version: >-", `  ${BAD_VERSION}`]),
  ];
  const history = buildBeltRepairUndoHistory(revisions, "portable");

  assert.equal(history.revisionCount, revisions.length);
  assert.equal(history.currentRevision, revisions.length - 1);
  assert.equal(history.currentOk, false);
  assert.equal(Object.hasOwn(history, "belt"), false);

  const expectedStatus = [
    "first-report",
    "first-report",
    "continuing",
    undefined,
    "returned",
  ];
  for (const [index, text] of revisions.entries()) {
    const selected = readBeltWithDiagnosticSelections(text, "portable");
    const revision = history.revisions[index];

    if (index === 3) {
      assert.equal(selected.ok, true);
      assert.equal(revision.ok, true);
      assert.deepEqual(revision.diagnostics, []);
      assert.equal(revision.resolved.length, 1);
      assert.equal(revision.resolved[0].field, "version");
      assert.equal(Object.hasOwn(selected, "problems"), false);
      assert.equal(Object.hasOwn(revision, "belt"), false);
      continue;
    }

    assert.equal(selected.ok, false);
    assert.equal(revision.ok, false);
    assert.equal(revision.syntaxFailure, index === 1 || index === 4);
    assert.equal(Object.hasOwn(selected, "belt"), false);
    assert.equal(Object.hasOwn(revision, "belt"), false);
    assert.equal(selected.problems.length, 1);
    assert.equal(revision.diagnostics.length, 1);

    const problem = selected.problems[0];
    const diagnostic = revision.diagnostics[0];
    assert.equal(problem.field, "version");
    assert.equal(diagnostic.field, problem.field);
    assert.equal(diagnostic.line, problem.line);
    assert.equal(diagnostic.message, problem.message);
    assert.equal(diagnostic.fix, problem.fix);
    assert.equal(diagnostic.status, expectedStatus[index]);
    assert.ok(problem.selection);
    assert.ok(problem.selection.start >= 0);
    assert.ok(problem.selection.end <= text.length);
    assert.ok(problem.selection.start <= problem.selection.end);

    const selectedText = text.slice(
      problem.selection.start,
      problem.selection.end,
    );
    const nearbyValueStart =
      text.indexOf(`description: ${BAD_VERSION}`) + "description: ".length;
    assert.ok(
      problem.selection.end <= nearbyValueStart ||
        problem.selection.start > nearbyValueStart + BAD_VERSION.length,
      "selection must not point at the repeated description value",
    );
    if (problem.selection.kind === "value") {
      assert.equal(
        selectedText,
        index === 2 ? `"${BAD_VERSION}"` : BAD_VERSION,
      );
      assert.match(sourceLine(text, problem.line), /^version:/);
    } else {
      assert.equal(problem.selection.kind, "line");
      assert.match(selectedText, /^version:/);
      assert.match(sourceLine(text, problem.line), /^version:/);
    }
  }

  assert.equal(history.revisions[1].diagnostics[0].line, 4);
  assert.equal(history.revisions[2].diagnostics[0].line, 4);
  assert.equal(history.revisions[4].diagnostics[0].status, "returned");
  assert.equal(history.revisions[4].diagnostics[0].earlierRevision, 1);
  assert.equal(history.revisions[4].diagnostics[0].resolvedAtRevision, 2);
  assert.equal(history.revisions[2].resolved[0].field, "version");
});

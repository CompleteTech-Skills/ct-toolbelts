import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { createBeltCorrectionSyntaxSession } from "../packages/core/src/belt-correction-syntax-interruption.ts";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";

const good = `sha256:${"a".repeat(64)}`;

function server(name, fingerprint, withAddress) {
  return [
    "  - kind: tool",
    `    server: ${name}`,
    ...(withAddress ? [`    package: npm:${name}@1.0.0`] : []),
    "    tools:",
    "      - name: check",
    `        fingerprint: ${fingerprint}`,
  ];
}

function draft(description, ...servers) {
  return [
    "format_version: 1",
    "name: repairs",
    "version: 1.0.0",
    `description: ${description}`,
    "items:",
    ...servers.flat(),
  ].join("\r\n");
}

const initial = draft(
  '"@review"',
  server("alpha", "sha256:bad", false),
  server("beta", "sha256:bad", true),
);
// The belt reader accepts a plain scalar starting with @. General YAML rejects it.
const moved = draft(
  "@review",
  server("beta", good, true),
  server("alpha", "sha256:bad", false),
);
const interruptions = [
  initial.replace('"@review"', '"unfinished'),
  `#${"é".repeat(128 * 1024)}\n${initial}`,
  // The collection parses, but the leaf exceeds the reader's data depth limit.
  `items: ${"[".repeat(11)}0${"]".repeat(11)}`,
];

for (const mode of ["local", "portable"]) {
  test(`${mode} repairs retain field errors through interrupted edits and moved servers`, () => {
    const repaired = draft(
      "@review",
      server("beta", good, true),
      server("alpha", good, mode === "portable"),
    );
    const texts = [initial, ...interruptions, moved, repaired];
    const session = createBeltCorrectionSyntaxSession(mode);
    const steps = texts.map(session.submit);
    const history = buildBeltRepairUndoHistory(texts, mode);
    const { revisions } = history;
    const first = readBelt(initial, mode);
    const restored = readBelt(moved, mode);
    assert.equal(first.ok, false);
    assert.equal(restored.ok, false);
    assert.deepEqual(
      restored.problems.map(({ field, line }) => [field, line]),
      [
        ["items[1].tools[0].fingerprint", 16],
        ...(mode === "portable" ? [["items[1]", 12]] : []),
      ],
    );

    assert.equal(steps[0].status, "validation_errors");
    assert.deepEqual(steps[0].outstandingProblems, first.problems);
    assert.equal(revisions[0].syntaxFailure, false);
    assert.deepEqual(
      revisions[0].diagnostics,
      first.problems.map((problem) => ({ ...problem, status: "first-report" })),
    );

    let previousSyntax = [];
    for (const [index, text] of interruptions.entries()) {
      const step = steps[index + 1];
      const revision = revisions[index + 1];
      const failure = readBelt(text, mode);
      assert.equal(failure.ok, false);
      assert.equal(step.status, "unreadable");
      assert.equal("belt" in step, false);
      assert.deepEqual(step.syntaxProblems, failure.problems);
      assert.deepEqual(step.lastReadable, { text: initial, result: first });
      assert.deepEqual(step.outstandingProblems, first.problems);
      assert.deepEqual(step.comparison, {
        remaining: first.problems,
        resolved: [],
        newlyReported: [],
      });
      assert.equal(revision.syntaxFailure, true);
      assert.equal("belt" in revision, false);
      assert.deepEqual(revision.deferred, first.problems);
      assert.deepEqual(revision.resolved, previousSyntax);
      previousSyntax = failure.problems;
      assert.deepEqual(
        revision.diagnostics,
        failure.problems.map((problem) => ({
          ...problem,
          status: "first-report",
        })),
      );
      assert.equal(revision.correctionSession, undefined);
    }

    const recovery = steps.at(-2);
    const resumed = revisions.at(-2);
    assert.equal(recovery.status, "validation_errors");
    assert.deepEqual(recovery.syntaxProblems, []);
    assert.deepEqual(recovery.outstandingProblems, restored.problems);
    assert.deepEqual(recovery.lastReadable, { text: moved, result: restored });
    const betaProblem = first.problems.find(
      (problem) => problem.field === "items[1].tools[0].fingerprint",
    );
    assert.deepEqual(recovery.comparison, {
      remaining: restored.problems,
      resolved: [betaProblem],
      newlyReported: [],
    });
    assert.deepEqual(
      compareBeltCorrectionSession(first, initial, restored, moved),
      recovery.comparison,
    );
    assert.equal(resumed.syntaxFailure, false);
    assert.deepEqual(resumed.deferred, []);
    assert.deepEqual(resumed.resolved, [...previousSyntax, betaProblem]);
    assert.deepEqual(resumed.correctionSession, recovery.comparison);
    assert.deepEqual(
      resumed.diagnostics,
      restored.problems.map((problem) => ({
        ...problem,
        status: "continuing",
        earlierRevision: 0,
      })),
    );

    const final = steps.at(-1);
    assert.equal(final.status, "valid");
    assert.deepEqual(final.belt, readBelt(repaired, mode).belt);
    assert.deepEqual(final.comparison, {
      remaining: [],
      resolved: restored.problems,
      newlyReported: [],
    });
    assert.equal(history.currentOk, true);
    assert.deepEqual(history.diagnostics, []);
    assert.deepEqual(history.deferred, []);
    assert.deepEqual(history.resolved, restored.problems);
    assert.deepEqual(revisions.at(-1).correctionSession, final.comparison);
  });
}

test("only a non-mapping root interrupts history, while the session treats it as validation", () => {
  const text = draft("Review", server("beta", good, true)).replace(
    /    tools:[\s\S]*/,
    "    tools: [null]",
  );
  const nested = readBelt(text, "portable");
  const root = readBelt("[]", "portable");
  assert.deepEqual(
    nested.problems.map((p) => p.field),
    ["items[0].tools[0]"],
  );
  assert.deepEqual(
    root.problems.map((p) => p.field),
    ["$"],
  );

  const session = createBeltCorrectionSyntaxSession();
  session.submit(text);
  const step = session.submit("[]");
  assert.equal(step.status, "validation_errors");
  assert.deepEqual(step.outstandingProblems, root.problems);
  assert.deepEqual(step.lastReadable, { text: "[]", result: root });

  const [start, interrupted, resumed] = buildBeltRepairUndoHistory([
    text,
    "[]",
    text,
  ]).revisions;
  assert.equal(start.syntaxFailure, false);
  assert.equal(interrupted.syntaxFailure, true);
  assert.deepEqual(interrupted.deferred, nested.problems);
  assert.deepEqual(interrupted.resolved, []);
  assert.deepEqual(resumed.correctionSession.remaining, nested.problems);
  assert.deepEqual(resumed.resolved, root.problems);
  assert.equal(resumed.diagnostics[0].earlierRevision, 0);
});

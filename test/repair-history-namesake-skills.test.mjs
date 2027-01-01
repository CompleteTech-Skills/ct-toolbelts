import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";

const first = {
  kind: "skill",
  name: "review",
  repo: "github.com/example-org/checks",
  path: "skills/review",
  commit: "a".repeat(40),
};
const otherPath = { ...first, path: "extras/review" };
const otherRepo = { ...first, repo: "github.com/example-org/extras" };
const bad = (skill) => ({ ...skill, commit: "short" });
const localServer = {
  kind: "tool",
  server: "local-review",
  tools: [{ name: "review", fingerprint: `sha256:${"b".repeat(64)}` }],
};

function belt(...items) {
  return JSON.stringify(
    { format_version: 1, name: "review-belt", version: "1.0.0", items },
    null,
    2,
  );
}

function problem({ field, line, message, fix }) {
  return { field, line, message, fix };
}

for (const mode of ["local", "portable"]) {
  for (const [difference, second] of [
    ["path", otherPath],
    ["repository", otherRepo],
  ]) {
    test(`${mode} history follows namesakes with a different ${difference} across edits and undo`, () => {
      const pair = (a, b) =>
        mode === "local" ? belt(a, b, localServer) : belt(a, b);
      const docs = [
        pair(bad(first), second),
        pair(bad(second), first),
        "items:\n\t- kind: skill\n",
        pair(first, bad(second)),
        pair(second, bad(first)),
        pair(bad(first), bad(second)),
        pair(first, second),
      ];
      const history = buildBeltRepairUndoHistory(docs, mode);
      assert.equal(Object.hasOwn(history, "belt"), false);
      for (const rev of history.revisions) {
        const read = readBelt(docs[rev.revision], mode);
        assert.equal(rev.ok, read.ok);
        assert.equal(Object.hasOwn(rev, "belt"), false);
        assert.deepEqual(
          rev.diagnostics.map(problem),
          read.ok ? [] : read.problems,
        );
      }

      const [start, swap, syntax, resume, undo, both, clean] =
        history.revisions;
      const initial = problem(start.diagnostics[0]);
      assert.equal(initial.field, "items[0].commit");
      assert.deepEqual(start.diagnostics, [
        { ...initial, status: "first-report" },
      ]);
      // Same field, line and invalid value, but the other folder now needs repair.
      assert.deepEqual(swap.diagnostics, [
        { ...initial, status: "first-report" },
      ]);
      assert.deepEqual(swap.resolved, [initial]);
      assert.equal(syntax.syntaxFailure, true);
      assert.deepEqual(syntax.resolved, []);
      assert.deepEqual(syntax.deferred, [initial]);

      const moved = problem(resume.diagnostics[0]);
      assert.equal(moved.field, "items[1].commit");
      assert.deepEqual(resume.resolved, syntax.diagnostics.map(problem));
      assert.deepEqual(resume.diagnostics, [
        { ...moved, status: "continuing", earlierRevision: 1 },
      ]);
      assert.deepEqual(undo.resolved, [moved]);
      assert.deepEqual(undo.diagnostics, [
        {
          ...moved,
          status: "returned",
          earlierRevision: 0,
          resolvedAtRevision: 1,
        },
      ]);
      assert.deepEqual(both.diagnostics, [
        { ...initial, status: "continuing", earlierRevision: 4 },
        {
          ...moved,
          status: "returned",
          earlierRevision: 3,
          resolvedAtRevision: 4,
        },
      ]);
      assert.equal(clean.ok, true);
      assert.deepEqual(clean.resolved, [initial, moved]);
    });
  }

  test(`${mode} history keeps a unique skill's commit error through a repository edit`, () => {
    const history = buildBeltRepairUndoHistory(
      [belt(bad(first)), belt(bad(otherRepo)), belt(first), belt(bad(first))],
      mode,
    );
    const [start, edit, repair, undo] = history.revisions;
    const original = problem(start.diagnostics[0]);
    assert.deepEqual(edit.resolved, []);
    assert.deepEqual(edit.diagnostics, [
      { ...original, status: "continuing", earlierRevision: 0 },
    ]);
    assert.deepEqual(repair.resolved, [original]);
    assert.deepEqual(undo.diagnostics, [
      {
        ...original,
        status: "returned",
        earlierRevision: 1,
        resolvedAtRevision: 2,
      },
    ]);
  });

  test(`${mode} history recognizes a returning error after a namesake is added`, () => {
    const history = buildBeltRepairUndoHistory(
      [
        belt(bad(first)),
        belt(first, bad(otherPath)),
        belt(bad(first), otherPath),
      ],
      mode,
    );
    assert.deepEqual(history.diagnostics, [
      {
        ...problem(history.revisions[0].diagnostics[0]),
        status: "returned",
        earlierRevision: 0,
        resolvedAtRevision: 1,
      },
    ]);
  });

  test(`${mode} history remembers namesakes that coexist only in a valid revision`, () => {
    const history = buildBeltRepairUndoHistory(
      [
        belt(bad(first)),
        belt(first, otherPath),
        belt(bad(otherPath)),
        belt(bad(first)),
      ],
      mode,
    );
    const [start, clean, replacement, undo] = history.revisions;
    assert.equal(clean.ok, true);
    assert.equal(replacement.diagnostics[0].status, "first-report");
    assert.deepEqual(undo.diagnostics, [
      {
        ...problem(start.diagnostics[0]),
        status: "returned",
        earlierRevision: 0,
        resolvedAtRevision: 1,
      },
    ]);
  });

  test(`${mode} history cannot disambiguate a repeated name and folder even with one good commit`, () => {
    const history = buildBeltRepairUndoHistory(
      [
        belt(bad(first), first),
        belt(first, bad(first)),
        belt(bad(first), bad(first)),
      ],
      mode,
    );
    for (const rev of history.revisions) {
      const errors = rev.diagnostics.filter((d) => d.field.endsWith(".commit"));
      assert.equal(errors.length, rev.revision === 2 ? 2 : 1);
      for (const error of errors) {
        assert.equal(error.status, "ambiguous");
        assert.equal(error.earlierRevision, undefined);
        assert.equal(error.resolvedAtRevision, undefined);
        assert.deepEqual(
          error.candidateRevisions,
          [undefined, [0], [0, 1]][rev.revision],
        );
      }
    }
  });
}

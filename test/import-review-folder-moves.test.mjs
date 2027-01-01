import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  compareImportReviewFolderMoves,
  importReviewFolderMovesView,
  readImportReviewFolderMovesAction,
} from "../packages/picker/src/import-review-folder-moves.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import {
  compareImportPreviews,
  importRevisionDiffSection,
} from "../packages/picker/src/import-revision-review-diff.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/skills";
const commit = "a".repeat(40);
const nested = "Skills/Checks/site_v2.1";
const cancel = { action: [IMPORT_REVIEW_CANCEL_ACTION] };

function skill(path, fields = {}) {
  return { kind: "skill", name: "site-check", repo, path, commit, ...fields };
}

async function previewBytes(bytes) {
  let fetchCalls = 0;
  const result = await previewImport(
    { kind: "file", path: "review.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        fetchCalls++;
        throw new Error("Unexpected download");
      },
    },
  );
  assert.equal(fetchCalls, 0);
  return result;
}

async function preview(...items) {
  const belt = { format_version: 1, name: "review", version: "1.0.0", items };
  const result = await previewBytes(
    new TextEncoder().encode(JSON.stringify(belt)),
  );
  assert.equal(result.status, "preview");
  return result;
}

function submit(previewId) {
  return { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [previewId] };
}

test("a possible root-to-folder move supplements the full diff and current review", async () => {
  const sibling = skill("unchanged");
  const previous = await preview(skill("."), sibling);
  const current = await preview(sibling, skill(nested));
  const before = structuredClone([previous, current]);
  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.deepEqual(comparison, compareImportPreviews(previous, current));
  assert.equal(comparison.unchangedCount, 1);
  assert.deepEqual(
    comparison.removed.map((row) => row.path),
    ["."],
  );
  assert.deepEqual(
    comparison.added.map((row) => row.path),
    [nested],
  );
  assert.deepEqual(possibleMoves, [
    {
      repo,
      name: "site-check",
      commit,
      previousPath: ".",
      currentPath: nested,
    },
  ]);

  const view = importReviewFolderMovesView(previous, current);
  const [diff, hints, ...review] = view.body;
  assert.deepEqual(diff, importRevisionDiffSection(comparison));
  assert.deepEqual(review, importReviewView(current).body);
  const html = renderNodes([hints]);
  assert.match(html, /Possible move/);
  assert.match(
    html,
    /<code>\.<\/code>.*repository root.*<code>Skills\/Checks\/site_v2\.1<\/code>/,
  );
  for (const value of [repo, "site-check", commit])
    assert.ok(html.includes(value));
  assert.doesNotMatch(html, /<(form|input|button|a)\b/);
  assert.match(view.announcement, /1 possible folder move/);
  assert.deepEqual([previous, current], before);
});

test("ambiguous copies on either side never hide a unique move in another group", async () => {
  const copy = (path) => skill(path, { name: "copy" });
  const unique = (path) => skill(path, { commit: "b".repeat(40) });
  const previous = await preview(
    skill("one"),
    skill("two"),
    copy("three"),
    unique(nested),
  );
  const current = await preview(
    copy("four"),
    unique("."),
    skill("five"),
    copy("six"),
  );
  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.removed.length, 4);
  assert.equal(comparison.added.length, 4);
  assert.deepEqual(possibleMoves, [
    {
      repo,
      name: "site-check",
      commit: "b".repeat(40),
      previousPath: nested,
      currentPath: ".",
    },
  ]);
});

test("different commits, names, repositories and tools stay separate", async () => {
  const tool = (server) => ({
    kind: "tool",
    server,
    tools: [{ name: "site-check", fingerprint: "sha256:" + "c".repeat(64) }],
  });
  const previous = await preview(skill("old"), tool("old"));
  const current = await preview(
    skill("new", { commit: "a".repeat(39) + "b" }),
    skill("other", { name: "Site-check" }),
    skill("elsewhere", { repo: "github.com/example-org/other" }),
    tool("new"),
  );
  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.removed.length, 2);
  assert.equal(comparison.added.length, 4);
  assert.deepEqual(possibleMoves, []);
  const view = importReviewFolderMovesView(previous, current);
  assert.deepEqual(view.body, [
    importRevisionDiffSection(comparison),
    ...importReviewView(current).body,
  ]);
});

test("two repositories with the same skill name and commit pair independently", async () => {
  const otherRepo = "github.com/example-org/other";
  const previous = await preview(
    skill("old"),
    skill("old", { repo: otherRepo }),
  );
  const current = await preview(
    skill("new/second", { repo: otherRepo }),
    skill("new/first"),
  );
  const { possibleMoves } = compareImportReviewFolderMoves(previous, current);
  assert.deepEqual(
    possibleMoves.map((move) => [
      move.repo,
      move.previousPath,
      move.currentPath,
    ]),
    [
      [otherRepo, "old", "new/second"],
      [repo, "old", "new/first"],
    ],
  );
  assert.match(
    importReviewFolderMovesView(previous, current).announcement,
    /2 possible folder moves/,
  );
});

test("only the current binding continues, and refresh and cancel retain the current review", async () => {
  const previous = await preview(skill("."));
  const current = await preview(skill(nested));
  const oldId = importPreviewBinding(previous);
  const currentId = importPreviewBinding(current);
  const act = (values) =>
    readImportReviewFolderMovesAction(values, previous, current);
  const stale = act(submit(oldId));
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "invalid-preview-binding");
  const cancelled = act(cancel);
  assert.equal(cancelled.status, "cancelled");
  for (const result of [stale, cancelled]) {
    const html = renderNodes(result.view.body);
    assert.ok(html.includes(result.message));
    assert.ok(html.includes(currentId));
    assert.ok(!html.includes(oldId));
    assert.match(html, /Possible move/);
  }
  const continued = act(submit(currentId));
  assert.equal(continued.status, "continue");
  assert.equal(continued.preview, current);
  assert.equal(continued.previewId, currentId);
});

test("parallel reviews of the same bytes keep their explicit bindings separate", async () => {
  const previous = await preview(skill("."));
  const current = await preview(skill(nested));
  const first = { previewId: "first-review" };
  const second = { previewId: "second-review" };
  const firstView = importReviewFolderMovesView(previous, current, first);
  assert.ok(renderNodes(firstView.body).includes(first.previewId));
  const act = (values) =>
    readImportReviewFolderMovesAction(values, previous, current, second);
  const stale = act(submit(first.previewId));
  assert.equal(stale.reason, "invalid-preview-binding");
  for (const result of [stale, act(cancel)]) {
    const html = renderNodes(result.view.body);
    assert.ok(html.includes(second.previewId));
    assert.ok(!html.includes(first.previewId));
  }
  assert.equal(act(submit(second.previewId)).preview, current);
});

test("a failed replacement cannot show a hint or continue the previous file", async () => {
  const previous = await preview(skill(nested));
  const failed = await previewBytes(Uint8Array.of(0xff));
  assert.equal(failed.status, "failed");
  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    failed,
  );
  assert.equal(comparison.reason, "current-not-preview");
  assert.deepEqual(possibleMoves, []);
  const stale = readImportReviewFolderMovesAction(
    submit(importPreviewBinding(previous)),
    previous,
    failed,
  );
  assert.equal(stale.reason, "not-previewable");
  const cancelled = readImportReviewFolderMovesAction(cancel, previous, failed);
  assert.equal(cancelled.status, "cancelled");
  for (const view of [
    importReviewFolderMovesView(previous, failed),
    stale.view,
    cancelled.view,
  ]) {
    const html = renderNodes(view.body);
    assert.match(html, /Comparison unavailable/);
    assert.match(html, /Import failed/);
    assert.ok(!html.includes(nested));
    assert.ok(!html.includes(IMPORT_REVIEW_CONTINUE_ACTION));
    assert.doesNotMatch(html, /Possible move|previewId/);
  }
});

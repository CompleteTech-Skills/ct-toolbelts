import assert from "node:assert/strict";
import test from "node:test";
import { searchView } from "../packages/picker/src/search-view.ts";

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("");
}

function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const found = findNode(node.children, predicate);
    if (found) return found;
  }
  return undefined;
}

function makeTrackedRow(id, index, kind = "skill") {
  let reads = 0;
  const row = {
    get id() {
      reads += 1;
      return id;
    },
    kind,
    name: `Item ${id}`,
    provider: "example-provider",
    sources: ["alpha"],
    trust: "Trust not known",
    scores: [{ source: "alpha", label: "match", value: index }],
  };
  return {
    row,
    reads: () => reads,
  };
}

function makeTrackedRows(count, idPrefix = "item-", kind = "skill") {
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    entries.push(makeTrackedRow(`${idPrefix}${i}`, i, kind));
  }
  return {
    rows: entries.map((entry) => entry.row),
    totalReads: () => entries.reduce((sum, entry) => sum + entry.reads(), 0),
  };
}

test("distinguishes unresolved selections from skipped-source unchecked selections across pending, partial, reordered, returning, and completed states", () => {
  const rowA = makeTrackedRow("a", 1).row;
  const rowB = makeTrackedRow("b", 2).row;
  const rowC = makeTrackedRow("c", 3).row;
  const skipped = [
    { source: "beta", reason: "timeout", message: "Source search timed out." },
  ];
  const selectedIds = ["a", "b", "c", "gone"];

  // Pending response: beta is still searching, only rowA is present so far.
  const pendingView = searchView({
    state: "results",
    text: "query",
    rows: [rowA],
    skipped: [],
    pendingSources: ["beta", "gamma"],
    selectedIds,
  });
  const pendingText = textOf(pendingView.body);
  assert.match(pendingText, /Still searching/);
  assert.match(pendingText, /beta, gamma/);
  assert.match(pendingText, /1 selected result: 1 skill, 0 tools\./);
  assert.doesNotMatch(pendingText, /could not be checked/);
  assert.doesNotMatch(pendingText, /no longer available/);
  assert.equal(
    pendingView.announcement,
    "1 result, 0 skipped sources. 2 sources still searching.",
  );

  // Partial response with reordered rows (rowC arrives before rowA) and a failed source.
  const partialView = searchView({
    state: "results",
    text: "query",
    rows: [rowC, rowA],
    skipped,
    pendingSources: [],
    selectedIds,
    unresolvedSelectionIds: ["gone"],
  });
  const partialText = textOf(partialView.body);
  assert.match(partialText, /Partial results/);
  assert.match(partialText, /2 selected results: 2 skills, 0 tools\./);
  assert.equal(
    findNode(
      partialView.body,
      (node) => node.attrs["aria-label"] === "Unresolved selections",
    ) !== undefined,
    true,
  );
  assert.match(partialText, /Selected items no longer available: gone/);
  assert.match(
    partialText,
    /2 selected items could not be checked because these sources were skipped: beta\./,
  );
  assert.equal(
    partialView.announcement,
    "2 results, 1 skipped source. 1 selected item no longer available. 2 selected items could not be checked because sources were skipped: beta.",
  );

  // Returning ID (rowB returns) with rows reordered again while failed source remains skipped.
  const returningView = searchView({
    state: "results",
    text: "query",
    rows: [rowB, rowC, rowA],
    skipped,
    pendingSources: [],
    selectedIds,
    unresolvedSelectionIds: ["gone"],
  });
  const returningText = textOf(returningView.body);
  assert.match(returningText, /3 selected results: 3 skills, 0 tools\./);
  assert.match(
    returningText,
    /1 selected item could not be checked because these sources were skipped: beta\./,
  );
  assert.match(returningText, /Selected items no longer available: gone/);
  assert.equal(
    returningView.announcement,
    "3 results, 1 skipped source. 1 selected item no longer available. 1 selected item could not be checked because sources were skipped: beta.",
  );

  // Completed response with no skipped sources: only unresolvedSelectionIds are reported.
  const completedView = searchView({
    state: "results",
    text: "query",
    rows: [rowB, rowC, rowA],
    skipped: [],
    pendingSources: [],
    selectedIds,
    unresolvedSelectionIds: ["gone"],
  });
  const completedText = textOf(completedView.body);
  assert.match(completedText, /3 selected results: 3 skills, 0 tools\./);
  assert.doesNotMatch(completedText, /could not be checked/);
  assert.equal(
    findNode(
      completedView.body,
      (node) => node.attrs["aria-label"] === "Selections could not be checked",
    ),
    undefined,
  );
  assert.match(completedText, /Selected items no longer available: gone/);
  assert.equal(
    completedView.announcement,
    "3 results, 0 skipped sources. 1 selected item no longer available.",
  );
});

test("linear row ID reads when doubling rows and selections across pending, partial, and completed states", () => {
  const skipped = [
    { source: "failed-source", reason: "error", message: "Search failed." },
  ];

  function measure(size) {
    const present = makeTrackedRows(size, "present-");
    const half = size / 2;
    const selectedIds = [];
    for (let i = 0; i < half; i += 1) {
      selectedIds.push(`present-${i}`);
    }
    for (let i = 0; i < half; i += 1) {
      selectedIds.push(`missing-${i}`);
    }

    const pendingView = searchView({
      state: "results",
      text: "scale",
      rows: present.rows,
      skipped,
      pendingSources: ["slow-source"],
      selectedIds,
    });
    const pendingReads = present.totalReads();

    const partial = makeTrackedRows(size, "present-");
    const partialView = searchView({
      state: "results",
      text: "scale",
      rows: [...partial.rows].reverse(),
      skipped,
      pendingSources: [],
      selectedIds,
    });
    const partialReads = partial.totalReads();

    const completed = makeTrackedRows(size, "present-");
    const completedView = searchView({
      state: "results",
      text: "scale",
      rows: completed.rows,
      skipped: [],
      pendingSources: [],
      selectedIds,
      unresolvedSelectionIds: selectedIds.slice(half),
    });
    const completedReads = completed.totalReads();

    assert.equal(
      pendingView.announcement,
      `${size} results, 1 skipped source. 1 source still searching.`,
    );
    assert.equal(
      partialView.announcement,
      `${size} results, 1 skipped source. ${half} selected items could not be checked because sources were skipped: failed-source.`,
    );
    assert.equal(
      completedView.announcement,
      `${size} results, 0 skipped sources. ${half} selected items no longer available.`,
    );

    assert.match(
      textOf(partialView.body),
      new RegExp(
        `${half} selected items could not be checked because these sources were skipped: failed-source\\.`,
      ),
    );
    assert.match(
      textOf(completedView.body),
      new RegExp(`${half} selected results: ${half} skills, 0 tools\\.`),
    );

    return { pendingReads, partialReads, completedReads };
  }

  const base = measure(200);
  const doubled = measure(400);

  // Doubling both rows and selections must scale reads linearly (~2x), not quadratically (~4x).
  assert.ok(
    doubled.pendingReads <= base.pendingReads * 2.1,
    `pending reads grew too fast: ${base.pendingReads} -> ${doubled.pendingReads}`,
  );
  assert.ok(
    doubled.partialReads <= base.partialReads * 2.1,
    `partial reads grew too fast: ${base.partialReads} -> ${doubled.partialReads}`,
  );
  assert.ok(
    doubled.completedReads <= base.completedReads * 2.1,
    `completed reads grew too fast: ${base.completedReads} -> ${doubled.completedReads}`,
  );

  // Pending and completed states do not need the unchecked-source lookup index at all.
  assert.equal(doubled.partialReads - doubled.completedReads, 400);
  assert.equal(doubled.pendingReads, doubled.completedReads);
});

import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  reviewOffPageSelectionTrust,
  offPageSelectionTrustReviewSection,
  offPageSelectionTrustReviewView,
} from "../packages/picker/src/off-page-selection-trust-review.ts";

function score(source, value = 10) {
  return {
    source,
    score: value,
    scale: "0-100",
    reason: "synthetic test score",
  };
}

function row(id, name, provider, sources, trust, scores = [score(sources[0])]) {
  return {
    id,
    kind: "skill",
    name,
    provider,
    sources,
    trust,
    scores,
  };
}

function snapshot(
  rows,
  selectedIds,
  {
    state = "results",
    text = "lint",
    skipped = [],
    pendingSources,
    unresolvedSelectionIds,
    allSourcesFailed,
  } = {},
) {
  if (state === "offline") {
    return { state, text, rows, selectedIds, skipped };
  }
  return {
    state,
    text,
    rows,
    selectedIds,
    skipped,
    ...(pendingSources !== undefined ? { pendingSources } : {}),
    ...(unresolvedSelectionIds !== undefined ? { unresolvedSelectionIds } : {}),
    ...(allSourcesFailed !== undefined ? { allSourcesFailed } : {}),
  };
}

test("page movement without changes never reports a trust change", () => {
  const rows = [
    row("s1", "Alpha", "org-a", ["cat-1"], "Verified publisher", [
      score("cat-1", 90),
    ]),
    row("s2", "Beta", "org-b", ["cat-1"], "Community listed", [
      score("cat-1", 80),
    ]),
    row("s3", "Gamma", "org-c", ["cat-2"], "Verified publisher", [
      score("cat-2", 75),
    ]),
    row("s4", "Delta", "org-d", ["cat-2"], "Trust not known", [
      score("cat-2", 60),
    ]),
  ];
  const before = snapshot(rows, ["s1", "s3"]);
  const after = snapshot(rows, ["s1", "s3"]);

  const summary = reviewOffPageSelectionTrust({
    previous: before,
    current: after,
    previousPage: 1,
    page: 2,
    pageSize: 2,
  });

  assert.equal(summary.hasOffPageTrustChanges, false);
  assert.equal(summary.hasAnyTrustChanges, false);
  assert.equal(summary.offPageChanged.length, 0);
  assert.equal(summary.onPageChanged.length, 0);
  assert.equal(summary.offPageUnchanged.length, 1);
  assert.equal(summary.offPageUnchanged[0].id, "s1");
  assert.equal(summary.offPageUnchanged[0].page, 1);
  assert.equal(summary.movedWithoutTrustChange.length, 2);
  assert.equal(summary.items[0].movedPage, false);
  assert.equal(summary.items[0].visibilityChanged, true);
  assert.equal(summary.items[1].movedPage, false);
  assert.equal(summary.items[1].visibilityChanged, true);
  assert.equal(summary.trustInferred, false);
  assert.equal(summary.selectionChanged, false);
  assert.equal(summary.scoresChanged, false);
  assert.equal(summary.loadInvoked, false);
  assert.deepEqual(summary.preservedSelectedIds, ["s1", "s3"]);
  assert.deepEqual(summary.items[0].scores, [score("cat-1", 90)]);
  assert.deepEqual(summary.items[1].scores, [score("cat-2", 75)]);

  const section = offPageSelectionTrustReviewSection(summary);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  assert.match(html, /No off-page trust label changes/);
  assert.match(html, /does not count as a trust change/);
});

test("two namesakes exchanging positions never report a trust change", () => {
  const first = row(
    "same-a",
    "Helper",
    "provider-one",
    ["cat-a"],
    "Verified publisher",
    [score("cat-a", 88)],
  );
  const filler = row(
    "filler-1",
    "Spacer",
    "provider-spacer",
    ["cat-a"],
    "Community listed",
    [score("cat-a", 50)],
  );
  const second = row(
    "same-b",
    "Helper",
    "provider-two",
    ["cat-b"],
    "Community listed",
    [score("cat-b", 70)],
  );

  const before = snapshot([first, filler, second], ["same-a", "same-b"]);
  const after = snapshot([second, filler, first], ["same-a", "same-b"]);

  const summary = reviewOffPageSelectionTrust({
    previous: before,
    current: after,
    previousPage: 1,
    page: 1,
    pageSize: 2,
  });

  assert.equal(summary.hasOffPageTrustChanges, false);
  assert.equal(summary.hasAnyTrustChanges, false);
  assert.equal(summary.movedWithoutTrustChange.length, 2);
  const byId = new Map(summary.items.map((item) => [item.id, item]));
  assert.equal(byId.get("same-a").location, "off-page");
  assert.equal(byId.get("same-a").previousPage, 1);
  assert.equal(byId.get("same-a").page, 2);
  assert.equal(byId.get("same-a").trustChanged, false);
  assert.equal(byId.get("same-a").duplicateName, true);

  assert.equal(byId.get("same-b").location, "on-page");
  assert.equal(byId.get("same-b").previousPage, 2);
  assert.equal(byId.get("same-b").page, 1);
  assert.equal(byId.get("same-b").trustChanged, false);
  assert.equal(byId.get("same-b").duplicateName, true);

  assert.deepEqual(summary.preservedSelectedIds, ["same-a", "same-b"]);
});

test("reports a trust label change on another page with name, provider, labels, and sources", () => {
  const onPage = row("r1", "On Page Tool", "org-a", ["cat-1"], "Verified", [
    score("cat-1", 92),
  ]);
  const filler = row("r2", "Other Tool", "org-b", ["cat-1"], "Community", [
    score("cat-1", 55),
  ]);
  const offPageBefore = row(
    "r3",
    "Off Page <script>",
    "org-c",
    ["cat-1"],
    "Verified publisher",
    [score("cat-1", 81)],
  );
  const offPageAfter = row(
    "r3",
    "Off Page <script>",
    "org-c-new",
    ["cat-2"],
    "Unverified",
    [score("cat-2", 81)],
  );

  const before = snapshot([onPage, filler, offPageBefore], ["r1", "r3"]);
  const after = snapshot([onPage, filler, offPageAfter], ["r1", "r3"]);

  const { summary, section, view } = offPageSelectionTrustReviewView({
    previous: before,
    current: after,
    page: 1,
    pageSize: 2,
  });

  assert.equal(summary.hasOffPageTrustChanges, true);
  assert.equal(summary.hasAnyTrustChanges, true);
  assert.equal(summary.offPageChanged.length, 1);
  assert.equal(summary.onPageChanged.length, 0);

  const changed = summary.offPageChanged[0];
  assert.equal(changed.id, "r3");
  assert.equal(changed.name, "Off Page <script>");
  assert.equal(changed.location, "off-page");
  assert.equal(changed.page, 2);
  assert.equal(changed.rowNumber, 1);
  assert.equal(changed.previousProvider, "org-c");
  assert.equal(changed.currentProvider, "org-c-new");
  assert.deepEqual(changed.previousSources, ["cat-1"]);
  assert.deepEqual(changed.currentSources, ["cat-2"]);
  assert.equal(changed.previousTrust, "Verified publisher");
  assert.equal(changed.currentTrust, "Unverified");
  assert.deepEqual(changed.scores, [score("cat-2", 81)]);

  // Selection and scores preserved without trusting or loading
  assert.deepEqual(summary.preservedSelectedIds, ["r1", "r3"]);
  assert.equal(summary.selectionChanged, false);
  assert.equal(summary.scoresChanged, false);
  assert.equal(summary.trustInferred, false);
  assert.equal(summary.loadInvoked, false);

  // Plain-text rendering escapes HTML
  assert.ok(section !== null);
  const html = renderNodes([section]);
  assert.match(html, /Off Page &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /org-c/);
  assert.match(html, /org-c-new/);
  assert.match(html, /cat-1/);
  assert.match(html, /cat-2/);
  assert.match(html, /Verified publisher/);
  assert.match(html, /Unverified/);
  assert.match(html, /Page 2, row 1/);
  assert.match(view.announcement ?? "", /1 off-page trust label change/);
});

test("distinguishes an off-page match from unavailable and missing results during partial recovery", () => {
  const onPage = row("p1", "Visible", "org-a", ["cat-1"], "Verified");
  const filler = row("p2", "Spacer", "org-a", ["cat-1"], "Verified");
  const offPageBefore = row("p3", "Elsewhere", "org-b", ["cat-1"], "Verified");
  const offPageAfter = row("p3", "Elsewhere", "org-b", ["cat-1"], "Community");
  const unverified = row("p4", "Skipped Item", "org-c", ["cat-2"], "Verified");
  const confirmedMissing = row(
    "p5",
    "Unresolved Item",
    "org-d",
    ["cat-1"],
    "Verified",
  );

  const before = snapshot(
    [onPage, filler, offPageBefore, unverified, confirmedMissing],
    ["p1", "p3", "p4", "p5"],
  );
  const after = snapshot(
    [onPage, filler, offPageAfter],
    ["p1", "p3", "p4", "p5"],
    {
      skipped: [{ source: "cat-2", reason: "timeout" }],
      unresolvedSelectionIds: ["p5"],
    },
  );

  const summary = reviewOffPageSelectionTrust({
    previous: before,
    current: after,
    page: 1,
    pageSize: 2,
  });

  assert.equal(summary.isPartialRecovery, true);
  assert.deepEqual(summary.skippedSources, ["cat-2"]);

  assert.equal(summary.offPageChanged.length, 1);
  assert.equal(summary.offPageChanged[0].id, "p3");
  assert.equal(summary.offPageChanged[0].location, "off-page");

  assert.equal(summary.unavailable.length, 1);
  assert.equal(summary.unavailable[0].id, "p4");
  assert.equal(summary.unavailable[0].location, "unavailable");
  assert.equal(summary.unavailable[0].deletionConfirmed, false);

  assert.equal(summary.missing.length, 1);
  assert.equal(summary.missing[0].id, "p5");
  assert.equal(summary.missing[0].location, "missing");
  assert.equal(summary.missing[0].deletionConfirmed, false);

  const section = offPageSelectionTrustReviewSection(summary);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  assert.match(html, /Changed trust labels on other pages/);
  assert.match(html, /Missing from current results/);
  assert.match(html, /Unavailable during partial recovery/);
  assert.match(html, /deletion is not confirmed/);
  assert.match(html, /not confirmed missing/);
});

test("reports offline refresh comparison clearly and preserves selection and scores", () => {
  const onPage = row("o1", "Visible", "org-a", ["cat-1"], "Verified", [
    score("cat-1", 80),
  ]);
  const filler = row("o2", "Filler", "org-a", ["cat-1"], "Verified", [
    score("cat-1", 40),
  ]);
  const offBefore = row("o3", "Saved Item", "org-b", ["cat-1"], "Verified", [
    score("cat-1", 77),
  ]);
  const offAfter = row(
    "o3",
    "Saved Item",
    "org-b",
    ["cat-1"],
    "Trust not known",
    [score("cat-1", 77)],
  );

  const before = snapshot([onPage, filler, offBefore], ["o1", "o3"]);
  const after = snapshot([onPage, filler, offAfter], ["o1", "o3"], {
    state: "offline",
    skipped: [{ source: "cat-1", reason: "offline" }],
  });

  const beforeCopy = structuredClone(before);
  const afterCopy = structuredClone(after);

  const summary = reviewOffPageSelectionTrust({
    previous: before,
    current: after,
    page: 1,
    pageSize: 2,
  });

  assert.equal(summary.isOffline, true);
  assert.equal(summary.hasOffPageTrustChanges, true);
  assert.equal(summary.offPageChanged.length, 1);
  assert.equal(summary.offPageChanged[0].id, "o3");
  assert.equal(summary.offPageChanged[0].currentTrust, "Trust not known");
  assert.deepEqual(summary.preservedSelectedIds, ["o1", "o3"]);
  assert.deepEqual(summary.offPageChanged[0].scores, [score("cat-1", 77)]);
  assert.match(summary.announcement ?? "", /saved offline results/);

  const section = offPageSelectionTrustReviewSection(summary);
  assert.ok(section !== null);
  assert.match(
    renderNodes([section]),
    /Compared against saved offline results/,
  );

  // Inputs are never mutated
  assert.deepEqual(before, beforeCopy);
  assert.deepEqual(after, afterCopy);
});

test("handles loading, error, and empty current states as unavailable without confirming deletion", () => {
  const before = snapshot(
    [row("e1", "Selected", "org-a", ["cat-1"], "Verified")],
    ["e1"],
  );

  for (const current of [
    { state: "loading", text: "lint" },
    { state: "error", text: "lint", message: "network down" },
    { state: "empty" },
  ]) {
    const summary = reviewOffPageSelectionTrust({
      previous: before,
      current,
      page: 1,
      pageSize: 2,
    });
    assert.equal(summary.hasOffPageTrustChanges, false);
    assert.equal(summary.hasAnyTrustChanges, false);
    assert.equal(summary.unavailable.length, 1);
    assert.equal(summary.unavailable[0].location, "unavailable");
    assert.equal(summary.unavailable[0].deletionConfirmed, false);
    assert.equal(summary.missing.length, 0);
    assert.equal(summary.loadInvoked, false);
  }
});

test("returns null section when there are no prior selections", () => {
  const emptyBefore = snapshot(
    [row("n1", "Unselected", "org-a", ["cat-1"], "Verified")],
    [],
  );
  const summary = reviewOffPageSelectionTrust({
    previous: emptyBefore,
    current: emptyBefore,
    page: 1,
    pageSize: 2,
  });
  assert.equal(summary.items.length, 0);
  assert.equal(offPageSelectionTrustReviewSection(summary), null);
  assert.equal(summary.announcement, null);
});

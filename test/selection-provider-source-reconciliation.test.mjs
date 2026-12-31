import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  pickerSelectionProviderSourceReconciliationView,
  reconcileSelectionProviderSources,
} from "../packages/picker/src/selection-provider-source-reconciliation.ts";

function row(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: "Format helper",
    provider: "Provider A",
    sources: ["site-a"],
    trust: "Reviewed",
    scores: [],
    ...overrides,
  };
}

function resultsState(text, rows, skipped = [], selectedIds = undefined) {
  return {
    state: "results",
    text,
    rows,
    skipped,
    ...(selectedIds === undefined ? {} : { selectedIds }),
  };
}

test("gives one explanation and announcement when both provider and sites change for reordered results", () => {
  const previous = resultsState(
    "format",
    [
      row("skill-1", {
        name: "Format helper",
        provider: "Provider A",
        sources: ["site-a", "site-b"],
      }),
      row("skill-2", {
        name: "Lint helper",
        provider: "Provider C",
        sources: ["site-c"],
      }),
    ],
    [],
    ["skill-1", "skill-2"],
  );
  const current = resultsState(
    "format",
    [
      row("skill-2", {
        name: "Lint helper",
        provider: "Provider C",
        sources: ["site-c"],
      }),
      row("skill-1", {
        name: "Format helper",
        provider: "Provider B",
        sources: ["site-b", "site-d"],
      }),
    ],
    [],
    ["skill-1", "skill-2"],
  );

  const beforeSnapshot = JSON.stringify({ previous, current });
  const result = pickerSelectionProviderSourceReconciliationView({
    previous,
    current,
  });

  assert.equal(JSON.stringify({ previous, current }), beforeSnapshot);
  assert.equal(result.summary.selectionChanged, false);
  assert.equal(result.summary.loadInvoked, false);
  assert.equal(result.summary.hasChanges, true);
  assert.deepEqual(result.summary.safeSelectedIds, ["skill-1", "skill-2"]);

  const first = result.summary.items.find((item) => item.id === "skill-1");
  const second = result.summary.items.find((item) => item.id === "skill-2");
  assert.equal(first.status, "provider-and-sources-changed");
  assert.equal(first.providerChanged, true);
  assert.equal(first.sourcesChanged, true);
  assert.equal(first.previousProvider, "Provider A");
  assert.equal(first.currentProvider, "Provider B");
  assert.deepEqual(first.addedSources, ["site-d"]);
  assert.deepEqual(first.removedSources, ["site-a"]);
  assert.match(
    first.explanation,
    /Provider changed from Provider A to Provider B/,
  );
  assert.match(first.explanation, /reporting sites changed/);
  assert.match(first.explanation, /site-a, site-b/);
  assert.match(first.explanation, /site-b, site-d/);

  assert.equal(second.status, "unchanged");
  assert.equal(second.providerChanged, false);
  assert.equal(second.sourcesChanged, false);

  // Announced once, not duplicated across separate provider and coverage announcements.
  assert.match(
    result.announcement,
    /1 changed provider and sites, 1 unchanged/,
  );
  assert.equal(
    result.view.announcement.split("Selection updates:").length - 1,
    1,
  );
  assert.doesNotMatch(
    result.view.announcement,
    /selected results now name a different provider/,
  );

  // Current selection controls remain intact.
  const html = renderNodes(result.view.body);
  assert.match(html, /id="pick-items-submit"/);
  assert.match(html, /value="skill-1"/);
  assert.match(html, /value="skill-2"/);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("explains a skipped source returning under a different provider label and preserves skip reasons", () => {
  const previous = resultsState(
    "helper",
    [
      row("skill-returned", {
        name: "Doc helper",
        provider: "Provider A",
        sources: ["site-a"],
      }),
    ],
    [{ source: "site-a", reason: "timeout", message: "internal timeout" }],
    ["skill-returned"],
  );
  const current = resultsState(
    "helper",
    [
      row("skill-returned", {
        name: "Doc helper",
        provider: "Provider B",
        sources: ["site-b"],
      }),
    ],
    [
      {
        source: "site-a",
        reason: "limit-reached",
        message: "secret rate limit detail",
      },
    ],
    ["skill-returned"],
  );

  const result = pickerSelectionProviderSourceReconciliationView({
    previous,
    current,
  });

  const item = result.summary.items[0];
  assert.equal(item.status, "provider-and-sources-changed");
  assert.equal(item.foundElsewhere, true);
  assert.deepEqual(item.skippedPreviousSources, [
    { source: "site-a", reason: "limit-reached" },
  ]);
  assert.match(
    item.explanation,
    /Provider changed from Provider A to Provider B/,
  );
  assert.match(item.explanation, /site-a: Rate limit reached/);
  assert.match(item.explanation, /still returned by another responding site/);
  assert.doesNotMatch(item.explanation, /secret rate limit detail/);

  const html = renderNodes(result.view.body);
  assert.match(html, /aria-label="Skipped sources"/);
  assert.match(html, /site-a: Rate limit reached/);
  assert.doesNotMatch(html, /secret rate limit detail/);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("keeps identical sites unchanged when that earlier site is skipped", () => {
  const previous = resultsState(
    "helper",
    [row("skill-skipped", { sources: ["site-a"] })],
    [],
    ["skill-skipped"],
  );
  const current = resultsState(
    "helper",
    [row("skill-skipped", { sources: ["site-a"] })],
    [{ source: "site-a", reason: "timeout", message: "internal timeout" }],
    ["skill-skipped"],
  );

  const result = pickerSelectionProviderSourceReconciliationView({
    previous,
    current,
  });
  const item = result.summary.items[0];

  assert.equal(item.status, "unchanged");
  assert.equal(item.sourcesChanged, false);
  assert.deepEqual(item.addedSources, []);
  assert.deepEqual(item.removedSources, []);
  assert.equal(item.availability, "unresolved");
  assert.deepEqual(item.skippedPreviousSources, [
    { source: "site-a", reason: "timeout" },
  ]);
  assert.match(item.explanation, /reporting sites unchanged \(site-a/);
  assert.match(item.explanation, /site-a: Timed out/);
  assert.match(item.explanation, /availability is unresolved/);
  assert.doesNotMatch(item.explanation, /reporting sites changed/);
  assert.match(result.announcement, /1 unchanged/);
  assert.match(result.announcement, /availability unresolved at skipped sites/);
  assert.doesNotMatch(result.announcement, /changed sites/);
});

test("handles duplicate display names by ID and avoids attributing a replacement row to the old selection", () => {
  const previous = resultsState(
    "check",
    [
      row("dup-1", {
        kind: "skill",
        name: "Code check",
        provider: "Provider A",
        sources: ["site-a"],
      }),
      row("dup-2", {
        kind: "skill",
        name: "Code check",
        provider: "Provider B",
        sources: ["site-b"],
      }),
    ],
    [],
    ["dup-1", "dup-2"],
  );
  const current = resultsState(
    "check",
    [
      // Same ID as dup-1, but replaced by a different kind ("tool")
      row("dup-1", {
        kind: "tool",
        name: "Code check",
        provider: "Replacement Provider",
        sources: ["replacement-site"],
      }),
      row("dup-2", {
        kind: "skill",
        name: "Code check",
        provider: "Provider B",
        sources: ["site-b"],
      }),
    ],
    [],
    ["dup-1", "dup-2"],
  );

  const result = pickerSelectionProviderSourceReconciliationView({
    previous,
    current,
  });

  const first = result.summary.items.find((item) => item.id === "dup-1");
  const second = result.summary.items.find((item) => item.id === "dup-2");

  assert.equal(first.status, "replaced-by-different-kind");
  assert.equal(first.replacedByDifferentKind, true);
  assert.equal(first.currentProvider, null);
  assert.deepEqual(first.currentSources, []);
  assert.equal(first.selectedForLoading, false);
  assert.equal(first.deletionConfirmed, false);
  assert.equal(
    result.summary.coverage.items.find((item) => item.id === "dup-1").status,
    "missing-not-found",
  );
  assert.equal(
    result.summary.coverage.items.find((item) => item.id === "dup-1")
      .selectedForLoading,
    false,
  );
  assert.deepEqual(result.summary.coverage.safeSelectedIds, ["dup-2"]);
  assert.deepEqual(result.summary.coverage.sanitizedState.selectedIds, [
    "dup-2",
  ]);
  assert.doesNotMatch(first.explanation, /Replacement Provider/);
  assert.doesNotMatch(first.explanation, /replacement-site/);
  assert.match(first.explanation, /not attributed to it/);

  assert.equal(second.status, "unchanged");
  assert.equal(second.selectedForLoading, true);
  assert.deepEqual(result.summary.safeSelectedIds, ["dup-2"]);
  const html = renderNodes(result.view.body);
  const replacementInput = html.match(/<input\b[^>]*value="dup-1"[^>]*>/)?.[0];
  assert.ok(replacementInput);
  assert.doesNotMatch(replacementInput, /\bchecked(?:="true")?\b/);
  assert.match(html, /value="dup-2"[^>]*checked/);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("uses the first current row consistently when an ID is duplicated across kinds", () => {
  const previous = resultsState(
    "check",
    [row("dup-1", { sources: ["site-a"] })],
    [],
    ["dup-1"],
  );
  const current = resultsState(
    "check",
    [
      row("dup-1", { sources: ["site-a"] }),
      row("dup-1", { kind: "tool", sources: ["replacement-site"] }),
    ],
    [],
    ["dup-1"],
  );

  const summary = reconcileSelectionProviderSources({ previous, current });
  const item = summary.items[0];
  const coverageItem = summary.coverage.items[0];

  assert.equal(item.status, "unchanged");
  assert.equal(item.availability, "present");
  assert.equal(item.selectedForLoading, true);
  assert.equal(coverageItem.status, "still-found");
  assert.equal(coverageItem.availability, "present");
  assert.deepEqual(summary.safeSelectedIds, ["dup-1"]);
  assert.deepEqual(summary.coverage.safeSelectedIds, ["dup-1"]);
  assert.deepEqual(item.currentSources, ["site-a"]);
});

test("distinguishes a vanished selection from a skipped source and a changed publisher", () => {
  const previous = resultsState(
    "helper",
    [
      row("lost-id", {
        name: "Lost helper",
        provider: "Provider A",
        sources: ["site-a"],
      }),
      row("skipped-id", {
        name: "Paused helper",
        provider: "Provider B",
        sources: ["site-down"],
      }),
      row("publisher-id", {
        name: "Moved helper",
        provider: "Provider C",
        sources: ["site-c"],
      }),
    ],
    [],
    ["lost-id", "skipped-id", "publisher-id"],
  );
  const current = resultsState(
    "helper",
    [
      row("publisher-id", {
        name: "Moved helper",
        provider: "Provider D",
        sources: ["site-c"],
      }),
    ],
    [{ source: "site-down", reason: "offline", message: "offline" }],
    ["lost-id", "skipped-id", "publisher-id"],
  );

  const summary = reconcileSelectionProviderSources({ previous, current });
  const lost = summary.items.find((item) => item.id === "lost-id");
  const skipped = summary.items.find((item) => item.id === "skipped-id");
  const moved = summary.items.find((item) => item.id === "publisher-id");

  assert.equal(lost.status, "missing-not-found");
  assert.equal(lost.availability, "not-found");
  assert.equal(lost.selectedForLoading, false);
  assert.equal(lost.deletionConfirmed, false);
  assert.match(lost.explanation, /not returned by responding sites/i);

  assert.equal(skipped.status, "missing-source-skipped");
  assert.equal(skipped.availability, "unresolved");
  assert.equal(skipped.selectedForLoading, false);
  assert.equal(skipped.deletionConfirmed, false);
  assert.match(skipped.explanation, /site-down: Offline/);

  assert.equal(moved.status, "provider-changed");
  assert.equal(moved.availability, "present");
  assert.equal(moved.selectedForLoading, true);
  assert.deepEqual(summary.safeSelectedIds, ["publisher-id"]);
});

test("explains skipped availability when the provider changes", () => {
  const previous = resultsState(
    "helper",
    [row("provider-id", { provider: "Provider A", sources: ["site-a"] })],
    [],
    ["provider-id"],
  );
  const current = resultsState(
    "helper",
    [row("provider-id", { provider: "Provider B", sources: ["site-a"] })],
    [{ source: "site-a", reason: "timeout", message: "timed out" }],
  );

  const summary = reconcileSelectionProviderSources({ previous, current });
  const item = summary.items[0];

  assert.equal(item.status, "provider-changed");
  assert.equal(item.availability, "unresolved");
  assert.deepEqual(item.skippedPreviousSources, [
    { source: "site-a", reason: "timeout" },
  ]);
  assert.match(item.explanation, /skipped earlier sites: site-a: Timed out/);
  assert.match(item.explanation, /availability is unresolved/);
});

test("keeps offline replacement availability unresolved when no source is skipped", () => {
  const previous = resultsState(
    "helper",
    [row("offline-id", { sources: ["site-a"] })],
    [],
    ["offline-id"],
  );
  const current = {
    state: "offline",
    text: "helper",
    rows: [row("offline-id", { kind: "tool", sources: ["site-r"] })],
    skipped: [],
    selectedIds: ["offline-id"],
  };

  const summary = reconcileSelectionProviderSources({ previous, current });
  const item = summary.items[0];
  const coverageItem = summary.coverage.items[0];

  assert.equal(item.status, "replaced-by-different-kind");
  assert.equal(item.availability, "unresolved");
  assert.equal(coverageItem.status, "missing-unresolved");
  assert.equal(coverageItem.availability, "unresolved");
  assert.equal(item.selectedForLoading, false);
});

test("keeps query-changed and offline results explicit and escapes untrusted text", () => {
  const previous = resultsState(
    "alpha",
    [
      row("xss-id", {
        name: '<script>alert("x")</script>',
        provider: "<b>Old</b>",
        sources: ["site-a"],
      }),
    ],
    [],
    ["xss-id"],
  );
  const currentOffline = {
    state: "offline",
    text: "alpha",
    rows: [
      row("xss-id", {
        name: '<script>alert("x")</script>',
        provider: "<i>New</i>",
        sources: ["site-b"],
      }),
    ],
    skipped: [{ source: "site-a", reason: "offline", message: "offline" }],
    selectedIds: ["xss-id"],
  };

  const offlineView = pickerSelectionProviderSourceReconciliationView({
    previous,
    current: currentOffline,
  });
  assert.equal(offlineView.summary.isOffline, true);
  assert.match(offlineView.announcement, /saved offline results/);
  const html = renderNodes(offlineView.view.body);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;Old&lt;\/b&gt;/);
  assert.match(html, /&lt;i&gt;New&lt;\/i&gt;/);
  assert.deepEqual(accessibilityProblems(offlineView.view), []);

  const changedQuery = reconcileSelectionProviderSources({
    previous,
    current: resultsState("beta", []),
  });
  assert.equal(changedQuery.queryChanged, true);
  assert.equal(changedQuery.items[0].status, "query-changed");
  assert.equal(changedQuery.items[0].selectedForLoading, false);
});

test("returns base view without extra announcement when there are no prior selections", () => {
  const previous = resultsState("format", [row("skill-1")], [], []);
  const current = resultsState("format", [row("skill-1")], [], []);
  const result = pickerSelectionProviderSourceReconciliationView({
    previous,
    current,
  });

  assert.equal(result.section, null);
  assert.equal(result.announcement, null);
  assert.deepEqual(result.summary.items, []);
  assert.equal(result.view.announcement, "1 result, 0 skipped sources.");
});

import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionProviderChanges,
  pickerSelectionProviderChangesSection,
  pickerSelectionProviderChangesView,
} from "../packages/picker/src/picker-selection-provider-changes.ts";

function makeRow(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: "Check links",
    provider: "example-org",
    sources: ["skills.sh"],
    trust: "Verified publisher",
    scores: [{ source: "skills.sh", label: "Rating", value: 4, max: 5 }],
    ...overrides,
  };
}

function makeResults(rows, selectedIds = [], overrides = {}) {
  return {
    state: "results",
    text: "links",
    rows,
    skipped: [],
    selectedIds,
    ...overrides,
  };
}

function makeOffline(rows, selectedIds = [], skipped = undefined) {
  return {
    state: "offline",
    text: "links",
    rows,
    skipped: skipped ?? [
      { source: "skills.sh", reason: "offline", message: "Offline." },
    ],
    selectedIds,
  };
}

test("reports known provider becoming unknown and unknown becoming known", () => {
  const previous = makeResults(
    [
      makeRow("skill-to-unknown", {
        name: "Link check",
        provider: "org-alpha",
        sources: ["skills.sh"],
      }),
      makeRow("skill-from-unknown", {
        name: "Schema check",
        provider: null,
        sources: ["skillsmp"],
      }),
    ],
    ["skill-to-unknown", "skill-from-unknown"],
  );
  const current = makeResults(
    [
      makeRow("skill-to-unknown", {
        name: "Link check",
        provider: null,
        sources: ["skills.sh"],
      }),
      makeRow("skill-from-unknown", {
        name: "Schema check",
        provider: "org-beta",
        sources: ["skillsmp"],
      }),
    ],
    ["skill-to-unknown", "skill-from-unknown"],
  );
  const beforePrevious = structuredClone(previous);
  const beforeCurrent = structuredClone(current);

  const result = pickerSelectionProviderChangesView({ previous, current });

  assert.deepEqual(previous, beforePrevious);
  assert.deepEqual(current, beforeCurrent);
  assert.equal(result.summary.hasChanges, true);
  assert.equal(result.summary.trustInferred, false);
  assert.equal(result.summary.selectionChanged, false);
  assert.equal(result.summary.loadInvoked, false);
  assert.equal(result.summary.sourcesUsedAsIdentity, false);
  assert.equal(result.summary.changed.length, 2);
  assert.equal(result.summary.disappeared.length, 0);
  assert.equal(result.summary.unchanged.length, 0);

  const toUnknown = result.summary.changed[0];
  assert.equal(toUnknown.id, "skill-to-unknown");
  assert.equal(toUnknown.previousProvider, "org-alpha");
  assert.equal(toUnknown.currentProvider, null);
  assert.equal(toUnknown.providerTransition, "became-unknown");
  assert.equal(toUnknown.deletionConfirmed, false);
  assert.equal(toUnknown.sourcesUsedAsIdentity, false);

  const fromUnknown = result.summary.changed[1];
  assert.equal(fromUnknown.id, "skill-from-unknown");
  assert.equal(fromUnknown.previousProvider, null);
  assert.equal(fromUnknown.currentProvider, "org-beta");
  assert.equal(fromUnknown.providerTransition, "became-known");

  const sectionHtml = renderNodes([result.section]);
  assert.match(sectionHtml, /id="provider-changes-changed"/);
  assert.match(sectionHtml, /org-alpha/);
  assert.match(sectionHtml, /org-beta/);
  assert.match(sectionHtml, /Provider not known/);
  assert.doesNotMatch(sectionHtml, /id="provider-changes-disappeared"/);
  assert.doesNotMatch(sectionHtml, /<(?:form|button|input)\b/i);
  assert.match(
    result.view.announcement ?? "",
    /2 providers changed, 0 missing from current results, 0 unchanged/,
  );
});

test("treats different unknown provider values as unchanged", () => {
  const previous = makeResults(
    [
      makeRow("null-to-empty", { provider: null }),
      makeRow("empty-to-whitespace", { provider: "" }),
    ],
    ["null-to-empty", "empty-to-whitespace"],
  );
  const current = makeResults([
    makeRow("null-to-empty", { provider: "" }),
    makeRow("empty-to-whitespace", { provider: "   " }),
  ]);

  const result = pickerSelectionProviderChangesView({ previous, current });

  assert.equal(result.summary.hasChanges, false);
  assert.equal(result.summary.changed.length, 0);
  assert.deepEqual(
    result.summary.unchanged.map((item) => ({
      id: item.id,
      providerTransition: item.providerTransition,
    })),
    [
      { id: "null-to-empty", providerTransition: "unchanged" },
      { id: "empty-to-whitespace", providerTransition: "unchanged" },
    ],
  );
  const html = renderNodes(result.view.body);
  assert.match(html, /No provider label changes/);
  assert.doesNotMatch(html, /provider-changes-changed/);
  assert.doesNotMatch(result.view.announcement ?? "", /provider changed/);
});

test("tracks same-name skills by exact ID without confusing source labels for identity", () => {
  const previous = makeResults(
    [
      makeRow("id-1", {
        name: "Helper",
        provider: "team-one",
        sources: ["skills.sh", "skillsmp"],
      }),
      makeRow("id-2", {
        name: "Helper",
        provider: "team-two",
        sources: ["skills.sh"],
      }),
    ],
    ["id-1", "id-2"],
  );
  const current = makeResults(
    [
      makeRow("id-1", {
        name: "Helper",
        provider: "team-one-renamed",
        sources: ["skills.sh"],
      }),
      makeRow("id-2", {
        name: "Helper",
        provider: "team-two",
        sources: ["skillsmp"],
      }),
    ],
    ["id-1", "id-2"],
  );

  const summary = compareSelectionProviderChanges({ previous, current });
  assert.deepEqual(
    summary.changed.map((item) => item.id),
    ["id-1"],
  );
  assert.deepEqual(
    summary.unchanged.map((item) => item.id),
    ["id-2"],
  );
  assert.equal(summary.changed[0].previousProvider, "team-one");
  assert.equal(summary.changed[0].currentProvider, "team-one-renamed");
  assert.deepEqual(summary.changed[0].previousSources, [
    "skills.sh",
    "skillsmp",
  ]);
  assert.deepEqual(summary.changed[0].currentSources, ["skills.sh"]);

  const sectionHtml = renderNodes([
    pickerSelectionProviderChangesSection(summary),
  ]);
  assert.match(sectionHtml, /id-1/);
  assert.match(sectionHtml, /team-one/);
  assert.match(sectionHtml, /team-one-renamed/);
  assert.match(sectionHtml, /skills\.sh, skillsmp/);
  assert.match(sectionHtml, /Source labels are shown for context only/i);
  assert.doesNotMatch(sectionHtml, /id-2/);
});

test("detects provider swaps between selected IDs even when provider totals are unchanged", () => {
  const previous = makeResults(
    [
      makeRow("skill-1", { name: "Alpha", provider: "provider-a" }),
      makeRow("skill-2", { name: "Beta", provider: "provider-b" }),
    ],
    ["skill-1", "skill-2"],
  );
  const current = makeResults(
    [
      makeRow("skill-1", { name: "Alpha", provider: "provider-b" }),
      makeRow("skill-2", { name: "Beta", provider: "provider-a" }),
    ],
    ["skill-1", "skill-2"],
  );

  const summary = compareSelectionProviderChanges({ previous, current });
  assert.equal(summary.hasChanges, true);
  assert.deepEqual(
    summary.changed.map((item) => ({
      id: item.id,
      previousProvider: item.previousProvider,
      currentProvider: item.currentProvider,
      providerTransition: item.providerTransition,
    })),
    [
      {
        id: "skill-1",
        previousProvider: "provider-a",
        currentProvider: "provider-b",
        providerTransition: "changed-known",
      },
      {
        id: "skill-2",
        previousProvider: "provider-b",
        currentProvider: "provider-a",
        providerTransition: "changed-known",
      },
    ],
  );
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.disappeared.length, 0);
});

test("reports no changes for reordered pages with identical providers", () => {
  const rowA = makeRow("skill-a", { name: "First", provider: "org-a" });
  const rowB = makeRow("skill-b", { name: "Second", provider: "org-b" });
  const previous = makeResults([rowA, rowB], ["skill-a", "skill-b"]);
  const current = makeResults([rowB, rowA], ["skill-a", "skill-b"]);

  const result = pickerSelectionProviderChangesView({ previous, current });
  assert.equal(result.summary.hasChanges, false);
  assert.equal(result.summary.changed.length, 0);
  assert.equal(result.summary.disappeared.length, 0);
  assert.deepEqual(
    result.summary.unchanged.map((item) => item.id),
    ["skill-a", "skill-b"],
  );

  const html = renderNodes(result.view.body);
  assert.ok(html.indexOf("result-name-0") < html.indexOf("result-name-1"));
  assert.ok(html.indexOf(">Second<") < html.indexOf(">First<"));
  assert.match(html, /No provider label changes/);
  assert.match(html, /Reordering does not count as a change/);
  assert.doesNotMatch(html, /id="provider-changes-changed"/);
  assert.doesNotMatch(html, /id="provider-changes-disappeared"/);
  assert.match(
    result.view.announcement ?? "",
    /0 providers changed, 0 missing from current results, 2 unchanged/,
  );
});

test("keeps selection removal visible without mutating current selectedIds", () => {
  const previous = makeResults(
    [
      makeRow("skill-kept", { name: "Kept", provider: "org-a" }),
      makeRow("skill-deselected", {
        name: "Deselected",
        provider: "org-old",
      }),
    ],
    ["skill-kept", "skill-deselected"],
  );
  const current = makeResults(
    [
      makeRow("skill-kept", { name: "Kept", provider: "org-a" }),
      makeRow("skill-deselected", {
        name: "Deselected",
        provider: "org-new",
      }),
    ],
    ["skill-kept"],
  );

  const result = pickerSelectionProviderChangesView({ previous, current });
  assert.equal(result.summary.selectionChanged, false);
  assert.deepEqual(current.selectedIds, ["skill-kept"]);
  assert.equal(result.summary.changed.length, 1);
  assert.equal(result.summary.changed[0].id, "skill-deselected");
  assert.equal(result.summary.changed[0].selectedInCurrent, false);

  const html = renderNodes(result.view.body);
  assert.match(html, /value="skill-kept"[^>]*checked/);
  assert.doesNotMatch(html, /value="skill-deselected"[^>]*checked/);
  assert.match(html, /No longer selected in current results/i);
});

test("separates missing items in partial or offline responses from confirmed provider changes", () => {
  const previous = makeResults(
    [
      makeRow("skill-changed", {
        name: "Changed item",
        provider: "org-a",
        sources: ["skills.sh"],
      }),
      makeRow("skill-missing", {
        name: "Missing item",
        provider: "org-b",
        sources: ["skillsmp"],
      }),
      makeRow("skill-same", {
        name: "Same item",
        provider: null,
        sources: ["skills.sh"],
      }),
    ],
    ["skill-changed", "skill-missing", "skill-same"],
  );
  const current = makeOffline(
    [
      makeRow("skill-changed", {
        name: "Changed item",
        provider: "org-a-new",
        sources: ["skills.sh"],
      }),
      makeRow("skill-same", {
        name: "Same item",
        provider: null,
        sources: ["skills.sh"],
      }),
    ],
    ["skill-changed", "skill-same"],
    [{ source: "skillsmp", reason: "offline", message: "Offline." }],
  );

  const result = pickerSelectionProviderChangesView({ previous, current });
  assert.equal(result.summary.isOffline, true);
  assert.equal(result.summary.currentIsPartial, true);
  assert.equal(result.summary.hasChanges, true);
  assert.deepEqual(
    result.summary.changed.map((item) => item.id),
    ["skill-changed"],
  );
  assert.deepEqual(
    result.summary.disappeared.map((item) => item.id),
    ["skill-missing"],
  );
  assert.deepEqual(
    result.summary.unchanged.map((item) => item.id),
    ["skill-same"],
  );
  assert.equal(result.summary.disappeared[0].currentProvider, null);
  assert.equal(result.summary.disappeared[0].missingFromCurrent, true);
  assert.equal(result.summary.disappeared[0].deletionConfirmed, false);

  const html = renderNodes(result.view.body);
  assert.match(html, /saved offline results/i);
  assert.match(html, /partial results/i);
  assert.match(html, /id="provider-changes-changed"/);
  assert.match(html, /id="provider-changes-disappeared"/);
  assert.match(html, /not confirmed as a provider change or deletion/i);
  assert.match(html, /org-b/);
  assert.match(result.view.announcement ?? "", /saved offline results/i);
});

test("reports offline recovery when comparing a previous offline snapshot to live results", () => {
  const previous = makeOffline(
    [
      makeRow("skill-a", { name: "Alpha", provider: "cached-org" }),
      makeRow("skill-b", { name: "Beta", provider: "org-same" }),
    ],
    ["skill-a", "skill-b"],
  );
  const current = makeResults(
    [
      makeRow("skill-a", { name: "Alpha", provider: "live-org" }),
      makeRow("skill-b", { name: "Beta", provider: "org-same" }),
    ],
    ["skill-a", "skill-b"],
  );

  const result = pickerSelectionProviderChangesView({ previous, current });
  assert.equal(result.summary.isOffline, false);
  assert.equal(result.summary.returnedFromOffline, true);
  assert.equal(result.summary.changed.length, 1);
  assert.equal(result.summary.changed[0].previousProvider, "cached-org");
  assert.equal(result.summary.changed[0].currentProvider, "live-org");

  const sectionHtml = renderNodes([result.section]);
  assert.match(sectionHtml, /Compared against the previous offline snapshot/i);
  assert.match(sectionHtml, /cached-org/);
  assert.match(sectionHtml, /live-org/);
  assert.match(result.view.announcement ?? "", /previous offline snapshot/i);
});

test("returns null section when there are no prior selected items", () => {
  const previous = makeResults([makeRow("skill-a")], []);
  const current = makeResults([makeRow("skill-a")], []);
  const result = pickerSelectionProviderChangesView({ previous, current });
  assert.equal(result.section, null);
  assert.equal(result.summary.hasChanges, false);
  assert.equal(result.summary.items.length, 0);
});

test("marks items unavailable when refreshed state has no results (loading, error, empty)", () => {
  const previous = makeResults(
    [makeRow("skill-a", { provider: "org-a" })],
    ["skill-a"],
  );

  for (const current of [
    { state: "loading", text: "links" },
    { state: "error", text: "links", message: "Network down." },
    { state: "empty" },
  ]) {
    const result = pickerSelectionProviderChangesView({ previous, current });
    assert.equal(result.summary.unavailable.length, 1);
    assert.equal(result.summary.changed.length, 0);
    assert.equal(result.summary.disappeared.length, 0);
    assert.equal(result.summary.unavailable[0].currentProvider, null);
    assert.equal(result.summary.unavailable[0].status, "unavailable");
    assert.equal(result.summary.unavailable[0].selectedInCurrent, null);
    assert.equal(
      result.summary.unavailable[0].providerTransition,
      "unavailable",
    );
    const html = renderNodes(result.view.body);
    assert.match(html, /id="provider-changes-unavailable"/);
    assert.match(html, /org-a/);
    assert.match(html, /Selection status unknown \(no refreshed results\)/);
    assert.doesNotMatch(html, /No longer selected/);
  }
});

test("renders untrusted names, IDs, providers, and sources as plain escaped text", () => {
  const xss = '<script>alert("xss")</script>';
  const previous = makeResults(
    [
      makeRow(xss, {
        name: xss,
        provider: xss,
        sources: [xss],
      }),
    ],
    [xss],
  );
  const current = makeResults(
    [
      makeRow(xss, {
        name: xss,
        provider: "<b>new-provider</b>",
        sources: ["<i>src</i>"],
      }),
    ],
    [xss],
  );

  const result = pickerSelectionProviderChangesView({ previous, current });
  const page = renderPage(result.view);
  assert.ok(!page.includes("<script>alert"));
  assert.ok(!page.includes("<b>new-provider</b>"));
  assert.ok(!page.includes("<i>src</i>"));
  assert.match(page, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.match(page, /&lt;b&gt;new-provider&lt;\/b&gt;/);
  assert.match(page, /&lt;i&gt;src&lt;\/i&gt;/);
});

test("matches exact selected IDs, respects previousSelectedIds override, and deduplicates", () => {
  const previous = makeResults(
    [
      makeRow("skill-a", { provider: "org-a" }),
      makeRow("SKILL-A", { provider: "org-upper" }),
      makeRow("skill-b", { provider: "org-b" }),
    ],
    ["skill-b"],
  );
  const current = makeResults(
    [
      makeRow("skill-a", { provider: "org-a-changed" }),
      makeRow("SKILL-A", { provider: "org-upper" }),
      makeRow("skill-b", { provider: "org-b" }),
    ],
    ["skill-b"],
  );

  const summary = compareSelectionProviderChanges({
    previous,
    current,
    previousSelectedIds: ["skill-a", "skill-a", "SKILL-A", "does-not-exist"],
  });
  assert.deepEqual(
    summary.items.map((item) => item.id),
    ["skill-a", "SKILL-A"],
  );
  assert.deepEqual(
    summary.changed.map((item) => item.id),
    ["skill-a"],
  );
  assert.deepEqual(
    summary.unchanged.map((item) => item.id),
    ["SKILL-A"],
  );
});

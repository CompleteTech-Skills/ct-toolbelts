import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionTrustChanges,
  pickerSelectionTrustChangesSection,
  pickerSelectionTrustChangesView,
} from "../packages/picker/src/picker-selection-trust-changes.ts";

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

test("reports a known trust label becoming unknown without inferring new trust", () => {
  const previous = makeResults(
    [makeRow("skill-a", { trust: "Verified publisher" })],
    ["skill-a"],
  );
  const current = makeResults(
    [makeRow("skill-a", { trust: "Trust not known" })],
    ["skill-a"],
  );
  const beforePrevious = structuredClone(previous);
  const beforeCurrent = structuredClone(current);

  const result = pickerSelectionTrustChangesView({ previous, current });

  assert.deepEqual(previous, beforePrevious);
  assert.deepEqual(current, beforeCurrent);
  assert.equal(result.summary.hasChanges, true);
  assert.equal(result.summary.trustInferred, false);
  assert.equal(result.summary.selectionChanged, false);
  assert.equal(result.summary.loadInvoked, false);
  assert.equal(result.summary.changed.length, 1);
  assert.equal(result.summary.disappeared.length, 0);
  assert.equal(result.summary.unchanged.length, 0);

  const item = result.summary.changed[0];
  assert.equal(item.id, "skill-a");
  assert.equal(item.previousTrust, "Verified publisher");
  assert.equal(item.currentTrust, "Trust not known");
  assert.equal(item.status, "changed");
  assert.equal(item.deletionConfirmed, false);

  const html = renderNodes(result.view.body);
  assert.match(html, /id="trust-changes-changed"/);
  assert.match(html, /Verified publisher/);
  assert.match(html, /Trust not known/);
  assert.doesNotMatch(html, /id="trust-changes-disappeared"/);
  assert.doesNotMatch(html, /value="load"|name="action" value="load"/);
  assert.match(
    result.view.announcement ?? "",
    /1 trust label changed, 0 disappeared, 0 unchanged/,
  );
});

test("detects two items exchanging trust labels even when aggregate counts stay constant", () => {
  const previous = makeResults(
    [
      makeRow("skill-1", { name: "Alpha", trust: "Verified publisher" }),
      makeRow("skill-2", { name: "Beta", trust: "Trust not known" }),
    ],
    ["skill-1", "skill-2"],
  );
  const current = makeResults(
    [
      makeRow("skill-1", { name: "Alpha", trust: "Trust not known" }),
      makeRow("skill-2", { name: "Beta", trust: "Verified publisher" }),
    ],
    ["skill-1", "skill-2"],
  );

  const summary = compareSelectionTrustChanges({ previous, current });
  assert.equal(summary.hasChanges, true);
  assert.deepEqual(
    summary.changed.map((item) => ({
      id: item.id,
      previousTrust: item.previousTrust,
      currentTrust: item.currentTrust,
    })),
    [
      {
        id: "skill-1",
        previousTrust: "Verified publisher",
        currentTrust: "Trust not known",
      },
      {
        id: "skill-2",
        previousTrust: "Trust not known",
        currentTrust: "Verified publisher",
      },
    ],
  );
  assert.equal(summary.unchanged.length, 0);
  assert.equal(summary.disappeared.length, 0);
});

test("reports no changes for an unchanged selection returned in a different order", () => {
  const rowA = makeRow("skill-a", {
    name: "First",
    trust: "Verified publisher",
  });
  const rowB = makeRow("skill-b", {
    name: "Second",
    trust: "Community reviewed",
  });
  const previous = makeResults([rowA, rowB], ["skill-a", "skill-b"]);
  const current = makeResults([rowB, rowA], ["skill-a", "skill-b"]);

  const result = pickerSelectionTrustChangesView({ previous, current });
  assert.equal(result.summary.hasChanges, false);
  assert.equal(result.summary.changed.length, 0);
  assert.equal(result.summary.disappeared.length, 0);
  assert.deepEqual(
    result.summary.unchanged.map((item) => item.id),
    ["skill-a", "skill-b"],
  );

  const html = renderNodes(result.view.body);
  // Preserves refreshed search result order in the composed search view.
  assert.ok(html.indexOf("result-name-0") < html.indexOf("result-name-1"));
  assert.ok(html.indexOf(">Second<") < html.indexOf(">First<"));
  assert.match(html, /No trust label changes/);
  assert.doesNotMatch(html, /id="trust-changes-changed"/);
  assert.doesNotMatch(html, /id="trust-changes-disappeared"/);
  assert.match(
    result.view.announcement ?? "",
    /0 trust labels changed, 0 disappeared, 2 unchanged/,
  );
});

test("handles an offline refresh and separates disappeared items from changed labels", () => {
  const previous = makeResults(
    [
      makeRow("skill-changed", {
        name: "Changed item",
        trust: "Verified publisher",
        provider: "org-a",
        sources: ["skills.sh"],
      }),
      makeRow("skill-missing", {
        name: "Missing item",
        trust: "Community reviewed",
        provider: "org-b",
        sources: ["skillsmp"],
      }),
      makeRow("skill-same", {
        name: "Same item",
        trust: "Trust not known",
        provider: "org-c",
        sources: ["skills.sh"],
      }),
    ],
    ["skill-changed", "skill-missing", "skill-same"],
  );
  const current = makeOffline(
    [
      makeRow("skill-changed", {
        name: "Changed item",
        trust: "Trust not known",
        provider: "org-a",
        sources: ["skills.sh"],
      }),
      makeRow("skill-same", {
        name: "Same item",
        trust: "Trust not known",
        provider: "org-c",
        sources: ["skills.sh"],
      }),
    ],
    ["skill-changed", "skill-same"],
  );

  const result = pickerSelectionTrustChangesView({ previous, current });
  assert.equal(result.summary.isOffline, true);
  assert.equal(result.summary.hasChanges, true);
  assert.deepEqual(
    result.summary.changed.map((i) => i.id),
    ["skill-changed"],
  );
  assert.deepEqual(
    result.summary.disappeared.map((i) => i.id),
    ["skill-missing"],
  );
  assert.deepEqual(
    result.summary.unchanged.map((i) => i.id),
    ["skill-same"],
  );
  assert.equal(result.summary.disappeared[0].currentTrust, null);
  assert.equal(result.summary.disappeared[0].deletionConfirmed, false);

  const html = renderNodes(result.view.body);
  assert.match(html, /Offline/);
  assert.match(html, /saved offline results/i);
  assert.match(html, /id="trust-changes-changed"/);
  assert.match(html, /id="trust-changes-disappeared"/);
  assert.match(html, /deletion is not confirmed/i);
  assert.match(html, /Community reviewed/);
  // Selection from current state is preserved untouched (checked boxes match current.selectedIds only).
  assert.match(html, /value="skill-changed"[^>]*checked/);
  assert.match(html, /value="skill-same"[^>]*checked/);
  assert.doesNotMatch(html, /value="skill-missing"/);
  assert.match(result.view.announcement ?? "", /saved offline results/i);
});

test("preserves provider and source context for rows with identical display names", () => {
  const previous = makeResults(
    [
      makeRow("id-alpha", {
        name: "Helper",
        provider: "team-alpha",
        sources: ["skills.sh", "skillsmp"],
        trust: "Verified publisher",
      }),
      makeRow("id-beta", {
        name: "Helper",
        provider: null,
        sources: [],
        trust: "Community reviewed",
      }),
    ],
    ["id-alpha", "id-beta"],
  );
  const current = makeResults(
    [
      makeRow("id-alpha", {
        name: "Helper",
        provider: "team-alpha-renamed",
        sources: ["skillsmp"],
        trust: "Trust not known",
      }),
    ],
    ["id-alpha"],
  );

  const result = pickerSelectionTrustChangesView({ previous, current });
  const html = renderNodes([
    pickerSelectionTrustChangesSection(result.summary),
  ]);

  assert.match(html, /id-alpha/);
  assert.match(html, /id-beta/);
  assert.match(html, /team-alpha/);
  assert.match(html, /team-alpha-renamed/);
  assert.match(html, /skills\.sh, skillsmp/);
  assert.match(html, /skillsmp/);
  assert.match(html, /Provider not known/);
  assert.match(html, /No source attribution/);
});

test("returns null section when there are no prior selected items", () => {
  const previous = makeResults([makeRow("skill-a")], []);
  const current = makeResults([makeRow("skill-a")], []);
  const result = pickerSelectionTrustChangesView({ previous, current });
  assert.equal(result.section, null);
  assert.equal(result.summary.hasChanges, false);
  assert.equal(result.summary.items.length, 0);
});

test("marks items unavailable when refreshed state has no results (loading, error, empty)", () => {
  const previous = makeResults(
    [makeRow("skill-a", { trust: "Verified publisher" })],
    ["skill-a"],
  );

  for (const current of [
    { state: "loading", text: "links" },
    { state: "error", text: "links", message: "Network down." },
    { state: "empty" },
  ]) {
    const result = pickerSelectionTrustChangesView({ previous, current });
    assert.equal(result.summary.unavailable.length, 1);
    assert.equal(result.summary.changed.length, 0);
    assert.equal(result.summary.disappeared.length, 0);
    assert.equal(result.summary.unavailable[0].currentTrust, null);
    assert.equal(result.summary.unavailable[0].status, "unavailable");
    const html = renderNodes(result.view.body);
    assert.match(html, /id="trust-changes-unavailable"/);
    assert.match(html, /Verified publisher/);
  }
});

test("renders untrusted names, providers, sources, and trust labels as plain escaped text", () => {
  const xss = '<script>alert("xss")</script>';
  const previous = makeResults(
    [
      makeRow("skill-xss", {
        name: xss,
        provider: xss,
        sources: [xss],
        trust: xss,
      }),
    ],
    ["skill-xss"],
  );
  const current = makeResults(
    [
      makeRow("skill-xss", {
        name: xss,
        provider: xss,
        sources: [xss],
        trust: "<b>changed</b>",
      }),
    ],
    ["skill-xss"],
  );

  const result = pickerSelectionTrustChangesView({ previous, current });
  const page = renderPage(result.view);
  assert.ok(!page.includes("<script>alert"));
  assert.ok(!page.includes("<b>changed</b>"));
  assert.match(page, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.match(page, /&lt;b&gt;changed&lt;\/b&gt;/);
});

test("respects previousSelectedIds override and deduplicates repeated IDs", () => {
  const previous = makeResults(
    [
      makeRow("skill-a", { trust: "Verified publisher" }),
      makeRow("skill-b", { trust: "Community reviewed" }),
    ],
    ["skill-b"],
  );
  const current = makeResults(
    [
      makeRow("skill-a", { trust: "Trust not known" }),
      makeRow("skill-b", { trust: "Community reviewed" }),
    ],
    ["skill-b"],
  );

  const summary = compareSelectionTrustChanges({
    previous,
    current,
    previousSelectedIds: ["skill-a", "skill-a", "does-not-exist"],
  });
  assert.deepEqual(
    summary.items.map((item) => item.id),
    ["skill-a"],
  );
  assert.equal(summary.changed.length, 1);
  assert.equal(summary.changed[0].id, "skill-a");
});

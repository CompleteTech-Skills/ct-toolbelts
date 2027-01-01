import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  pickerSelectionProviderChangesView,
  compareSelectionProviderChanges,
} from "../packages/picker/src/picker-selection-provider-changes.ts";
import {
  pickerSelectionSourceCoverageView,
  compareSelectionSourceCoverage,
} from "../packages/picker/src/picker-selection-source-coverage.ts";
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
    provider: "Provider One",
    sources: ["site-alpha"],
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

function offlineState(text, rows, skipped = [], selectedIds = undefined) {
  return {
    state: "offline",
    text,
    rows,
    skipped,
    ...(selectedIds === undefined ? {} : { selectedIds }),
  };
}

function sortedUniqueSources(rows, ids) {
  const idSet = new Set(ids);
  const sources = new Set();
  for (const item of rows) {
    if (!idSet.has(item.id)) continue;
    for (const source of item.sources) {
      sources.add(source);
    }
  }
  return [...sources].sort();
}

function previousSelectionFrom(state, ids) {
  const byId = new Map();
  for (const item of state.rows) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return ids
    .map((id) => byId.get(id))
    .filter((item) => item !== undefined)
    .map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      sources: [...item.sources],
    }));
}

function assertAlignedById(previous, current, expectedIds) {
  const snapshot = JSON.stringify({ previous, current });
  const input = {
    previous,
    current,
    previousSelectedIds: expectedIds,
  };

  const combined = reconcileSelectionProviderSources(input);
  const coverage = compareSelectionSourceCoverage({
    previousText: previous.text,
    previousSelection: previousSelectionFrom(previous, expectedIds),
    currentState: current,
  });
  const providerChanges = compareSelectionProviderChanges(input);

  // Inputs stay untouched across all three read-only comparisons.
  assert.equal(JSON.stringify({ previous, current }), snapshot);

  // No side effects, trust inference, or identity guessing from site labels.
  assert.equal(combined.selectionChanged, false);
  assert.equal(combined.loadInvoked, false);
  assert.equal(providerChanges.selectionChanged, false);
  assert.equal(providerChanges.loadInvoked, false);
  assert.equal(providerChanges.trustInferred, false);
  assert.equal(providerChanges.sourcesUsedAsIdentity, false);

  const combinedIds = combined.items.map((item) => item.id);
  const coverageIds = coverage.items.map((item) => item.id);
  const providerIds = providerChanges.items.map((item) => item.id);
  assert.deepEqual(combinedIds, coverageIds);
  assert.deepEqual(combinedIds, providerIds);
  assert.deepEqual(combined.safeSelectedIds, coverage.safeSelectedIds);

  for (const id of combinedIds) {
    const cItem = combined.items.find((item) => item.id === id);
    const sItem = coverage.items.find((item) => item.id === id);
    const pItem = providerChanges.items.find((item) => item.id === id);

    assert.equal(cItem.sourceStatus, sItem.status);
    assert.equal(cItem.availability, sItem.availability);
    assert.equal(cItem.selectedForLoading, sItem.selectedForLoading);
    assert.deepEqual(cItem.previousSources, sItem.previousSources);
    assert.deepEqual(
      cItem.skippedPreviousSources,
      sItem.skippedPreviousSources,
    );
    assert.equal(cItem.foundElsewhere, sItem.foundElsewhere);

    assert.equal(cItem.previousProvider, pItem.previousProvider);
    assert.equal(cItem.currentProvider, pItem.currentProvider);
    assert.deepEqual(cItem.previousSources, pItem.previousSources);
    assert.equal(cItem.deletionConfirmed, false);
    assert.equal(pItem.deletionConfirmed, false);
    assert.equal(pItem.sourcesUsedAsIdentity, false);

    if (pItem.status === "changed" || pItem.status === "unchanged") {
      assert.equal(cItem.providerChanged, pItem.status === "changed");
      assert.deepEqual(cItem.currentSources, pItem.currentSources);
    } else if (pItem.status === "disappeared") {
      assert.equal(cItem.selectedForLoading, false);
      assert.equal(pItem.missingFromCurrent, true);
    }
  }

  return { combined, coverage, providerChanges };
}

function buildSnapshots() {
  const originalIds = ["skill-alpha", "skill-beta"];

  const initial = resultsState(
    "format",
    [
      row("skill-alpha", {
        name: "Format helper",
        provider: "Provider One",
        sources: ["site-alpha"],
        trust: "Reviewed",
      }),
      row("skill-beta", {
        name: "Format helper",
        provider: "Provider Two",
        sources: ["site-beta"],
        trust: "Unverified",
      }),
      row("skill-bystander", {
        name: "Format helper",
        provider: "Provider One",
        sources: ["site-gamma"],
        trust: "Reviewed",
      }),
    ],
    [],
    originalIds,
  );

  // Namesakes exchange contributing sites while overall coverage remains equal.
  // Only skill-alpha's provider label changes (to unknown null); skill-bystander
  // stays unselected and continues carrying the departed "Provider One" label.
  const exchanged = resultsState(
    "format",
    [
      row("skill-beta", {
        name: "Format helper",
        provider: "Provider Two",
        sources: ["site-alpha"],
        trust: "Unverified",
      }),
      row("skill-alpha", {
        name: "Format helper",
        provider: null,
        sources: ["site-beta"],
        trust: "Reviewed",
      }),
      row("skill-bystander", {
        name: "Format helper",
        provider: "Provider One",
        sources: ["site-gamma"],
        trust: "Reviewed",
      }),
    ],
    [],
    originalIds,
  );

  // Partial response: site-beta times out so skill-alpha is missing.
  const partial = resultsState(
    "format",
    [
      row("skill-beta", {
        name: "Format helper",
        provider: "Provider Two",
        sources: ["site-alpha"],
        trust: "Unverified",
      }),
      row("skill-bystander", {
        name: "Format helper",
        provider: "Provider One",
        sources: ["site-gamma"],
        trust: "Reviewed",
      }),
    ],
    [
      {
        source: "site-beta",
        reason: "timeout",
        message: "private timeout detail",
      },
    ],
    originalIds,
  );

  // Offline state: both site-alpha and site-beta are marked offline.
  // skill-beta remains cached from site-alpha; skill-alpha is missing.
  const offline = offlineState(
    "format",
    [
      row("skill-beta", {
        name: "Format helper",
        provider: "Provider Two",
        sources: ["site-alpha"],
        trust: "Unverified",
      }),
      row("skill-bystander", {
        name: "Format helper",
        provider: "Provider One",
        sources: ["site-gamma"],
        trust: "Reviewed",
      }),
    ],
    [
      { source: "site-alpha", reason: "offline", message: "cache-alpha" },
      { source: "site-beta", reason: "offline", message: "cache-beta" },
    ],
    originalIds,
  );

  // Recovery: skill-alpha returns under a different ID while sharing the same
  // namesake and site-beta label. It must never replace the original selection.
  const recovered = resultsState(
    "format",
    [
      row("skill-beta", {
        name: "Format helper",
        provider: "Provider Two",
        sources: ["site-alpha"],
        trust: "Unverified",
      }),
      row("skill-alpha-reissued", {
        name: "Format helper",
        provider: null,
        sources: ["site-beta"],
        trust: "Reviewed",
      }),
      row("skill-bystander", {
        name: "Format helper",
        provider: "Provider One",
        sources: ["site-gamma"],
        trust: "Reviewed",
      }),
    ],
    [],
    originalIds,
  );

  return { originalIds, initial, exchanged, partial, offline, recovered };
}

test("exchanged sites with equal overall coverage flag only the changed provider and keep bystander unselected", () => {
  const { originalIds, initial, exchanged } = buildSnapshots();

  assert.deepEqual(
    sortedUniqueSources(initial.rows, originalIds),
    sortedUniqueSources(exchanged.rows, originalIds),
  );

  const { combined, coverage, providerChanges } = assertAlignedById(
    initial,
    exchanged,
    originalIds,
  );
  assert.deepEqual(
    combined.items.map((item) => item.id),
    originalIds,
  );

  const alpha = combined.items.find((item) => item.id === "skill-alpha");
  const beta = combined.items.find((item) => item.id === "skill-beta");

  assert.equal(alpha.status, "provider-and-sources-changed");
  assert.equal(alpha.previousProvider, "Provider One");
  assert.equal(alpha.currentProvider, null);
  assert.equal(alpha.previousTrust, "Reviewed");
  assert.equal(alpha.currentTrust, "Reviewed");
  assert.deepEqual(alpha.addedSources, ["site-beta"]);
  assert.deepEqual(alpha.removedSources, ["site-alpha"]);
  assert.equal(alpha.selectedForLoading, true);

  assert.equal(beta.status, "sources-changed");
  assert.equal(beta.previousProvider, "Provider Two");
  assert.equal(beta.currentProvider, "Provider Two");
  assert.equal(beta.previousTrust, "Unverified");
  assert.equal(beta.currentTrust, "Unverified");
  assert.deepEqual(beta.addedSources, ["site-alpha"]);
  assert.deepEqual(beta.removedSources, ["site-beta"]);
  assert.equal(beta.selectedForLoading, true);

  assert.equal(
    providerChanges.items.find((item) => item.id === "skill-alpha")
      .providerTransition,
    "became-unknown",
  );
  assert.equal(
    coverage.items.find((item) => item.id === "skill-alpha").status,
    "still-found",
  );

  // Bystander carrying departed "Provider One" is never included or matched.
  assert.equal(
    combined.items.some((item) => item.id === "skill-bystander"),
    false,
  );
  assert.deepEqual(combined.safeSelectedIds, ["skill-alpha", "skill-beta"]);

  const viewResult = pickerSelectionProviderSourceReconciliationView({
    previous: initial,
    current: exchanged,
  });
  const coverageView = pickerSelectionSourceCoverageView({
    previousText: initial.text,
    previousSelection: previousSelectionFrom(initial, originalIds),
    currentState: exchanged,
  });
  const providerView = pickerSelectionProviderChangesView({
    previous: initial,
    current: exchanged,
  });

  assert.match(
    viewResult.announcement,
    /1 changed provider and sites, 1 changed sites/,
  );
  assert.match(coverageView.announcement, /2 still found, 0 unresolved/);
  assert.match(
    providerView.view.announcement,
    /1 provider changed, 0 missing from current results, 1 unchanged/,
  );

  const html = renderNodes(viewResult.view.body);
  assert.match(
    html,
    /Provider changed from Provider One to Provider not known/,
  );
  assert.match(html, /value="skill-alpha"[^>]*checked/);
  assert.match(html, /value="skill-beta"[^>]*checked/);
  const bystanderInput = html.match(
    /<input\b[^>]*value="skill-bystander"[^>]*>/,
  )?.[0];
  assert.ok(bystanderInput);
  assert.doesNotMatch(bystanderInput, /\bchecked(?:="true")?\b/);
  assert.deepEqual(accessibilityProblems(viewResult.view), []);
});

test("partial response reports the skipped site and missing selection without selecting the bystander", () => {
  const { originalIds, exchanged, partial } = buildSnapshots();

  const { combined, providerChanges } = assertAlignedById(
    exchanged,
    partial,
    originalIds,
  );
  assert.equal(providerChanges.currentIsPartial, true);

  const alpha = combined.items.find((item) => item.id === "skill-alpha");
  const beta = combined.items.find((item) => item.id === "skill-beta");

  assert.equal(alpha.status, "missing-source-skipped");
  assert.equal(alpha.availability, "unresolved");
  assert.equal(alpha.selectedForLoading, false);
  assert.equal(alpha.deletionConfirmed, false);
  assert.deepEqual(alpha.skippedPreviousSources, [
    { source: "site-beta", reason: "timeout" },
  ]);

  assert.equal(beta.status, "unchanged");
  assert.equal(beta.availability, "present");
  assert.equal(beta.selectedForLoading, true);
  assert.deepEqual(combined.safeSelectedIds, ["skill-beta"]);

  const viewResult = pickerSelectionProviderSourceReconciliationView({
    previous: exchanged,
    current: partial,
  });
  const coverageView = pickerSelectionSourceCoverageView({
    previousText: exchanged.text,
    previousSelection: previousSelectionFrom(exchanged, originalIds),
    currentState: partial,
  });

  assert.match(viewResult.announcement, /1 from skipped sources, 1 unchanged/);
  assert.match(
    coverageView.announcement,
    /1 still found, 1 unresolved, 1 skipped source/,
  );

  const html = renderNodes(viewResult.view.body);
  assert.match(html, /aria-label="Skipped sources"/);
  assert.match(html, /site-beta: Timed out/);
  assert.match(html, /Provider not known/);
  assert.match(html, /Not selected for loading/);
  assert.doesNotMatch(html, /private timeout detail/);
  const bystanderInput = html.match(
    /<input\b[^>]*value="skill-bystander"[^>]*>/,
  )?.[0];
  assert.ok(bystanderInput);
  assert.doesNotMatch(bystanderInput, /\bchecked(?:="true")?\b/);
  assert.deepEqual(accessibilityProblems(viewResult.view), []);
});

test("offline state keeps missing and cached-from-skipped selections unresolved and announces offline status", () => {
  const { originalIds, exchanged, offline } = buildSnapshots();

  const { combined, providerChanges } = assertAlignedById(
    exchanged,
    offline,
    originalIds,
  );
  assert.equal(combined.isOffline, true);
  assert.equal(providerChanges.isOffline, true);

  const alpha = combined.items.find((item) => item.id === "skill-alpha");
  const beta = combined.items.find((item) => item.id === "skill-beta");

  assert.equal(alpha.status, "missing-source-skipped");
  assert.equal(alpha.availability, "unresolved");
  assert.equal(alpha.selectedForLoading, false);
  assert.deepEqual(alpha.skippedPreviousSources, [
    { source: "site-beta", reason: "offline" },
  ]);

  assert.equal(beta.status, "unchanged");
  assert.equal(beta.availability, "unresolved");
  assert.equal(beta.selectedForLoading, true);
  assert.deepEqual(beta.skippedPreviousSources, [
    { source: "site-alpha", reason: "offline" },
  ]);

  const viewResult = pickerSelectionProviderSourceReconciliationView({
    previous: exchanged,
    current: offline,
  });
  assert.match(viewResult.announcement, /1 from skipped sources/);
  assert.match(viewResult.announcement, /1 unchanged/);
  assert.match(
    viewResult.announcement,
    /availability unresolved at skipped sites/,
  );
  assert.match(
    viewResult.announcement,
    /Compared against saved offline results/,
  );

  const html = renderNodes(viewResult.view.body);
  assert.match(html, /site-alpha: Offline/);
  assert.match(html, /site-beta: Offline/);
  assert.match(html, /Provider not known/);
  assert.doesNotMatch(html, /cache-alpha|cache-beta/);
  assert.deepEqual(accessibilityProblems(viewResult.view), []);
});

test("recovery under a new ID never replaces the original selection by site label or namesake", () => {
  const { originalIds, initial, exchanged, offline, recovered } =
    buildSnapshots();

  // From the exchanged snapshot, skill-alpha is missing (not returned) and
  // skill-alpha-reissued is never attributed to it or added to safeSelectedIds.
  const fromExchanged = assertAlignedById(exchanged, recovered, originalIds);
  const alpha = fromExchanged.combined.items.find(
    (item) => item.id === "skill-alpha",
  );
  const beta = fromExchanged.combined.items.find(
    (item) => item.id === "skill-beta",
  );

  assert.equal(alpha.status, "missing-not-found");
  assert.equal(alpha.availability, "not-found");
  assert.equal(alpha.selectedForLoading, false);
  assert.equal(alpha.deletionConfirmed, false);
  assert.equal(beta.status, "unchanged");
  assert.equal(beta.availability, "present");
  assert.equal(beta.selectedForLoading, true);
  assert.deepEqual(fromExchanged.combined.safeSelectedIds, ["skill-beta"]);
  assert.equal(
    fromExchanged.combined.items.some(
      (item) => item.id === "skill-alpha-reissued",
    ),
    false,
  );
  assert.equal(
    fromExchanged.combined.items.some((item) => item.id === "skill-bystander"),
    false,
  );

  const recoveredView = pickerSelectionProviderSourceReconciliationView({
    previous: exchanged,
    current: recovered,
  });
  assert.match(recoveredView.announcement, /1 not returned, 1 unchanged/);
  const html = renderNodes(recoveredView.view.body);
  assert.match(html, /Listing not returned by responding sites/);
  assert.match(html, /Deletion is not confirmed/);
  assert.match(html, /value="skill-beta"[^>]*checked/);
  const reissuedInput = html.match(
    /<input\b[^>]*value="skill-alpha-reissued"[^>]*>/,
  )?.[0];
  assert.ok(reissuedInput);
  assert.doesNotMatch(reissuedInput, /\bchecked(?:="true")?\b/);
  const bystanderInput = html.match(
    /<input\b[^>]*value="skill-bystander"[^>]*>/,
  )?.[0];
  assert.ok(bystanderInput);
  assert.doesNotMatch(bystanderInput, /\bchecked(?:="true")?\b/);
  assert.deepEqual(accessibilityProblems(recoveredView.view), []);

  // Returning from offline restores the surviving row and marks offline recovery.
  const fromOffline = assertAlignedById(offline, recovered, originalIds);
  assert.equal(fromOffline.providerChanges.returnedFromOffline, true);
  assert.deepEqual(
    fromOffline.combined.items.map((item) => item.id),
    ["skill-beta"],
  );
  assert.equal(fromOffline.combined.items[0].status, "unchanged");
  assert.equal(fromOffline.combined.items[0].availability, "present");
  assert.equal(fromOffline.combined.items[0].selectedForLoading, true);
  const offlineRecoveryProviderView = pickerSelectionProviderChangesView({
    previous: offline,
    current: recovered,
  });
  assert.match(
    offlineRecoveryProviderView.view.announcement,
    /Compared against the previous offline snapshot/,
  );

  // Full arc from the initial snapshot still tracks both original IDs and
  // reports skill-alpha missing and skill-beta as sources-changed.
  const fullArc = assertAlignedById(initial, recovered, originalIds);
  assert.equal(
    fullArc.combined.items.find((item) => item.id === "skill-alpha").status,
    "missing-not-found",
  );
  assert.equal(
    fullArc.combined.items.find((item) => item.id === "skill-beta").status,
    "sources-changed",
  );
  assert.deepEqual(fullArc.combined.safeSelectedIds, ["skill-beta"]);
});

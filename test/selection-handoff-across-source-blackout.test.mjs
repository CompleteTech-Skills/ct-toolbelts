import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import {
  compareSelectionProviderHandoff,
  pickerSelectionProviderHandoffView,
} from "../packages/picker/src/picker-selection-provider-handoff.ts";
import {
  compareSelectionSourceCoverage,
  pickerSelectionSourceCoverageView,
} from "../packages/picker/src/picker-selection-source-coverage.ts";
import {
  pickerSelectionProviderSourceReconciliationView,
  reconcileSelectionProviderSources,
} from "../packages/picker/src/selection-provider-source-reconciliation.ts";

const SHARED_NAME = 'Shared <script>alert("x")</script> & <b>Tool</b>';
const UNSAFE_PROVIDER = 'NewOrg <img src=x onerror="alert(1)">';
const UNSAFE_DESCRIPTION = 'Checks <svg onload="alert(2)"> & quotes "here"';
const RETRY_AT = Date.parse("2027-01-01T14:30:00.000Z");

function row(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: `Skill ${id}`,
    description: UNSAFE_DESCRIPTION,
    provider: "OriginalOrg",
    sources: ["registry-a"],
    trust: "Verified",
    scores: [{ source: "registry-a", label: "Rank", value: 9, max: 10 }],
    ...overrides,
  };
}

function resultsState(rows, overrides = {}) {
  return {
    state: "results",
    text: "shared tool",
    rows,
    skipped: [],
    ...overrides,
  };
}

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("");
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function createScenario() {
  const baseline = resultsState(
    [
      row("skill-alpha", {
        name: SHARED_NAME,
        provider: "OriginalOrg",
        sources: ["registry-a", "registry-b"],
      }),
      row("skill-beta", {
        name: "Beta Helper",
        provider: "OriginalOrg",
        sources: ["registry-c"],
        scores: [{ source: "registry-c", label: "Rank", value: 8, max: 10 }],
      }),
      row("skill-offpage", {
        name: "Offpage Monitor",
        provider: "OriginalOrg",
        sources: ["registry-a"],
      }),
      row("skill-alpha-namesake", {
        name: SHARED_NAME,
        provider: "OriginalOrg",
        sources: ["registry-a", "registry-b"],
      }),
    ],
    {
      selectedIds: ["skill-alpha", "skill-beta", "skill-offpage"],
    },
  );

  const blackoutSkipped = [
    {
      source: "registry-a",
      reason: "timeout",
      message: "Registry A timed out",
    },
    {
      source: "registry-b",
      reason: "limit-reached",
      message: "Registry B rate limit reached",
      retryAt: RETRY_AT,
    },
  ];

  // During blackout, skill-alpha loses all original sites and moves to NewOrg
  // on registry-e; skill-beta keeps OriginalOrg and gains registry-a and registry-b;
  // skill-offpage is off-page; the unselected namesake has absent metadata.
  const blackout = resultsState(
    [
      row("skill-alpha", {
        name: SHARED_NAME,
        provider: UNSAFE_PROVIDER,
        sources: ["registry-e"],
        scores: [{ source: "registry-e", label: "Rank", value: 9, max: 10 }],
      }),
      row("skill-beta", {
        name: "Beta Helper",
        provider: "OriginalOrg",
        sources: ["registry-c", "registry-a", "registry-b"],
        scores: [{ source: "registry-c", label: "Rank", value: 8, max: 10 }],
      }),
      row("skill-alpha-namesake", {
        name: SHARED_NAME,
        provider: null,
        sources: [],
        scores: [],
      }),
    ],
    {
      skipped: blackoutSkipped,
      selectedIds: ["skill-alpha", "skill-beta", "skill-offpage"],
    },
  );

  // When original sites recover, skill-alpha keeps the new provider name
  // instead of reverting to OriginalOrg.
  const restored = resultsState(
    [
      row("skill-alpha", {
        name: SHARED_NAME,
        provider: UNSAFE_PROVIDER,
        sources: ["registry-a", "registry-b", "registry-e"],
        scores: [
          { source: "registry-a", label: "Rank", value: 9, max: 10 },
          { source: "registry-e", label: "Rank", value: 9, max: 10 },
        ],
      }),
      row("skill-beta", {
        name: "Beta Helper",
        provider: "OriginalOrg",
        sources: ["registry-c", "registry-a", "registry-b"],
        scores: [{ source: "registry-c", label: "Rank", value: 8, max: 10 }],
      }),
      row("skill-alpha-namesake", {
        name: SHARED_NAME,
        provider: null,
        sources: [],
        scores: [],
      }),
    ],
    {
      skipped: [],
      selectedIds: ["skill-alpha", "skill-beta", "skill-offpage"],
    },
  );

  const previousSelection = baseline.selectedIds.map((id) => {
    const item = baseline.rows.find((entry) => entry.id === id);
    return {
      id: item.id,
      name: item.name,
      kind: item.kind,
      sources: [...item.sources],
    };
  });

  return { baseline, blackout, restored, previousSelection };
}

test("blackout handoff and coverage track stable IDs across complete original-source loss", () => {
  const { baseline, blackout, previousSelection } = createScenario();
  const baselineBefore = structuredClone(baseline);
  const blackoutBefore = structuredClone(blackout);
  const previousSelectionBefore = structuredClone(previousSelection);

  const handoff = compareSelectionProviderHandoff({
    previous: baseline,
    current: blackout,
  });
  const coverage = compareSelectionSourceCoverage({
    previousText: baseline.text,
    previousSelection,
    currentState: blackout,
  });

  assert.equal(handoff.selectionChanged, false);
  assert.equal(handoff.loadInvoked, false);
  assert.equal(handoff.hasChanges, true);
  assert.deepEqual(
    handoff.items.map((item) => item.id),
    ["skill-alpha", "skill-beta", "skill-offpage"],
  );

  const alphaHandoff = handoff.items.find((item) => item.id === "skill-alpha");
  assert.equal(alphaHandoff.status, "changed");
  assert.equal(alphaHandoff.previousProvider, "OriginalOrg");
  assert.equal(alphaHandoff.currentProvider, UNSAFE_PROVIDER);
  assert.deepEqual(alphaHandoff.previousSources, ["registry-a", "registry-b"]);
  assert.deepEqual(alphaHandoff.currentSources, ["registry-e"]);
  assert.deepEqual(alphaHandoff.skippedSources, []);
  assert.equal(alphaHandoff.deletionConfirmed, false);

  const betaHandoff = handoff.items.find((item) => item.id === "skill-beta");
  assert.equal(betaHandoff.status, "unchanged");
  assert.equal(betaHandoff.previousProvider, "OriginalOrg");
  assert.equal(betaHandoff.currentProvider, "OriginalOrg");
  assert.deepEqual(betaHandoff.previousSources, ["registry-c"]);
  assert.deepEqual(betaHandoff.currentSources, [
    "registry-c",
    "registry-a",
    "registry-b",
  ]);
  assert.deepEqual(betaHandoff.skippedSources, []);

  const offpageHandoff = handoff.items.find(
    (item) => item.id === "skill-offpage",
  );
  assert.equal(offpageHandoff.status, "source-skipped");
  assert.equal(offpageHandoff.currentProvider, null);
  assert.deepEqual(offpageHandoff.currentSources, []);
  assert.deepEqual(
    offpageHandoff.skippedSources.map((entry) => [entry.source, entry.reason]),
    [["registry-a", "timeout"]],
  );
  assert.equal(offpageHandoff.deletionConfirmed, false);

  assert.equal(coverage.queryChanged, false);
  assert.deepEqual(coverage.safeSelectedIds, ["skill-alpha", "skill-beta"]);
  assert.deepEqual(coverage.sanitizedState.selectedIds, [
    "skill-alpha",
    "skill-beta",
  ]);
  assert.deepEqual(
    coverage.items.map((item) => item.id),
    ["skill-alpha", "skill-beta", "skill-offpage"],
  );

  const alphaCoverage = coverage.items.find(
    (item) => item.id === "skill-alpha",
  );
  assert.equal(alphaCoverage.status, "still-found");
  assert.equal(alphaCoverage.availability, "present");
  assert.equal(alphaCoverage.foundElsewhere, true);
  assert.equal(alphaCoverage.selectedForLoading, true);
  assert.deepEqual(alphaCoverage.skippedPreviousSources, [
    { source: "registry-a", reason: "timeout" },
    { source: "registry-b", reason: "limit-reached" },
  ]);
  assert.deepEqual(alphaCoverage.currentSources, ["registry-e"]);

  const betaCoverage = coverage.items.find((item) => item.id === "skill-beta");
  assert.equal(betaCoverage.status, "still-found");
  assert.equal(betaCoverage.availability, "present");
  assert.equal(betaCoverage.foundElsewhere, false);
  assert.equal(betaCoverage.selectedForLoading, true);
  assert.deepEqual(betaCoverage.skippedPreviousSources, []);
  assert.deepEqual(betaCoverage.currentSources, [
    "registry-c",
    "registry-a",
    "registry-b",
  ]);

  const offpageCoverage = coverage.items.find(
    (item) => item.id === "skill-offpage",
  );
  assert.equal(offpageCoverage.status, "missing-source-skipped");
  assert.equal(offpageCoverage.availability, "unresolved");
  assert.equal(offpageCoverage.selectedForLoading, false);
  assert.deepEqual(offpageCoverage.skippedPreviousSources, [
    { source: "registry-a", reason: "timeout" },
  ]);

  assert.deepEqual(baseline, baselineBefore);
  assert.deepEqual(blackout, blackoutBefore);
  assert.deepEqual(previousSelection, previousSelectionBefore);
});

test("restoring original sites preserves the new provider name and clears skipped coverage", () => {
  const { baseline, blackout, restored, previousSelection } = createScenario();

  const fromBaseline = reconcileSelectionProviderSources({
    previous: baseline,
    current: restored,
  });
  const fromBlackout = reconcileSelectionProviderSources({
    previous: blackout,
    current: restored,
  });
  const coverageAfterRestore = compareSelectionSourceCoverage({
    previousText: baseline.text,
    previousSelection,
    currentState: restored,
  });

  assert.deepEqual(fromBaseline.skipped, []);
  assert.deepEqual(fromBaseline.safeSelectedIds, ["skill-alpha", "skill-beta"]);
  const alphaFromBaseline = fromBaseline.items.find(
    (item) => item.id === "skill-alpha",
  );
  assert.equal(alphaFromBaseline.status, "provider-and-sources-changed");
  assert.equal(alphaFromBaseline.previousProvider, "OriginalOrg");
  assert.equal(alphaFromBaseline.currentProvider, UNSAFE_PROVIDER);
  assert.equal(alphaFromBaseline.providerChanged, true);
  assert.equal(alphaFromBaseline.foundElsewhere, false);
  assert.deepEqual(alphaFromBaseline.addedSources, ["registry-e"]);
  assert.deepEqual(alphaFromBaseline.removedSources, []);
  assert.deepEqual(alphaFromBaseline.skippedPreviousSources, []);

  const alphaFromBlackout = fromBlackout.items.find(
    (item) => item.id === "skill-alpha",
  );
  assert.equal(alphaFromBlackout.status, "sources-changed");
  assert.equal(alphaFromBlackout.providerChanged, false);
  assert.equal(alphaFromBlackout.previousProvider, UNSAFE_PROVIDER);
  assert.equal(alphaFromBlackout.currentProvider, UNSAFE_PROVIDER);
  assert.deepEqual(alphaFromBlackout.addedSources, [
    "registry-a",
    "registry-b",
  ]);
  assert.deepEqual(alphaFromBlackout.removedSources, []);

  const betaFromBaseline = fromBaseline.items.find(
    (item) => item.id === "skill-beta",
  );
  assert.equal(betaFromBaseline.status, "sources-changed");
  assert.equal(betaFromBaseline.providerChanged, false);
  assert.equal(betaFromBaseline.currentProvider, "OriginalOrg");
  assert.deepEqual(betaFromBaseline.addedSources, ["registry-a", "registry-b"]);

  const offpageFromBaseline = fromBaseline.items.find(
    (item) => item.id === "skill-offpage",
  );
  assert.equal(offpageFromBaseline.status, "missing-not-found");
  assert.equal(offpageFromBaseline.providerStatus, "disappeared");
  assert.equal(offpageFromBaseline.sourceStatus, "missing-not-found");
  assert.equal(offpageFromBaseline.availability, "not-found");
  assert.equal(offpageFromBaseline.selectedForLoading, false);
  assert.equal(offpageFromBaseline.deletionConfirmed, false);

  const offpageCoverage = coverageAfterRestore.items.find(
    (item) => item.id === "skill-offpage",
  );
  assert.equal(offpageCoverage.status, "missing-not-found");
  assert.equal(offpageCoverage.availability, "not-found");
  assert.equal(offpageCoverage.selectedForLoading, false);
  assert.deepEqual(offpageCoverage.skippedPreviousSources, []);
});

test("rendered search views distinguish skipped sources from absent metadata and attribute changes accurately", () => {
  const { baseline, blackout, restored, previousSelection } = createScenario();

  const blackoutSearch = searchView(blackout);
  const blackoutText = textOf(blackoutSearch.body);
  assert.match(blackoutText, /Partial results/);
  assert.match(blackoutText, /Skipped sources/);
  assert.match(blackoutText, /registry-a: Timed out/);
  assert.match(
    blackoutText,
    /registry-b: Rate limit reached \(retry at 2027-01-01T14:30:00\.000Z\)/,
  );
  assert.match(
    blackoutText,
    /1 selected item could not be checked because these sources were skipped: registry-a, registry-b\./,
  );

  // Namesake row has absent metadata, distinct from skipped-source messaging.
  const namesakeRow = findElements(
    blackoutSearch.body,
    (node) => node.tag === "li" && node.attrs.id === "result-2",
  )[0];
  assert.ok(namesakeRow);
  const namesakeText = textOf([namesakeRow]);
  assert.match(namesakeText, /Provider not known/);
  assert.match(namesakeText, /SourcesNone/);
  assert.doesNotMatch(namesakeText, /Timed out|Rate limit reached/);

  // Selected summary contains only returned selected IDs, never the namesake or off-page item.
  const selectedList = findElements(
    blackoutSearch.body,
    (node) => node.tag === "ul" && node.attrs.id === "selected-results-list",
  )[0];
  assert.ok(selectedList);
  const selectedIdsInDom = selectedList.children.map(
    (node) => node.attrs["data-selected-id"],
  );
  assert.deepEqual(selectedIdsInDom, ["skill-alpha", "skill-beta"]);
  const selectedSummaryText = textOf([selectedList]);
  assert.match(selectedSummaryText, /NewOrg/);
  assert.match(selectedSummaryText, /Beta Helper \(skill, OriginalOrg\)/);
  assert.doesNotMatch(selectedSummaryText, /Provider not known/);

  const handoffView = pickerSelectionProviderHandoffView({
    previous: baseline,
    current: blackout,
  });
  const coverageView = pickerSelectionSourceCoverageView({
    previousText: baseline.text,
    previousSelection,
    currentState: blackout,
  });
  const reconciledView = pickerSelectionProviderSourceReconciliationView({
    previous: baseline,
    current: blackout,
  });

  const handoffText = textOf(handoffView.view.body);
  assert.match(
    handoffText,
    /id: skill-alpha.*Previous provider: OriginalOrg; current provider: NewOrg/s,
  );
  assert.match(handoffText, /id: skill-beta.*Provider unchanged: OriginalOrg/s);
  assert.match(
    handoffText,
    /id: skill-offpage.*source was skipped: registry-a \(timeout\)/s,
  );
  assert.doesNotMatch(handoffText, /skill-alpha-namesake/);

  const coverageText = textOf([coverageView.section]);
  assert.match(coverageText, /Still found elsewhere/);
  assert.match(
    coverageText,
    /Availability unresolved \(earlier source skipped\)/,
  );
  assert.doesNotMatch(coverageText, /skill-alpha-namesake/);

  assert.match(
    reconciledView.announcement ?? "",
    /1 changed provider and sites, 1 changed sites, 1 from skipped sources\./,
  );
  const reconciledText = textOf([reconciledView.section]);
  assert.match(
    reconciledText,
    /skill-alpha.*still returned by another responding site/s,
  );
  assert.match(
    reconciledText,
    /skill-beta.*Provider unchanged \(OriginalOrg\).*registry-c, registry-a, registry-b/s,
  );
  assert.doesNotMatch(reconciledText, /skill-alpha-namesake/);

  // After restore, skipped-source notices disappear while absent metadata remains explicit.
  const restoredSearch = searchView(restored);
  const restoredText = textOf(restoredSearch.body);
  assert.doesNotMatch(restoredText, /Partial results|Skipped sources/);
  assert.doesNotMatch(
    restoredText,
    /could not be checked because these sources were skipped/,
  );
  assert.match(restoredText, /Provider not known/);
  assert.match(restoredText, /SourcesNone/);
  assert.match(restoredSearch.announcement ?? "", /0 skipped sources\./);

  const restoredReconciled = pickerSelectionProviderSourceReconciliationView({
    previous: baseline,
    current: restored,
  });
  assert.match(
    restoredReconciled.announcement ?? "",
    /1 changed provider and sites, 1 changed sites, 1 not returned\./,
  );
});

test("names, descriptions, and providers stay escaped plain text across rendered views", () => {
  const { baseline, blackout, restored, previousSelection } = createScenario();

  const views = [
    pickerSelectionProviderHandoffView({
      previous: baseline,
      current: blackout,
    }).view,
    pickerSelectionProviderSourceReconciliationView({
      previous: baseline,
      current: blackout,
    }).view,
    pickerSelectionProviderSourceReconciliationView({
      previous: baseline,
      current: restored,
    }).view,
    {
      title: "Coverage",
      body: [
        pickerSelectionSourceCoverageView({
          previousText: baseline.text,
          previousSelection,
          currentState: blackout,
        }).section,
      ],
      announcement: null,
    },
  ];

  for (const view of views) {
    const html = renderPage(view);
    const main = renderNodes(view.body);
    assert.doesNotMatch(main, /<script>alert/i);
    assert.doesNotMatch(main, /<img src=x/i);
    assert.doesNotMatch(main, /<svg onload=/i);
    assert.doesNotMatch(main, /<b>Tool<\/b>/i);
    assert.match(main, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
    assert.match(main, /&amp; &lt;b&gt;Tool&lt;\/b&gt;/);
    assert.match(html, /&lt;script&gt;/);
  }
});

test("offline blackout snapshot reports unresolved off-page coverage without claiming deletion or mutating picks", () => {
  const { baseline, blackout } = createScenario();
  const offlineBlackout = {
    state: "offline",
    text: blackout.text,
    rows: blackout.rows,
    skipped: blackout.skipped,
    selectedIds: blackout.selectedIds,
  };

  const view = pickerSelectionProviderSourceReconciliationView({
    previous: baseline,
    current: offlineBlackout,
  });

  assert.equal(view.summary.isOffline, true);
  assert.equal(view.summary.selectionChanged, false);
  assert.equal(view.summary.loadInvoked, false);
  assert.match(
    view.announcement ?? "",
    /Compared against saved offline results\./,
  );
  const offpage = view.summary.items.find(
    (item) => item.id === "skill-offpage",
  );
  assert.equal(offpage.status, "missing-source-skipped");
  assert.equal(offpage.availability, "unresolved");
  assert.equal(offpage.selectedForLoading, false);
  assert.equal(offpage.deletionConfirmed, false);
  assert.doesNotMatch(textOf([view.section]), /skill-alpha-namesake/);
});

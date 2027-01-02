import assert from "node:assert/strict";
import test from "node:test";
import { applySourceUpdate } from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSourceFallbackOriginReport,
  sourceReviewFallbackOriginView,
} from "../packages/picker/src/source-review-fallback-origin.ts";

const SHARED_LABEL = "Community Catalog";

const makeEntry = (overrides = {}) => ({
  id: "catalog-a",
  name: SHARED_LABEL,
  connector: "skillsmp",
  baseUrl: "https://builtin-catalog.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 50,
  ...overrides,
});

const builtInCatalog = makeEntry({
  id: "catalog-a",
  name: SHARED_LABEL,
  baseUrl: "https://builtin-catalog.example",
});

const helperSource = makeEntry({
  id: "helper-source",
  name: "Helper Source",
  connector: "skills.sh",
  baseUrl: "https://helper.example",
  enabled: true,
  saveResults: true,
  dailyLimit: undefined,
});

const builtInList = {
  format: 1,
  revision: 1,
  sources: [builtInCatalog, helperSource],
};

function findSectionByLabel(view, label) {
  return view.body.find(
    (node) =>
      node &&
      typeof node === "object" &&
      node.tag === "section" &&
      node.attrs?.["aria-label"] === label,
  );
}

test("cold start distinguishes absent saved copy from a rejected update", () => {
  const coldState = {
    list: structuredClone(builtInList),
    waiting: [],
  };
  const coldInput = {
    builtIn: builtInList,
    saved: null,
    current: {
      state: coldState,
      notices: [],
    },
    refreshAttempted: false,
  };
  const coldOriginal = structuredClone(coldInput);

  const coldReport = buildSourceFallbackOriginReport(coldInput);
  assert.equal(coldReport.activeCopy, "built-in");
  assert.equal(coldReport.savedCopyState, "absent");
  assert.equal(coldReport.updateStatus, "none");
  assert.equal(coldReport.activeRevision, 1);
  assert.equal(coldReport.fallback.refreshTransition.kind, "initial");
  assert.deepEqual(coldInput, coldOriginal);

  const coldView = sourceReviewFallbackOriginView(coldInput);
  const coldHtml = renderNodes(coldView.body);
  assert.match(coldHtml, /Built-in copy/i);
  assert.match(coldHtml, /No saved copy/i);
  assert.doesNotMatch(coldHtml, /Update rejected/i);
  assert.doesNotMatch(coldHtml, /<form\b/i);

  const rejectedInput = {
    builtIn: builtInList,
    saved: null,
    current: {
      state: structuredClone(coldState),
      notices: [
        {
          kind: "update-failed",
          message:
            "The source update could not be loaded; the last good list is in use.",
        },
      ],
    },
    refreshAttempted: true,
  };
  const rejectedReport = buildSourceFallbackOriginReport(rejectedInput);
  assert.equal(rejectedReport.activeCopy, "built-in");
  assert.equal(rejectedReport.savedCopyState, "absent");
  assert.equal(rejectedReport.updateStatus, "rejected");
  assert.equal(rejectedReport.fallback.updateFailureCount, 1);

  const rejectedView = sourceReviewFallbackOriginView(rejectedInput);
  const rejectedHtml = renderNodes(rejectedView.body);
  assert.match(rejectedHtml, /No saved copy/i);
  assert.match(rejectedHtml, /Update rejected/i);
  assert.match(rejectedView.announcement ?? "", /rejected/i);
  assert.doesNotMatch(rejectedHtml, /<form\b/i);
});

test("restart with saved data activates last good saved copy and handles unreadable saved copy", () => {
  const savedCatalog = makeEntry({
    id: "catalog-a",
    name: SHARED_LABEL,
    baseUrl: "https://saved-catalog.example",
  });
  const savedState = {
    list: {
      format: 1,
      revision: 4,
      sources: [savedCatalog, helperSource],
    },
    waiting: [],
  };
  const input = {
    builtIn: builtInList,
    saved: savedState,
    current: {
      state: structuredClone(savedState),
      notices: [],
    },
    refreshAttempted: false,
  };

  const report = buildSourceFallbackOriginReport(input);
  assert.equal(report.activeCopy, "saved");
  assert.equal(report.savedCopyState, "present");
  assert.equal(report.updateStatus, "none");
  assert.equal(report.activeRevision, 4);

  const view = sourceReviewFallbackOriginView(input);
  const activeSection = findSectionByLabel(view, "Active effective addresses");
  assert.ok(activeSection);
  const activeHtml = renderNodes([activeSection]);
  assert.match(activeHtml, /https:\/\/saved-catalog\.example/);
  assert.doesNotMatch(activeHtml, /https:\/\/builtin-catalog\.example/);

  const unreadableReport = buildSourceFallbackOriginReport({
    builtIn: builtInList,
    saved: null,
    current: {
      state: { list: structuredClone(builtInList), waiting: [] },
      notices: [
        {
          kind: "update-failed",
          message:
            "Saved sources could not be read; the built-in list is in use for this session.",
        },
      ],
    },
    refreshAttempted: false,
  });
  assert.equal(unreadableReport.activeCopy, "built-in");
  assert.equal(unreadableReport.savedCopyState, "unreadable");
  assert.equal(unreadableReport.updateStatus, "none");
});

test("damaged proposal keeps saved revision active and recovery to unchanged valid revision is clear", () => {
  const savedCatalog = makeEntry({
    id: "catalog-a",
    name: SHARED_LABEL,
    baseUrl: "https://saved-catalog.example",
  });
  const savedState = {
    list: {
      format: 1,
      revision: 5,
      sources: [savedCatalog, helperSource],
    },
    waiting: [],
  };

  const damagedInput = {
    builtIn: builtInList,
    saved: savedState,
    current: {
      state: structuredClone(savedState),
      notices: [
        {
          kind: "update-failed",
          message:
            "The source update could not be loaded; the last good list is in use.",
        },
      ],
    },
    proposalStatus: "damaged",
    proposalNote: "Proposal JSON was truncated at revision 6.",
    refreshAttempted: true,
  };

  const damagedReport = buildSourceFallbackOriginReport(damagedInput);
  assert.equal(damagedReport.activeCopy, "saved");
  assert.equal(damagedReport.savedCopyState, "present");
  assert.equal(damagedReport.updateStatus, "damaged");
  assert.equal(damagedReport.activeRevision, 5);
  assert.equal(damagedReport.fallback.origin, "retained-last-good");

  const damagedView = sourceReviewFallbackOriginView(damagedInput);
  const damagedHtml = renderNodes(damagedView.body);
  assert.match(damagedHtml, /Damaged proposal/i);
  assert.match(damagedHtml, /truncated at revision 6/i);
  assert.match(damagedHtml, /https:\/\/saved-catalog\.example/);
  assert.doesNotMatch(damagedHtml, /<form\b/i);

  const recoveredInput = {
    builtIn: builtInList,
    saved: savedState,
    previous: {
      state: structuredClone(savedState),
      notices: damagedInput.current.notices,
    },
    current: {
      state: structuredClone(savedState),
      notices: [],
    },
    refreshAttempted: true,
  };

  const recoveredReport = buildSourceFallbackOriginReport(recoveredInput);
  assert.equal(recoveredReport.activeCopy, "saved");
  assert.equal(recoveredReport.savedCopyState, "present");
  assert.equal(recoveredReport.updateStatus, "unchanged");
  assert.equal(
    recoveredReport.fallback.refreshTransition.kind,
    "refreshed-unchanged",
  );
  assert.equal(
    recoveredReport.fallback.refreshTransition.revisionChanged,
    false,
  );

  const recoveredView = sourceReviewFallbackOriginView(recoveredInput);
  const recoveredHtml = renderNodes(recoveredView.body);
  assert.match(recoveredHtml, /unchanged valid revision/i);
  assert.match(recoveredHtml, /revision 5/i);
});

test("compares built-in, saved, and pending proposal when one display name maps to three different destinations", () => {
  const savedCatalog = makeEntry({
    id: "catalog-a",
    name: SHARED_LABEL,
    baseUrl: "https://saved-catalog.example",
  });
  const proposedCatalog = makeEntry({
    id: "catalog-a",
    name: SHARED_LABEL,
    baseUrl: "https://proposed-catalog.example",
  });
  const savedState = {
    list: {
      format: 1,
      revision: 3,
      sources: [savedCatalog, helperSource],
    },
    waiting: [],
  };
  const updated = applySourceUpdate(savedState, {
    format: 1,
    revision: 4,
    sources: [proposedCatalog, helperSource],
  });

  const input = {
    builtIn: builtInList,
    saved: savedState,
    current: {
      state: updated.state,
      notices: updated.notices,
    },
    refreshAttempted: true,
  };
  const original = structuredClone(input);

  const report = buildSourceFallbackOriginReport(input);
  assert.equal(report.activeCopy, "updated");
  assert.equal(report.savedCopyState, "present");
  assert.equal(report.updateStatus, "pending");
  assert.equal(report.nameDivergences.length, 1);

  const divergence = report.nameDivergences[0];
  assert.equal(divergence.name, SHARED_LABEL);
  assert.equal(divergence.hasMultipleDestinations, true);
  assert.deepEqual(divergence.effectiveAddresses, [
    "https://saved-catalog.example",
  ]);
  assert.deepEqual(divergence.proposedAddresses, [
    "https://proposed-catalog.example",
  ]);
  assert.deepEqual(
    divergence.appearances.map((item) => [item.copy, item.baseUrl]),
    [
      ["built-in", "https://builtin-catalog.example"],
      ["saved", "https://saved-catalog.example"],
      ["proposal", "https://proposed-catalog.example"],
    ],
  );

  const view = sourceReviewFallbackOriginView(input);
  const activeSection = findSectionByLabel(view, "Active effective addresses");
  const proposedSection = findSectionByLabel(view, "Proposed addresses");
  const divergenceSection = findSectionByLabel(
    view,
    "Display name divergences",
  );
  assert.ok(activeSection);
  assert.ok(proposedSection);
  assert.ok(divergenceSection);

  const activeHtml = renderNodes([activeSection]);
  const proposedHtml = renderNodes([proposedSection]);
  const divergenceHtml = renderNodes([divergenceSection]);

  assert.match(activeHtml, /https:\/\/saved-catalog\.example/);
  assert.doesNotMatch(activeHtml, /https:\/\/proposed-catalog\.example/);
  assert.match(proposedHtml, /https:\/\/proposed-catalog\.example/);
  assert.doesNotMatch(proposedHtml, /https:\/\/saved-catalog\.example/);

  assert.match(divergenceHtml, /https:\/\/builtin-catalog\.example/);
  assert.match(divergenceHtml, /https:\/\/saved-catalog\.example/);
  assert.match(divergenceHtml, /https:\/\/proposed-catalog\.example/);
  assert.deepEqual(input, original);
});

test("tracks destination moves between source IDs with identical labels and distinguishes pending from reverted moves", () => {
  const sharedDestination = "https://shared-dest.example";
  const builtInWithShared = {
    format: 1,
    revision: 1,
    sources: [
      makeEntry({
        id: "source-one",
        name: SHARED_LABEL,
        baseUrl: sharedDestination,
      }),
      helperSource,
    ],
  };

  // Pending move: built-in (source-one) -> saved (source-one) -> proposal (source-two)
  const savedUnmoved = {
    list: {
      format: 1,
      revision: 2,
      sources: [
        makeEntry({
          id: "source-one",
          name: SHARED_LABEL,
          baseUrl: sharedDestination,
        }),
        helperSource,
      ],
    },
    waiting: [],
  };
  const pendingProposalList = {
    format: 1,
    revision: 3,
    sources: [
      makeEntry({
        id: "source-two",
        name: SHARED_LABEL,
        baseUrl: sharedDestination,
      }),
      helperSource,
    ],
  };
  const pendingApplied = applySourceUpdate(savedUnmoved, pendingProposalList);
  const pendingReport = buildSourceFallbackOriginReport({
    builtIn: builtInWithShared,
    saved: savedUnmoved,
    current: {
      state: pendingApplied.state,
      notices: pendingApplied.notices,
    },
    proposedList: pendingProposalList,
    refreshAttempted: true,
  });

  const pendingDest = pendingReport.destinationHistory.find(
    (entry) => entry.baseUrl === sharedDestination,
  );
  assert.ok(pendingDest);
  assert.equal(pendingDest.moveStatus, "pending-move");
  assert.equal(pendingDest.moves.length, 1);
  assert.equal(pendingDest.moves[0].fromSourceId, "source-one");
  assert.equal(pendingDest.moves[0].toSourceId, "source-two");
  assert.equal(pendingDest.moves[0].sameDisplayName, true);
  assert.equal(pendingDest.moves[0].status, "pending");

  const pendingView = sourceReviewFallbackOriginView({
    builtIn: builtInWithShared,
    saved: savedUnmoved,
    current: {
      state: pendingApplied.state,
      notices: pendingApplied.notices,
    },
    proposedList: pendingProposalList,
    refreshAttempted: true,
  });
  const pendingHistorySection = findSectionByLabel(
    pendingView,
    "Destination history",
  );
  assert.ok(pendingHistorySection);
  const pendingHistoryHtml = renderNodes([pendingHistorySection]);
  assert.match(pendingHistoryHtml, /Pending move/i);
  assert.match(pendingHistoryHtml, /source-one/);
  assert.match(pendingHistoryHtml, /source-two/);
  assert.match(pendingHistoryHtml, /identical/i);

  // Reverted move: built-in (source-one) -> saved (source-two) -> proposal (source-one)
  const savedMoved = {
    list: {
      format: 1,
      revision: 2,
      sources: [
        makeEntry({
          id: "source-two",
          name: SHARED_LABEL,
          baseUrl: sharedDestination,
        }),
        helperSource,
      ],
    },
    waiting: [],
  };
  const revertedProposalList = {
    format: 1,
    revision: 3,
    sources: [
      makeEntry({
        id: "source-one",
        name: SHARED_LABEL,
        baseUrl: sharedDestination,
      }),
      helperSource,
    ],
  };
  const revertedApplied = applySourceUpdate(savedMoved, revertedProposalList);
  const revertedReport = buildSourceFallbackOriginReport({
    builtIn: builtInWithShared,
    saved: savedMoved,
    current: {
      state: revertedApplied.state,
      notices: revertedApplied.notices,
    },
    proposedList: revertedProposalList,
    refreshAttempted: true,
  });

  const revertedDest = revertedReport.destinationHistory.find(
    (entry) => entry.baseUrl === sharedDestination,
  );
  assert.ok(revertedDest);
  assert.equal(revertedDest.moveStatus, "reverted-move");
  assert.equal(revertedDest.moves.length, 2);
  assert.deepEqual(
    revertedDest.moves.map((move) => [
      move.fromSourceId,
      move.toSourceId,
      move.sameDisplayName,
      move.status,
    ]),
    [
      ["source-one", "source-two", true, "applied"],
      ["source-two", "source-one", true, "reverted"],
    ],
  );

  const revertedView = sourceReviewFallbackOriginView({
    builtIn: builtInWithShared,
    saved: savedMoved,
    current: {
      state: revertedApplied.state,
      notices: revertedApplied.notices,
    },
    proposedList: revertedProposalList,
    refreshAttempted: true,
  });
  const revertedHistorySection = findSectionByLabel(
    revertedView,
    "Destination history",
  );
  assert.ok(revertedHistorySection);
  const revertedHistoryHtml = renderNodes([revertedHistorySection]);
  assert.match(revertedHistoryHtml, /Reverted move/i);
  assert.match(revertedHistoryHtml, /source-two/);
  assert.match(revertedHistoryHtml, /source-one/);
});

test("keeps pending lobehub opt-in labeling read-only and emits no mutating controls", () => {
  const lobehubProposal = makeEntry({
    id: "lobe-pending",
    name: "LobeHub Pending",
    connector: "lobehub",
    baseUrl: "https://lobehub-pending.example",
    enabled: true,
    saveResults: false,
    dailyLimit: undefined,
  });
  const currentState = {
    list: structuredClone(builtInList),
    waiting: [lobehubProposal],
  };

  const view = sourceReviewFallbackOriginView({
    builtIn: builtInList,
    saved: null,
    current: { state: currentState, notices: [] },
    optIns: new Set(),
  });
  const proposedSection = findSectionByLabel(view, "Proposed addresses");
  assert.ok(proposedSection);
  const proposedHtml = renderNodes([proposedSection]);
  assert.match(proposedHtml, /separate opt-in required/i);
  assert.doesNotMatch(renderNodes(view.body), /<form\b/i);
  assert.equal(
    currentState.list.sources.some((entry) => entry.id === "lobe-pending"),
    false,
  );
});

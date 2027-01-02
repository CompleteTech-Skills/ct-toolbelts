import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  sourceChangeView,
  summarizeSourceChanges,
} from "../packages/picker/src/source-change-view.ts";
import {
  activeEnabledLabel,
  enabledLabel,
} from "../packages/picker/src/source-entry-labels.ts";
import {
  sourceFallbackReviewView,
  summarizeSourceFallback,
} from "../packages/picker/src/source-fallback-review.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  resolveSourceReviewAction,
  sourceEntryDigest,
  sourceReviewView,
} from "../packages/picker/src/source-review-actions.ts";
import { sourceReviewEnabledChangesView } from "../packages/picker/src/source-review-enabled-changes.ts";
import {
  buildSharedDestinationReport,
  sourceReviewSharedDestinationView,
} from "../packages/picker/src/source-review-shared-destination.ts";

const SHARED_URL = "https://shared.example";
const AWAY_URL = "https://away.example";

function makeBaselineEntries() {
  return [
    {
      id: "alpha",
      name: "Alpha Directory",
      connector: "skills-directory",
      baseUrl: SHARED_URL,
      enabled: true,
      saveResults: false,
      dailyLimit: 40,
    },
    {
      id: "beta",
      name: "Beta Catalog",
      connector: "skillsmp",
      baseUrl: SHARED_URL,
      enabled: false,
      saveResults: true,
      dailyLimit: 20,
    },
    {
      id: "gamma",
      name: "Gamma Hub",
      connector: "lobehub",
      baseUrl: SHARED_URL,
      enabled: true,
      saveResults: false,
    },
  ];
}

function makeInitialState(revision = 1) {
  return {
    list: {
      format: 1,
      revision,
      sources: makeBaselineEntries(),
    },
    waiting: [],
    lobehubAvailability: { gamma: true },
  };
}

function makeMoveAwayUpdate(revision = 2) {
  return {
    format: 1,
    revision,
    sources: [
      {
        id: "alpha",
        name: "Alpha Directory",
        connector: "skills-directory",
        baseUrl: AWAY_URL,
        enabled: false,
        saveResults: true,
        dailyLimit: 60,
      },
      {
        id: "beta",
        name: "Beta Catalog",
        connector: "skillsmp",
        baseUrl: SHARED_URL,
        enabled: false,
        saveResults: true,
        dailyLimit: 20,
      },
      {
        id: "gamma",
        name: "Gamma Hub",
        connector: "lobehub",
        baseUrl: SHARED_URL,
        enabled: true,
        saveResults: false,
      },
    ],
  };
}

function makeNewJoinerUpdate(revision = 3, alphaUrl = AWAY_URL) {
  return {
    format: 1,
    revision,
    sources: [
      {
        id: "alpha",
        name: "Alpha Directory",
        connector: "skills-directory",
        baseUrl: alphaUrl,
        enabled: false,
        saveResults: true,
        dailyLimit: 60,
      },
      {
        id: "beta",
        name: "Beta Catalog",
        connector: "skillsmp",
        baseUrl: SHARED_URL,
        enabled: false,
        saveResults: true,
        dailyLimit: 20,
      },
      {
        id: "gamma",
        name: "Gamma Hub",
        connector: "lobehub",
        baseUrl: SHARED_URL,
        enabled: true,
        saveResults: false,
      },
      {
        id: "delta",
        name: "Delta Index",
        connector: "agentskill.sh",
        baseUrl: SHARED_URL,
        enabled: true,
        saveResults: true,
        dailyLimit: 10,
      },
    ],
  };
}

function createMemoryStore(initialText) {
  let saved = initialText;
  let saveCount = 0;
  return {
    get text() {
      return saved;
    },
    get saveCount() {
      return saveCount;
    },
    async readSaved() {
      return saved;
    },
    async save(text) {
      saved = text;
      saveCount += 1;
    },
  };
}

function collectElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    collectElements(node.children, predicate, found);
  }
  return found;
}

function formValues(form) {
  const values = {};
  const inputs = collectElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  );
  for (const input of inputs) {
    const name = String(input.attrs.name);
    const value = String(input.attrs.value);
    values[name] = [value];
  }
  return values;
}

function formsBySourceAndAction(view) {
  const result = new Map();
  const forms = collectElements(view.body, (node) => node.tag === "form");
  for (const form of forms) {
    const values = formValues(form);
    const action = values.action?.[0];
    const sourceId = values.sourceId?.[0];
    if (action && sourceId) {
      result.set(`${sourceId}:${action}`, values);
    }
  }
  return result;
}

function byId(entries) {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

test("split destination followed by failed update, reopen, and a newly introduced identity at the familiar shared address", async () => {
  const store = createMemoryStore(JSON.stringify(makeInitialState(1)));
  const requestedUrls = [];

  // Baseline load (offline, no opt-in for lobehub gamma).
  const rev1Load = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
  });
  assert.deepEqual(rev1Load.notices, []);
  const rev1Active = byId(rev1Load.state.list.sources);
  assert.equal(rev1Active.get("alpha").baseUrl, SHARED_URL);
  assert.equal(rev1Active.get("beta").baseUrl, SHARED_URL);
  assert.equal(rev1Active.get("gamma").baseUrl, SHARED_URL);
  assert.equal(activeEnabledLabel(rev1Active.get("alpha")), "Enabled");
  assert.equal(activeEnabledLabel(rev1Active.get("beta")), "Disabled");
  assert.equal(activeEnabledLabel(rev1Active.get("gamma")), "Disabled");
  assert.equal(
    enabledLabel({ ...rev1Active.get("gamma"), enabled: true }, new Set()),
    "Disabled by default (separate opt-in required)",
  );

  // Transition 1 (rev 2): alpha moves away to AWAY_URL with changed settings.
  const rev2Load = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async (url) => {
      requestedUrls.push(url);
      return JSON.stringify(makeMoveAwayUpdate(2));
    },
  });
  assert.deepEqual(requestedUrls, [SOURCE_LIST_URL]);
  assert.deepEqual(
    rev2Load.notices.map((notice) => ({ kind: notice.kind, id: notice.id })),
    [{ kind: "address-changed", id: "alpha" }],
  );

  // Active alpha keeps its old address and conservative settings, while remote
  // enabled=false takes effect immediately.
  const rev2Active = byId(rev2Load.state.list.sources);
  assert.equal(rev2Active.get("alpha").baseUrl, SHARED_URL);
  assert.equal(rev2Active.get("alpha").enabled, false);
  assert.equal(rev2Active.get("alpha").saveResults, false);
  assert.equal(rev2Active.get("alpha").dailyLimit, 40);
  assert.equal(rev2Active.get("beta").baseUrl, SHARED_URL);
  assert.equal(rev2Active.get("gamma").baseUrl, SHARED_URL);

  const rev2Summary = summarizeSourceChanges(rev2Load.state);
  assert.equal(rev2Summary.revision, 2);
  assert.deepEqual(rev2Summary.newSources, []);
  assert.deepEqual(
    rev2Summary.unchangedSources.map((entry) => entry.id).sort(),
    ["beta", "gamma"],
  );
  assert.equal(rev2Summary.changedSources.length, 1);
  assert.equal(rev2Summary.changedSources[0].active.id, "alpha");
  assert.equal(rev2Summary.changedSources[0].addressChanged, true);
  assert.equal(rev2Summary.changedSources[0].connectorChanged, false);
  assert.equal(rev2Summary.changedSources[0].enabledChanged, false);
  assert.equal(rev2Summary.changedSources[0].saveResultsChanged, true);
  assert.equal(rev2Summary.changedSources[0].dailyLimitChanged, true);

  // Alpha's proposed destination (AWAY_URL) is not shared with beta or gamma.
  const rev2Shared = buildSharedDestinationReport(rev2Load.state);
  assert.equal(rev2Shared.revision, 2);
  assert.equal(rev2Shared.sharedGroups.length, 0);
  assert.equal(rev2Shared.proposals.length, 1);
  assert.equal(rev2Shared.proposals[0].proposal.id, "alpha");
  assert.equal(rev2Shared.proposals[0].changeKind, "address-changed");
  assert.equal(rev2Shared.proposals[0].ownPreviousEntry.baseUrl, SHARED_URL);
  assert.equal(rev2Shared.proposals[0].ownPreviousEntry.sharesBaseUrl, false);
  assert.equal(rev2Shared.proposals[0].hasSharedDestination, false);
  assert.deepEqual(rev2Shared.proposals[0].sharedActiveIds, []);
  assert.deepEqual(rev2Shared.proposals[0].sharedWaitingIds, []);

  // Enabled-changes view records alpha becoming disabled while leaving beta/gamma alone.
  const rev2EnabledHtml = renderNodes(
    sourceReviewEnabledChangesView({
      before: rev1Load.state,
      after: rev2Load.state,
      notices: rev2Load.notices,
    }).body,
  );
  assert.match(rev2EnabledHtml, /Alpha Directory/);
  assert.match(rev2EnabledHtml, /became disabled/i);
  assert.match(rev2EnabledHtml, /Previously: enabled; now: disabled/);
  assert.doesNotMatch(rev2EnabledHtml, /Beta Catalog[\s\S]*?became/i);

  // Leaving alpha pending is a non-mutating refusal.
  const rev2Review = sourceReviewView(rev2Load);
  const rev2Forms = formsBySourceAndAction(rev2Review);
  assert.deepEqual([...rev2Forms.keys()].sort(), [
    `alpha:${ACCEPT_SOURCE_ACTION}`,
    `alpha:${LEAVE_SOURCE_PENDING_ACTION}`,
  ]);
  const beforeRefusal = structuredClone(rev2Load.state);
  const leftPending = resolveSourceReviewAction(
    rev2Forms.get(`alpha:${LEAVE_SOURCE_PENDING_ACTION}`),
    rev2Load.state,
  );
  assert.equal(leftPending.status, "left-pending");
  assert.equal(leftPending.nextState, null);
  assert.deepEqual(rev2Load.state, beforeRefusal);

  // Failed update between transitions must not advance or overwrite saved rev 2.
  const savesAfterRev2 = store.saveCount;
  const failedBetween = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () => "{corrupted update",
  });
  assert.equal(store.saveCount, savesAfterRev2);
  assert.equal(failedBetween.notices.length, 1);
  assert.equal(failedBetween.notices[0].kind, "update-failed");
  assert.deepEqual(failedBetween.state, rev2Load.state);

  const fallbackSummary = summarizeSourceFallback({
    current: failedBetween,
    previous: rev2Load,
    refreshAttempted: true,
  });
  assert.equal(fallbackSummary.origin, "retained-last-good");
  assert.equal(fallbackSummary.revision, 2);
  assert.equal(fallbackSummary.refreshTransition.kind, "failed-retained");

  const fallbackHtml = renderNodes(
    sourceFallbackReviewView({
      current: failedBetween,
      previous: rev2Load,
      refreshAttempted: true,
    }).body,
  );
  assert.match(
    fallbackHtml,
    /Retained last good list in effect \(revision 2\)/,
  );
  assert.match(fallbackHtml, /https:\/\/away\.example/);

  // Reopen the saved copy offline and verify it still compares against rev 2.
  const reopenedRev2 = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
  });
  assert.equal(store.saveCount, savesAfterRev2);
  assert.deepEqual(reopenedRev2.notices, []);
  assert.deepEqual(reopenedRev2.state, rev2Load.state);
  const reopenedSummary = summarizeSourceChanges(reopenedRev2.state);
  assert.equal(reopenedSummary.revision, 2);
  assert.equal(reopenedSummary.changedSources[0].active.id, "alpha");
  assert.equal(reopenedSummary.changedSources[0].proposed.baseUrl, AWAY_URL);

  // Accept alpha's move away so alpha leaves SHARED_URL before delta arrives.
  const reopenedForms = formsBySourceAndAction(sourceReviewView(reopenedRev2));
  const acceptedAlpha = resolveSourceReviewAction(
    reopenedForms.get(`alpha:${ACCEPT_SOURCE_ACTION}`),
    reopenedRev2.state,
  );
  assert.equal(acceptedAlpha.status, "accepted");
  assert.equal(acceptedAlpha.sourceId, "alpha");
  assert.equal(acceptedAlpha.changeKind, "address-changed");
  await store.save(JSON.stringify(acceptedAlpha.nextState));

  const postAcceptActive = byId(acceptedAlpha.nextState.list.sources);
  assert.equal(postAcceptActive.get("alpha").baseUrl, AWAY_URL);
  assert.equal(postAcceptActive.get("alpha").saveResults, true);
  assert.equal(postAcceptActive.get("alpha").dailyLimit, 60);
  assert.deepEqual(acceptedAlpha.nextState.waiting, []);

  // Transition 2 (rev 3): delta joins the familiar SHARED_URL.
  const rev3Load = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () => JSON.stringify(makeNewJoinerUpdate(3, AWAY_URL)),
  });
  assert.deepEqual(
    rev3Load.notices.map((notice) => ({ kind: notice.kind, id: notice.id })),
    [{ kind: "new-source", id: "delta" }],
  );

  const rev3Summary = summarizeSourceChanges(rev3Load.state);
  assert.equal(rev3Summary.revision, 3);
  assert.deepEqual(
    rev3Summary.newSources.map((entry) => entry.id),
    ["delta"],
  );
  assert.deepEqual(rev3Summary.changedSources, []);
  assert.deepEqual(
    rev3Summary.unchangedSources.map((entry) => entry.id).sort(),
    ["alpha", "beta", "gamma"],
  );

  // Shared-destination review recognizes delta as a new identity at SHARED_URL
  // and associates it only with beta and gamma (not alpha, which moved away).
  const rev3Shared = buildSharedDestinationReport(rev3Load.state);
  assert.equal(rev3Shared.revision, 3);
  assert.equal(rev3Shared.proposals.length, 1);
  const deltaProposal = rev3Shared.proposals[0];
  assert.equal(deltaProposal.proposal.id, "delta");
  assert.equal(deltaProposal.changeKind, "new-source");
  assert.equal(deltaProposal.ownPreviousEntry, null);
  assert.equal(deltaProposal.hasSharedDestination, true);
  assert.deepEqual([...deltaProposal.sharedActiveIds].sort(), [
    "beta",
    "gamma",
  ]);
  assert.deepEqual(deltaProposal.sharedWaitingIds, []);
  assert.equal(deltaProposal.proposal.enabledLabel, "Enabled");
  assert.deepEqual(
    deltaProposal.otherListings
      .map((entry) => ({
        id: entry.id,
        connector: entry.connector,
        enabledLabel: entry.enabledLabel,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "beta", connector: "skillsmp", enabledLabel: "Disabled" },
      { id: "gamma", connector: "lobehub", enabledLabel: "Disabled" },
    ],
  );
  assert.equal(rev3Shared.sharedGroups.length, 1);
  assert.equal(rev3Shared.sharedGroups[0].baseUrl, SHARED_URL);
  assert.deepEqual([...rev3Shared.sharedGroups[0].activeIds].sort(), [
    "beta",
    "gamma",
  ]);
  assert.deepEqual(rev3Shared.sharedGroups[0].waitingIds, ["delta"]);

  const rev3SharedHtml = renderNodes(
    sourceReviewSharedDestinationView(rev3Load.state).body,
  );
  assert.match(rev3SharedHtml, /New source proposal/i);
  assert.match(rev3SharedHtml, /Delta Index/);
  assert.match(rev3SharedHtml, /Beta Catalog/);
  assert.match(rev3SharedHtml, /Gamma Hub/);
  assert.match(rev3SharedHtml, /does not cover/i);
  assert.doesNotMatch(rev3SharedHtml, /Alpha Directory/);

  // Tampered digest for delta is refused without mutating state.
  const rev3Forms = formsBySourceAndAction(sourceReviewView(rev3Load));
  assert.deepEqual([...rev3Forms.keys()].sort(), [
    `delta:${ACCEPT_SOURCE_ACTION}`,
    `delta:${LEAVE_SOURCE_PENDING_ACTION}`,
  ]);
  const deltaEntry = rev3Load.state.waiting[0];
  assert.equal(
    rev3Forms.get(`delta:${ACCEPT_SOURCE_ACTION}`).entryDigest[0],
    sourceEntryDigest(deltaEntry),
  );
  const beforeTamper = structuredClone(rev3Load.state);
  const tampered = resolveSourceReviewAction(
    {
      ...rev3Forms.get(`delta:${ACCEPT_SOURCE_ACTION}`),
      entryDigest: ["0".repeat(64)],
    },
    rev3Load.state,
  );
  assert.equal(tampered.status, "rejected");
  assert.equal(tampered.reason, "entry-changed");
  assert.equal(tampered.nextState, null);
  assert.deepEqual(rev3Load.state, beforeTamper);

  // Another failed update (duplicate IDs at rev 4) and reopen keeps rev 3 intact.
  const savesAfterRev3 = store.saveCount;
  const failedAfterRev3 = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () =>
      JSON.stringify({
        format: 1,
        revision: 4,
        sources: [
          makeNewJoinerUpdate(4, AWAY_URL).sources[0],
          makeNewJoinerUpdate(4, AWAY_URL).sources[0],
        ],
      }),
  });
  assert.equal(store.saveCount, savesAfterRev3);
  assert.equal(failedAfterRev3.notices.length, 1);
  assert.equal(failedAfterRev3.notices[0].kind, "update-failed");
  assert.deepEqual(failedAfterRev3.state, rev3Load.state);

  const reopenedRev3 = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
  });
  assert.equal(store.saveCount, savesAfterRev3);
  assert.deepEqual(reopenedRev3.notices, []);
  const reopenedRev3Shared = buildSharedDestinationReport(reopenedRev3.state);
  assert.equal(reopenedRev3Shared.revision, 3);
  assert.equal(reopenedRev3Shared.proposals[0].changeKind, "new-source");
  assert.deepEqual(
    [...reopenedRev3Shared.proposals[0].sharedActiveIds].sort(),
    ["beta", "gamma"],
  );
});

test("when the moving identity stays pending, a new joiner at the shared destination still sees all three active identities", () => {
  const rev1 = deepFreeze(makeInitialState(1));
  const rev2 = applySourceUpdate(rev1, deepFreeze(makeMoveAwayUpdate(2)));
  assert.deepEqual(
    rev2.notices.map((notice) => ({ kind: notice.kind, id: notice.id })),
    [{ kind: "address-changed", id: "alpha" }],
  );

  // Alpha was never accepted, so rev 3 keeps alpha active at SHARED_URL while
  // delta joins SHARED_URL as a new source.
  const rev3 = applySourceUpdate(
    rev2.state,
    deepFreeze(makeNewJoinerUpdate(3, AWAY_URL)),
  );
  assert.deepEqual(
    rev3.notices.map((notice) => ({ kind: notice.kind, id: notice.id })),
    [{ kind: "new-source", id: "delta" }],
  );

  const report = buildSharedDestinationReport(rev3.state);
  const proposalsById = new Map(
    report.proposals.map((item) => [item.proposal.id, item]),
  );
  assert.deepEqual([...proposalsById.keys()].sort(), ["alpha", "delta"]);

  const alphaProposal = proposalsById.get("alpha");
  assert.equal(alphaProposal.changeKind, "address-changed");
  assert.equal(alphaProposal.ownPreviousEntry.baseUrl, SHARED_URL);
  assert.equal(alphaProposal.ownPreviousEntry.sharesBaseUrl, false);
  assert.equal(alphaProposal.hasSharedDestination, false);

  const deltaProposal = proposalsById.get("delta");
  assert.equal(deltaProposal.changeKind, "new-source");
  assert.equal(deltaProposal.ownPreviousEntry, null);
  assert.equal(deltaProposal.hasSharedDestination, true);
  assert.deepEqual([...deltaProposal.sharedActiveIds].sort(), [
    "alpha",
    "beta",
    "gamma",
  ]);
  assert.deepEqual(deltaProposal.sharedWaitingIds, []);

  // Source change view keeps alpha's pending move and delta's new addition distinct.
  const changeHtml = renderNodes(sourceChangeView(rev3).body);
  assert.match(changeHtml, /New sources waiting for approval/);
  assert.match(changeHtml, /Address or connector changes waiting for approval/);
  assert.match(changeHtml, /Delta Index/);
  assert.match(changeHtml, /Alpha Directory/);
});

test("lobehub opt-in preserves distinct enabled labels across the split and join review", () => {
  const optIns = new Set(["gamma"]);
  const rev1 = deepFreeze(makeInitialState(1));
  const rev2 = applySourceUpdate(
    rev1,
    deepFreeze(makeMoveAwayUpdate(2)),
    optIns,
  );
  const acceptedAlpha = resolveSourceReviewAction(
    formsBySourceAndAction(sourceReviewView({ ...rev2, optIns })).get(
      `alpha:${ACCEPT_SOURCE_ACTION}`,
    ),
    rev2.state,
    { optIns },
  );
  assert.equal(acceptedAlpha.status, "accepted");

  const rev3 = applySourceUpdate(
    acceptedAlpha.nextState,
    deepFreeze(makeNewJoinerUpdate(3, AWAY_URL)),
    optIns,
  );
  const gammaActive = byId(rev3.state.list.sources).get("gamma");
  assert.equal(gammaActive.enabled, true);
  assert.equal(activeEnabledLabel(gammaActive), "Enabled");
  assert.equal(
    enabledLabel(gammaActive, optIns),
    "Enabled while the opt-in remains on",
  );

  const report = buildSharedDestinationReport(rev3.state, { optIns });
  const deltaProposal = report.proposals[0];
  assert.equal(deltaProposal.changeKind, "new-source");
  assert.deepEqual(
    deltaProposal.otherListings
      .map((entry) => ({ id: entry.id, enabledLabel: entry.enabledLabel }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "beta", enabledLabel: "Disabled" },
      { id: "gamma", enabledLabel: "Enabled" },
    ],
  );
});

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
import {
  buildSharedDestinationReport,
  sourceReviewSharedDestinationView,
} from "../packages/picker/src/source-review-shared-destination.ts";

const ALPHA_URL = "https://alpha.example";
const BETA_URL = "https://beta.example";
const GAMMA_URL = "https://gamma.example";

function makeBaseEntries() {
  return [
    {
      id: "alpha",
      name: "Source Alpha",
      connector: "skillsmp",
      baseUrl: ALPHA_URL,
      enabled: true,
      saveResults: false,
      dailyLimit: 25,
    },
    {
      id: "beta",
      name: "Source Beta",
      connector: "skills.sh",
      baseUrl: BETA_URL,
      enabled: true,
      saveResults: true,
    },
    {
      id: "gamma",
      name: "Source Gamma",
      connector: "skills-directory",
      baseUrl: GAMMA_URL,
      enabled: true,
      saveResults: false,
    },
  ];
}

function makeSwappedEntries(order = ["alpha", "beta", "gamma"]) {
  const baseById = new Map(makeBaseEntries().map((entry) => [entry.id, entry]));
  const proposedUrl = {
    alpha: BETA_URL,
    beta: ALPHA_URL,
    gamma: GAMMA_URL,
  };
  return order.map((id) => ({
    ...baseById.get(id),
    baseUrl: proposedUrl[id],
  }));
}

function makeInitialList(revision = 1, order = ["alpha", "beta", "gamma"]) {
  const baseById = new Map(makeBaseEntries().map((entry) => [entry.id, entry]));
  return {
    format: 1,
    revision,
    sources: order.map((id) => ({ ...baseById.get(id) })),
  };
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

function sortedAddressSet(entries) {
  return [...new Set(entries.map((entry) => entry.baseUrl))].sort();
}

function addressMapById(entries) {
  return Object.fromEntries(
    [...entries]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((entry) => [entry.id, entry.baseUrl]),
  );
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

function fieldsetsBySourceId(view) {
  const result = new Map();
  const fieldsets = collectElements(
    view.body,
    (node) => node.tag === "fieldset",
  );
  for (const fieldset of fieldsets) {
    const firstForm = collectElements(
      fieldset.children,
      (node) => node.tag === "form",
    )[0];
    if (!firstForm) continue;
    const sourceId = formValues(firstForm).sourceId?.[0];
    if (sourceId) result.set(sourceId, fieldset);
  }
  return result;
}

function sectionsByAriaLabel(view) {
  const result = new Map();
  const sections = collectElements(
    view.body,
    (node) =>
      node.tag === "section" && typeof node.attrs["aria-label"] === "string",
  );
  for (const section of sections) {
    result.set(section.attrs["aria-label"], section);
  }
  return result;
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

function normalizeReport(report) {
  const proposals = Object.fromEntries(
    [...report.proposals]
      .sort((left, right) => left.proposal.id.localeCompare(right.proposal.id))
      .map((item) => [
        item.proposal.id,
        {
          changeKind: item.changeKind,
          proposedUrl: item.proposal.baseUrl,
          ownPreviousId: item.ownPreviousEntry?.id ?? null,
          ownPreviousUrl: item.ownPreviousEntry?.baseUrl ?? null,
          sharesOwnUrl: item.ownPreviousEntry?.sharesBaseUrl ?? null,
          sharedActiveIds: [...item.sharedActiveIds].sort(),
          sharedWaitingIds: [...item.sharedWaitingIds].sort(),
        },
      ]),
  );
  const sharedGroups = [...report.sharedGroups]
    .sort((left, right) => left.baseUrl.localeCompare(right.baseUrl))
    .map((group) => ({
      baseUrl: group.baseUrl,
      activeIds: [...group.activeIds].sort(),
      waitingIds: [...group.waitingIds].sort(),
    }));
  return {
    revision: report.revision,
    proposals,
    sharedGroups,
  };
}

async function runSwapLifecycle(order) {
  const store = createMemoryStore(
    JSON.stringify({
      list: makeInitialList(1, order),
      waiting: [],
    }),
  );

  const requestedUrls = [];
  const proposedList = {
    format: 1,
    revision: 2,
    sources: makeSwappedEntries(order),
  };

  const initialLoad = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async (url) => {
      requestedUrls.push(url);
      return JSON.stringify(proposedList);
    },
  });
  assert.deepEqual(requestedUrls, [SOURCE_LIST_URL]);
  assert.equal(store.saveCount, 1);

  const reviewView = sourceReviewView(initialLoad);
  const forms = formsBySourceAndAction(reviewView);
  const alphaLeave = forms.get(`alpha:${LEAVE_SOURCE_PENDING_ACTION}`);
  const alphaAccept = forms.get(`alpha:${ACCEPT_SOURCE_ACTION}`);
  const betaAccept = forms.get(`beta:${ACCEPT_SOURCE_ACTION}`);
  assert.ok(alphaLeave);
  assert.ok(alphaAccept);
  assert.ok(betaAccept);

  // One refusal: leave alpha pending; no state change.
  const beforeRefusal = structuredClone(initialLoad.state);
  const refusal = resolveSourceReviewAction(alphaLeave, initialLoad.state);
  assert.equal(refusal.status, "left-pending");
  assert.equal(refusal.sourceId, "alpha");
  assert.equal(refusal.revision, 2);
  assert.equal(refusal.changeKind, "address-changed");
  assert.equal(refusal.nextState, null);
  assert.deepEqual(initialLoad.state, beforeRefusal);

  // Tampered digest refusal (alpha submitted with beta's digest) must be rejected with no mutation.
  const mismatched = resolveSourceReviewAction(
    {
      ...alphaAccept,
      entryDigest: betaAccept.entryDigest,
    },
    initialLoad.state,
  );
  assert.equal(mismatched.status, "rejected");
  assert.equal(mismatched.reason, "entry-changed");
  assert.equal(mismatched.nextState, null);
  assert.deepEqual(initialLoad.state, beforeRefusal);

  // Beta stays unanswered; reopen without fetching.
  const savesBeforeReopen = store.saveCount;
  const reopened = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
  });
  assert.equal(store.saveCount, savesBeforeReopen);
  assert.deepEqual(reopened.notices, []);
  assert.deepEqual(
    addressMapById(reopened.state.list.sources),
    addressMapById(makeBaseEntries()),
  );
  assert.deepEqual(addressMapById(reopened.state.waiting), {
    alpha: BETA_URL,
    beta: ALPHA_URL,
  });

  // Damaged subsequent update (malformed JSON).
  const damagedJson = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () => "{not valid json",
  });
  assert.equal(store.saveCount, savesBeforeReopen);
  assert.equal(damagedJson.notices.length, 1);
  assert.equal(damagedJson.notices[0].kind, "update-failed");
  assert.deepEqual(damagedJson.state, reopened.state);

  // Damaged subsequent update (valid JSON, duplicate source IDs).
  const damagedSchema = await loadSources({
    readSaved: () => store.readSaved(),
    save: (text) => store.save(text),
    fetchText: async () =>
      JSON.stringify({
        format: 1,
        revision: 3,
        sources: [makeSwappedEntries(order)[0], makeSwappedEntries(order)[0]],
      }),
  });
  assert.equal(store.saveCount, savesBeforeReopen);
  assert.equal(damagedSchema.notices.length, 1);
  assert.equal(damagedSchema.notices[0].kind, "update-failed");
  assert.deepEqual(damagedSchema.state, reopened.state);

  const fallbackInput = {
    current: damagedJson,
    previous: initialLoad,
    refreshAttempted: true,
  };
  const fallbackSummary = summarizeSourceFallback(fallbackInput);
  const fallbackView = sourceFallbackReviewView(fallbackInput);

  return {
    initialLoad,
    reviewView,
    reopened,
    damagedJson,
    damagedSchema,
    fallbackSummary,
    fallbackView,
    sharedReport: buildSharedDestinationReport(reopened.state),
    sharedView: sourceReviewSharedDestinationView(reopened.state),
  };
}

test("simultaneous address swap keeps overall address set unchanged while notices and waiting choices track each source's own old and proposed address", () => {
  const initialState = deepFreeze({
    list: makeInitialList(1),
    waiting: [],
  });
  const proposedUpdate = deepFreeze({
    format: 1,
    revision: 2,
    sources: makeSwappedEntries(),
  });

  // Overall set of addresses is identical before and after the proposed swap.
  assert.deepEqual(
    sortedAddressSet(initialState.list.sources),
    sortedAddressSet(proposedUpdate.sources),
  );
  assert.deepEqual(sortedAddressSet(initialState.list.sources), [
    ALPHA_URL,
    BETA_URL,
    GAMMA_URL,
  ]);

  const { state, notices } = applySourceUpdate(initialState, proposedUpdate);
  assert.equal(state.list.revision, 2);

  // Active copy keeps every source at its own original address.
  assert.deepEqual(addressMapById(state.list.sources), {
    alpha: ALPHA_URL,
    beta: BETA_URL,
    gamma: GAMMA_URL,
  });

  // Pending waiting list has only the two swapped sources with proposed addresses.
  assert.deepEqual(addressMapById(state.waiting), {
    alpha: BETA_URL,
    beta: ALPHA_URL,
  });

  // Notices name only the two swapped sources, never unchanged gamma.
  assert.deepEqual(
    notices.map((notice) => ({ kind: notice.kind, id: notice.id })),
    [
      { kind: "address-changed", id: "alpha" },
      { kind: "address-changed", id: "beta" },
    ],
  );
  assert.match(notices[0].message, /Source Alpha/);
  assert.match(notices[1].message, /Source Beta/);

  // Summary distinguishes changed sources from unchanged gamma.
  const summary = summarizeSourceChanges(state);
  assert.equal(summary.revision, 2);
  assert.deepEqual(summary.newSources, []);
  assert.deepEqual(
    summary.unchangedSources.map((entry) => entry.id),
    ["gamma"],
  );
  assert.deepEqual(
    summary.changedSources.map((item) => ({
      id: item.active.id,
      oldUrl: item.active.baseUrl,
      proposedUrl: item.proposed.baseUrl,
      addressChanged: item.addressChanged,
      connectorChanged: item.connectorChanged,
    })),
    [
      {
        id: "alpha",
        oldUrl: ALPHA_URL,
        proposedUrl: BETA_URL,
        addressChanged: true,
        connectorChanged: false,
      },
      {
        id: "beta",
        oldUrl: BETA_URL,
        proposedUrl: ALPHA_URL,
        addressChanged: true,
        connectorChanged: false,
      },
    ],
  );

  // Change view and review view show each source's own old and proposed address.
  const changeHtml = renderNodes(sourceChangeView({ state, notices }).body);
  assert.match(changeHtml, /Source Alpha/);
  assert.match(changeHtml, /Source Beta/);
  assert.match(
    changeHtml,
    /Waiting for approval\. The current active source remains in use\./,
  );

  const reviewView = sourceReviewView({ state, notices });
  const fieldsets = fieldsetsBySourceId(reviewView);
  assert.deepEqual([...fieldsets.keys()].sort(), ["alpha", "beta"]);

  const alphaHtml = renderNodes([fieldsets.get("alpha")]);
  assert.match(
    alphaHtml,
    /Current active address[\s\S]*?https:\/\/alpha\.example/,
  );
  assert.match(alphaHtml, /Proposed address[\s\S]*?https:\/\/beta\.example/);

  const betaHtml = renderNodes([fieldsets.get("beta")]);
  assert.match(
    betaHtml,
    /Current active address[\s\S]*?https:\/\/beta\.example/,
  );
  assert.match(betaHtml, /Proposed address[\s\S]*?https:\/\/alpha\.example/);

  const forms = formsBySourceAndAction(reviewView);
  const alphaEntry = state.waiting.find((entry) => entry.id === "alpha");
  const betaEntry = state.waiting.find((entry) => entry.id === "beta");
  assert.equal(
    forms.get(`alpha:${ACCEPT_SOURCE_ACTION}`).entryDigest[0],
    sourceEntryDigest(alphaEntry),
  );
  assert.equal(
    forms.get(`beta:${ACCEPT_SOURCE_ACTION}`).entryDigest[0],
    sourceEntryDigest(betaEntry),
  );
  assert.notEqual(
    forms.get(`alpha:${ACCEPT_SOURCE_ACTION}`).entryDigest[0],
    forms.get(`beta:${ACCEPT_SOURCE_ACTION}`).entryDigest[0],
  );
  assert.equal(forms.get(`gamma:${ACCEPT_SOURCE_ACTION}`), undefined);

  // Shared-destination report associates each proposal with the other active source at the target URL.
  const report = buildSharedDestinationReport(state);
  assert.deepEqual(normalizeReport(report), {
    revision: 2,
    proposals: {
      alpha: {
        changeKind: "address-changed",
        proposedUrl: BETA_URL,
        ownPreviousId: "alpha",
        ownPreviousUrl: ALPHA_URL,
        sharesOwnUrl: false,
        sharedActiveIds: ["beta"],
        sharedWaitingIds: [],
      },
      beta: {
        changeKind: "address-changed",
        proposedUrl: ALPHA_URL,
        ownPreviousId: "beta",
        ownPreviousUrl: BETA_URL,
        sharesOwnUrl: false,
        sharedActiveIds: ["alpha"],
        sharedWaitingIds: [],
      },
    },
    sharedGroups: [
      {
        baseUrl: ALPHA_URL,
        activeIds: ["alpha"],
        waitingIds: ["beta"],
      },
      {
        baseUrl: BETA_URL,
        activeIds: ["beta"],
        waitingIds: ["alpha"],
      },
    ],
  });

  const sharedHtml = renderNodes(sourceReviewSharedDestinationView(state).body);
  assert.match(sharedHtml, /does not cover/i);
  assert.match(sharedHtml, /Own previous entry/i);
});

test("one refusal and one unanswered choice survive save, reopen, and damaged updates while last good copy and pending notices stay distinguishable", async () => {
  const result = await runSwapLifecycle(["alpha", "beta", "gamma"]);

  assert.equal(result.fallbackSummary.origin, "retained-last-good");
  assert.equal(result.fallbackSummary.revision, 2);
  assert.equal(result.fallbackSummary.updateFailureCount, 1);
  assert.equal(
    result.fallbackSummary.refreshTransition.kind,
    "failed-retained",
  );

  assert.deepEqual(addressMapById(result.fallbackSummary.activeSources), {
    alpha: ALPHA_URL,
    beta: BETA_URL,
    gamma: GAMMA_URL,
  });
  assert.deepEqual(
    addressMapById(result.fallbackSummary.pendingChangedSources),
    {
      alpha: BETA_URL,
      beta: ALPHA_URL,
    },
  );
  assert.deepEqual(result.fallbackSummary.pendingNewSources, []);

  // Even though both sets of addresses are identical, active and pending sections remain distinct.
  assert.deepEqual(
    sortedAddressSet(result.fallbackSummary.activeSources),
    sortedAddressSet([
      ...result.fallbackSummary.pendingChangedSources,
      result.fallbackSummary.activeSources.find(
        (entry) => entry.id === "gamma",
      ),
    ]),
  );

  const sections = sectionsByAriaLabel(result.fallbackView);
  const activeHtml = renderNodes([sections.get("Active sources")]);
  const pendingHtml = renderNodes([
    sections.get("Pending additions and changes"),
  ]);

  assert.match(activeHtml, /Source Alpha[\s\S]*?https:\/\/alpha\.example/);
  assert.match(activeHtml, /Source Beta[\s\S]*?https:\/\/beta\.example/);
  assert.match(activeHtml, /Source Gamma[\s\S]*?https:\/\/gamma\.example/);
  assert.match(pendingHtml, /Update failed/);
  assert.match(
    pendingHtml,
    /Source Alpha[\s\S]*?Current active address[\s\S]*?https:\/\/alpha\.example[\s\S]*?Proposed address[\s\S]*?https:\/\/beta\.example/,
  );
  assert.match(
    pendingHtml,
    /Source Beta[\s\S]*?Current active address[\s\S]*?https:\/\/beta\.example[\s\S]*?Proposed address[\s\S]*?https:\/\/alpha\.example/,
  );
  assert.match(
    pendingHtml,
    /separate from active sources and are not usable until approved/i,
  );
});

test("reordered input yields equivalent notices, waiting choices, shared-destination associations, and fallback state", async () => {
  const canonical = await runSwapLifecycle(["alpha", "beta", "gamma"]);
  const reordered = await runSwapLifecycle(["gamma", "beta", "alpha"]);

  assert.deepEqual(
    [...reordered.initialLoad.notices]
      .map((notice) => ({ kind: notice.kind, id: notice.id }))
      .sort((a, b) => (a.id ?? "").localeCompare(b.id ?? "")),
    [...canonical.initialLoad.notices]
      .map((notice) => ({ kind: notice.kind, id: notice.id }))
      .sort((a, b) => (a.id ?? "").localeCompare(b.id ?? "")),
  );

  assert.deepEqual(
    addressMapById(reordered.reopened.state.list.sources),
    addressMapById(canonical.reopened.state.list.sources),
  );
  assert.deepEqual(
    addressMapById(reordered.reopened.state.waiting),
    addressMapById(canonical.reopened.state.waiting),
  );

  assert.deepEqual(
    addressMapById(reordered.damagedJson.state.list.sources),
    addressMapById(canonical.damagedJson.state.list.sources),
  );
  assert.deepEqual(
    addressMapById(reordered.damagedJson.state.waiting),
    addressMapById(canonical.damagedJson.state.waiting),
  );
  assert.deepEqual(
    reordered.damagedJson.notices,
    canonical.damagedJson.notices,
  );

  assert.deepEqual(
    addressMapById(reordered.damagedSchema.state.list.sources),
    addressMapById(canonical.damagedSchema.state.list.sources),
  );
  assert.deepEqual(
    addressMapById(reordered.damagedSchema.state.waiting),
    addressMapById(canonical.damagedSchema.state.waiting),
  );

  const canonicalForms = formsBySourceAndAction(canonical.reviewView);
  const reorderedForms = formsBySourceAndAction(reordered.reviewView);
  assert.deepEqual(
    [...reorderedForms.keys()].sort(),
    [...canonicalForms.keys()].sort(),
  );
  for (const key of canonicalForms.keys()) {
    assert.deepEqual(reorderedForms.get(key), canonicalForms.get(key));
  }

  assert.deepEqual(
    normalizeReport(reordered.sharedReport),
    normalizeReport(canonical.sharedReport),
  );

  assert.equal(
    reordered.fallbackSummary.origin,
    canonical.fallbackSummary.origin,
  );
  assert.equal(
    reordered.fallbackSummary.revision,
    canonical.fallbackSummary.revision,
  );
  assert.deepEqual(
    addressMapById(reordered.fallbackSummary.activeSources),
    addressMapById(canonical.fallbackSummary.activeSources),
  );
  assert.deepEqual(
    addressMapById(reordered.fallbackSummary.pendingChangedSources),
    addressMapById(canonical.fallbackSummary.pendingChangedSources),
  );
});

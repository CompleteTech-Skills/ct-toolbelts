import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  sourceFallbackReviewView,
  summarizeSourceFallback,
} from "../packages/picker/src/source-fallback-review.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceEntryDigest,
} from "../packages/picker/src/source-review-actions.ts";
import {
  createSourceReviewInbox,
  NEXT_SOURCE_REVIEW_ACTION,
} from "../packages/picker/src/source-review-inbox.ts";

const makeSource = (overrides = {}) => ({
  id: "alpha",
  name: "Alpha Source",
  connector: "skillsmp",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 50,
  ...overrides,
});

const activeAlpha = makeSource();
const activeBeta = makeSource({
  id: "beta",
  name: "Beta Source",
  connector: "skills.sh",
  baseUrl: "https://beta.example",
  enabled: true,
  saveResults: true,
  dailyLimit: undefined,
});

const proposalGamma = makeSource({
  id: "gamma",
  name: "Gamma Pending",
  connector: "skills-directory",
  baseUrl: "https://gamma.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 25,
});

const proposalDeltaV1 = makeSource({
  id: "delta",
  name: "Delta Pending",
  connector: "skills-directory",
  baseUrl: "https://delta-v1.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 15,
});

const proposalDeltaV2 = makeSource({
  id: "delta",
  name: "Delta Pending",
  connector: "skills-directory",
  baseUrl: "https://delta-v2.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 15,
});

function extractForms(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === "form") {
    const fields = {};
    let buttonText = "";
    const walk = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const name = child.attrs.name;
        const value = child.attrs.value;
        fields[name] = fields[name] ? [...fields[name], value] : [value];
      } else if (child.tag === "button") {
        buttonText = child.children
          .filter((part) => typeof part === "string")
          .join("");
      }
      if (Array.isArray(child.children)) {
        for (const nested of child.children) walk(nested);
      }
    };
    walk(node);
    out.push({ fields, buttonText });
    return out;
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) extractForms(child, out);
  }
  return out;
}

function formsOf(view) {
  return extractForms({ tag: "div", attrs: {}, children: view.body });
}

function findSectionByLabel(view, label) {
  return view.body.find(
    (node) =>
      node &&
      typeof node === "object" &&
      node.tag === "section" &&
      node.attrs?.["aria-label"] === label,
  );
}

function makeInitialRevision2Snapshot() {
  const base = {
    list: {
      format: 1,
      revision: 1,
      sources: [activeAlpha, activeBeta],
    },
    waiting: [],
  };
  const rev2Update = {
    format: 1,
    revision: 2,
    sources: [activeAlpha, activeBeta, proposalGamma, proposalDeltaV1],
  };
  const applied = applySourceUpdate(base, rev2Update);
  return {
    state: applied.state,
    notices: applied.notices,
  };
}

function assertNextActionRevision(view, expectedRevision) {
  const nextForm = formsOf(view).find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(nextForm, "expected a next-entry action form in overview");
  assert.equal(nextForm.fields.revision?.[0], String(expectedRevision));
  return nextForm;
}

function assertActiveSourcesPresent(view, expectedRevision) {
  const activeSection = findSectionByLabel(view, "Active source list");
  assert.ok(activeSection, "expected active source list section");
  const activeHtml = renderNodes([activeSection]);
  assert.match(
    activeHtml,
    new RegExp(`Active source list \\(revision ${expectedRevision}\\)`),
  );
  assert.match(activeHtml, /Alpha Source/);
  assert.match(activeHtml, /https:\/\/alpha\.example/);
  assert.match(activeHtml, /Beta Source/);
  assert.match(activeHtml, /https:\/\/beta\.example/);
  assert.doesNotMatch(activeHtml, /Gamma Pending/);
  assert.doesNotMatch(activeHtml, /Delta Pending/);
  assert.doesNotMatch(activeHtml, /https:\/\/gamma\.example/);
  assert.doesNotMatch(activeHtml, /https:\/\/delta-v1\.example/);
  assert.doesNotMatch(activeHtml, /https:\/\/delta-v2\.example/);
}

test("interrupted update sequence preserves active list, tracks fallback revision, and updates only the revised proposal", async () => {
  const rev2Snapshot = makeInitialRevision2Snapshot();
  const rev2Original = structuredClone(rev2Snapshot);
  let current = structuredClone(rev2Snapshot);
  let memorySaved = JSON.stringify(rev2Snapshot.state);
  let saveCalls = 0;
  let fetchCalls = 0;

  const inbox = createSourceReviewInbox({
    readSnapshot: () => current,
  });

  // Step 1: start at revision 2 with two pending proposals (gamma, delta-v1).
  const initialFallback = summarizeSourceFallback({ current });
  assert.equal(initialFallback.revision, 2);
  assert.equal(initialFallback.origin, "active-current");
  assert.deepEqual(
    initialFallback.activeSources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    initialFallback.pendingNewSources.map((s) => s.id),
    ["gamma", "delta"],
  );

  const openedRev2 = inbox.open();
  assert.equal(openedRev2.status, "overview");
  assert.equal(openedRev2.revision, initialFallback.revision);
  assert.equal(openedRev2.outstandingCount, 2);
  assert.equal(openedRev2.focusedSourceId, null);
  assert.equal(openedRev2.intention, null);
  assertActiveSourcesPresent(openedRev2.view, initialFallback.revision);
  const nextAtRev2 = assertNextActionRevision(
    openedRev2.view,
    initialFallback.revision,
  );

  // Review gamma and leave it pending.
  const focusingGammaRev2 = inbox.submit(nextAtRev2.fields);
  assert.equal(focusingGammaRev2.status, "reviewing");
  assert.equal(focusingGammaRev2.revision, 2);
  assert.equal(focusingGammaRev2.focusedSourceId, "gamma");
  assert.equal(focusingGammaRev2.outstandingCount, 2);

  const gammaLeaveFormRev2 = formsOf(focusingGammaRev2.view).find(
    (form) =>
      form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      form.fields.sourceId?.[0] === "gamma",
  );
  assert.ok(gammaLeaveFormRev2, "expected leave-pending form for gamma");
  const afterLeaveGamma = inbox.submit(gammaLeaveFormRev2.fields);
  assert.equal(afterLeaveGamma.status, "overview");
  assert.equal(afterLeaveGamma.revision, 2);
  assert.equal(afterLeaveGamma.outstandingCount, 2);
  assert.equal(afterLeaveGamma.intention?.kind, "leave-pending");
  assert.equal(afterLeaveGamma.intention?.sourceId, "gamma");
  assert.equal(afterLeaveGamma.intention?.revision, 2);
  assert.equal(afterLeaveGamma.intention?.changeKind, "new-source");
  assert.deepEqual(current, rev2Original);

  // Capture a revision 2 accept form for delta-v1 to verify stale rejection later.
  const nextAfterLeaveRev2 = assertNextActionRevision(afterLeaveGamma.view, 2);
  const focusingDeltaRev2 = inbox.submit(nextAfterLeaveRev2.fields);
  assert.equal(focusingDeltaRev2.status, "reviewing");
  assert.equal(focusingDeltaRev2.focusedSourceId, "delta");
  assert.match(
    renderNodes(focusingDeltaRev2.view.body),
    /https:\/\/delta-v1\.example/,
  );
  const staleDeltaAcceptRev2 = formsOf(focusingDeltaRev2.view).find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === "delta",
  );
  assert.ok(staleDeltaAcceptRev2, "expected accept form for delta at rev 2");
  assert.equal(
    staleDeltaAcceptRev2.fields.entryDigest?.[0],
    sourceEntryDigest(proposalDeltaV1),
  );

  // Step 2: inject an unreadable update using in-memory reader/fetcher only.
  const failedOutcome = await loadSources({
    readSaved: async () => memorySaved,
    save: async (text) => {
      saveCalls += 1;
      memorySaved = text;
    },
    fetchText: async (url) => {
      fetchCalls += 1;
      assert.equal(url, SOURCE_LIST_URL);
      return '{"format":1,"revision":3,"sources":[';
    },
  });
  assert.equal(fetchCalls, 1);
  assert.equal(saveCalls, 0, "failed update must not write settings");

  const failedFallback = summarizeSourceFallback({
    previous: rev2Snapshot,
    current: failedOutcome,
    refreshAttempted: true,
  });
  assert.equal(failedFallback.origin, "retained-last-good");
  assert.equal(failedFallback.revision, 2);
  assert.equal(failedFallback.updateFailureCount, 1);
  assert.equal(failedFallback.refreshTransition.kind, "failed-retained");
  assert.equal(failedFallback.refreshTransition.revisionChanged, false);
  assert.deepEqual(
    failedFallback.activeSources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    failedFallback.pendingNewSources.map((s) => s.id),
    ["gamma", "delta"],
  );

  const failedFallbackView = sourceFallbackReviewView({
    previous: rev2Snapshot,
    current: failedOutcome,
    refreshAttempted: true,
  });
  assert.match(
    renderNodes(failedFallbackView.body),
    /Retained last good list in effect \(revision 2\)/,
  );

  current = failedOutcome;
  const failedOriginal = structuredClone(failedOutcome);

  const overviewAfterFailure = inbox.open();
  assert.equal(overviewAfterFailure.status, "overview");
  assert.equal(overviewAfterFailure.revision, failedFallback.revision);
  assert.equal(overviewAfterFailure.outstandingCount, 2);
  assert.equal(overviewAfterFailure.focusedSourceId, null);
  assert.equal(overviewAfterFailure.intention, null);
  assertActiveSourcesPresent(
    overviewAfterFailure.view,
    failedFallback.revision,
  );

  const failedHtml = renderNodes(overviewAfterFailure.view.body);
  assert.match(failedHtml, /Update failed/);
  assert.match(failedHtml, /last good list is in use/);
  assert.match(failedHtml, /Gamma Pending/);
  assert.match(failedHtml, /https:\/\/delta-v1\.example/);
  assertNextActionRevision(overviewAfterFailure.view, failedFallback.revision);

  // Revisiting via a fresh inbox pass at the retained revision does not silently enable gamma.
  const revisitDuringFailure = createSourceReviewInbox({
    readSnapshot: () => current,
  });
  const revisitOpen = revisitDuringFailure.open();
  const revisitNext = assertNextActionRevision(revisitOpen.view, 2);
  const revisitGamma = revisitDuringFailure.submit(revisitNext.fields);
  assert.equal(revisitGamma.status, "reviewing");
  assert.equal(revisitGamma.focusedSourceId, "gamma");
  assert.equal(revisitGamma.revision, 2);
  assert.equal(revisitGamma.intention, null);
  assert.deepEqual(revisitDuringFailure.intentions(), []);
  assert.equal(
    current.state.list.sources.some((source) => source.id === "gamma"),
    false,
  );
  assert.deepEqual(current, failedOriginal);

  // Step 3: apply a valid revision 3 that changes only delta (gamma stays identical).
  const rev3List = {
    format: 1,
    revision: 3,
    sources: [activeAlpha, activeBeta, proposalGamma, proposalDeltaV2],
  };
  const rev3Outcome = await loadSources({
    readSaved: async () => memorySaved,
    save: async () => {
      throw new Error("save must fail closed / not persist settings");
    },
    fetchText: async (url) => {
      fetchCalls += 1;
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev3List);
    },
  });
  assert.equal(fetchCalls, 2);

  const rev3Fallback = summarizeSourceFallback({
    previous: failedOutcome,
    current: rev3Outcome,
    refreshAttempted: true,
  });
  assert.equal(rev3Fallback.origin, "updated");
  assert.equal(rev3Fallback.revision, 3);
  assert.equal(rev3Fallback.refreshTransition.kind, "refreshed-changed");
  assert.equal(rev3Fallback.refreshTransition.previousRevision, 2);
  assert.equal(rev3Fallback.refreshTransition.currentRevision, 3);
  assert.equal(rev3Fallback.refreshTransition.revisionChanged, true);
  assert.deepEqual(
    rev3Fallback.activeSources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev3Fallback.pendingNewSources.map((s) => [s.id, s.baseUrl]),
    [
      ["gamma", "https://gamma.example"],
      ["delta", "https://delta-v2.example"],
    ],
  );

  current = rev3Outcome;
  const rev3Original = structuredClone(rev3Outcome);
  const intentionsBeforeRev3Submit = inbox.intentions();

  // Submitting stale rev 2 next and accept forms is rejected as superseded without new intentions.
  const staleNextResult = inbox.submit(nextAfterLeaveRev2.fields);
  assert.equal(staleNextResult.status, "superseded");
  assert.equal(staleNextResult.revision, rev3Fallback.revision);
  assert.equal(staleNextResult.outstandingCount, 2);
  assert.equal(staleNextResult.intention, null);
  assert.deepEqual(inbox.intentions(), intentionsBeforeRev3Submit);

  const staleAcceptResult = inbox.submit(staleDeltaAcceptRev2.fields);
  assert.equal(staleAcceptResult.status, "superseded");
  assert.equal(staleAcceptResult.revision, rev3Fallback.revision);
  assert.equal(staleAcceptResult.outstandingCount, 2);
  assert.equal(staleAcceptResult.intention, null);
  assert.deepEqual(inbox.intentions(), intentionsBeforeRev3Submit);

  // Overview at revision 3 matches effective list and shows delta's new destination only.
  const overviewRev3 = inbox.open();
  assert.equal(overviewRev3.status, "overview");
  assert.equal(overviewRev3.revision, rev3Fallback.revision);
  assert.equal(overviewRev3.outstandingCount, 2);
  assertActiveSourcesPresent(overviewRev3.view, rev3Fallback.revision);
  const rev3Html = renderNodes(overviewRev3.view.body);
  assert.match(rev3Html, /Gamma Pending/);
  assert.match(rev3Html, /https:\/\/gamma\.example/);
  assert.match(rev3Html, /https:\/\/delta-v2\.example/);
  assert.doesNotMatch(rev3Html, /https:\/\/delta-v1\.example/);
  const nextAtRev3 = assertNextActionRevision(
    overviewRev3.view,
    rev3Fallback.revision,
  );

  // Revisiting gamma at revision 3 shows it pending and does not silently enable it.
  const revisitGammaRev3 = inbox.submit(nextAtRev3.fields);
  assert.equal(revisitGammaRev3.status, "reviewing");
  assert.equal(revisitGammaRev3.focusedSourceId, "gamma");
  assert.equal(revisitGammaRev3.revision, 3);
  assert.equal(revisitGammaRev3.intention, null);
  assert.match(
    renderNodes(revisitGammaRev3.view.body),
    /https:\/\/gamma\.example/,
  );
  assert.equal(
    current.state.list.sources.some((source) => source.id === "gamma"),
    false,
  );

  const gammaLeaveFormRev3 = formsOf(revisitGammaRev3.view).find(
    (form) =>
      form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      form.fields.sourceId?.[0] === "gamma",
  );
  assert.ok(
    gammaLeaveFormRev3,
    "expected leave-pending form for gamma at rev 3",
  );
  const afterLeaveGammaRev3 = inbox.submit(gammaLeaveFormRev3.fields);
  assert.equal(afterLeaveGammaRev3.status, "overview");
  assert.equal(afterLeaveGammaRev3.revision, 3);
  assert.equal(afterLeaveGammaRev3.intention?.kind, "leave-pending");
  assert.equal(afterLeaveGammaRev3.intention?.sourceId, "gamma");

  // Advancing to delta at revision 3 displays its current destination and digest.
  const nextToDeltaRev3 = assertNextActionRevision(
    afterLeaveGammaRev3.view,
    rev3Fallback.revision,
  );
  const focusingDeltaRev3 = inbox.submit(nextToDeltaRev3.fields);
  assert.equal(focusingDeltaRev3.status, "reviewing");
  assert.equal(focusingDeltaRev3.focusedSourceId, "delta");
  assert.equal(focusingDeltaRev3.revision, 3);
  const deltaRev3Html = renderNodes(focusingDeltaRev3.view.body);
  assert.match(deltaRev3Html, /https:\/\/delta-v2\.example/);
  assert.doesNotMatch(deltaRev3Html, /https:\/\/delta-v1\.example/);

  const deltaAcceptFormRev3 = formsOf(focusingDeltaRev3.view).find(
    (form) =>
      form.fields.action?.[0] === ACCEPT_SOURCE_ACTION &&
      form.fields.sourceId?.[0] === "delta",
  );
  assert.ok(deltaAcceptFormRev3, "expected accept form for delta at rev 3");
  assert.equal(deltaAcceptFormRev3.fields.revision?.[0], "3");
  assert.equal(
    deltaAcceptFormRev3.fields.entryDigest?.[0],
    sourceEntryDigest(proposalDeltaV2),
  );

  // Confirm only local leave-pending intentions exist and no source was enabled or mutated.
  assert.deepEqual(
    inbox.intentions().map((item) => [item.kind, item.sourceId, item.revision]),
    [
      ["leave-pending", "gamma", 2],
      ["leave-pending", "gamma", 3],
    ],
  );
  assert.equal(saveCalls, 0);
  assert.deepEqual(current, rev3Original);
});

test("rejected unreadable update keeps existing active entries available when reopening inbox", async () => {
  const rev2Snapshot = makeInitialRevision2Snapshot();
  const savedText = JSON.stringify(rev2Snapshot.state);
  let writeAttempts = 0;

  const failed = await loadSources({
    readSaved: async () => savedText,
    save: async () => {
      writeAttempts += 1;
    },
    fetchText: async () => {
      throw new Error("unreadable update stream");
    },
  });

  assert.equal(writeAttempts, 0);
  const fallback = summarizeSourceFallback({
    previous: rev2Snapshot,
    current: failed,
    refreshAttempted: true,
  });
  assert.equal(fallback.origin, "retained-last-good");
  assert.equal(fallback.revision, 2);

  const inbox = createSourceReviewInbox({
    readSnapshot: () => failed,
  });
  const opened = inbox.open();
  assert.equal(opened.status, "overview");
  assert.equal(opened.revision, fallback.revision);
  assert.equal(opened.outstandingCount, 2);
  assertActiveSourcesPresent(opened.view, fallback.revision);
  assertNextActionRevision(opened.view, fallback.revision);
  assert.deepEqual(inbox.intentions(), []);
});

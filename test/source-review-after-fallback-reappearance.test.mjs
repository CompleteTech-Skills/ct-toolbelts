import assert from "node:assert/strict";
import test from "node:test";
import {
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
import { NEXT_SOURCE_REVIEW_ACTION } from "../packages/picker/src/source-review-inbox.ts";
import {
  createInMemoryReviewRecorder,
  createSourceUpdateReviewPage,
} from "../packages/picker/src/source-update-review-page.ts";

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
});

const proposalGamma = makeSource({
  id: "gamma",
  name: "Gamma Catalog",
  connector: "skills-directory",
  baseUrl: "https://gamma.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 25,
});

const proposalDeltaV1 = makeSource({
  id: "delta",
  name: "Delta Directory",
  connector: "agentskill.sh",
  baseUrl: "https://delta-v1.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 15,
});

const proposalDeltaV2 = makeSource({
  id: "delta",
  name: "Delta Reintroduced",
  connector: "agentskill.sh",
  baseUrl: "https://delta-v2.example",
  enabled: true,
  saveResults: true,
  dailyLimit: 60,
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

function findForm(view, action, sourceId) {
  return formsOf(view).find(
    (form) =>
      form.fields.action?.[0] === action &&
      (sourceId === undefined || form.fields.sourceId?.[0] === sourceId),
  );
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

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

function assertNoDuplicateNotices(notices) {
  const seen = new Set();
  for (const notice of notices) {
    const key = `${notice.kind}\0${notice.id ?? ""}\0${notice.message}`;
    assert.equal(seen.has(key), false, `duplicate notice detected: ${key}`);
    seen.add(key);
  }
}

function assertActiveListMatchesSourceList(
  view,
  sourceOutcome,
  expectedActiveRevision,
) {
  const activeSection = findSectionByLabel(view, "Currently used destinations");
  assert.ok(activeSection, "expected currently used destinations section");
  const activeHtml = renderNodes([activeSection]);
  assert.match(
    activeHtml,
    new RegExp(
      `Currently used destinations \\(active revision ${expectedActiveRevision}\\)`,
    ),
  );
  for (const entry of sourceOutcome.state.list.sources) {
    assert.ok(
      activeHtml.includes(entry.name),
      `expected active entry name ${entry.name}`,
    );
    assert.ok(
      activeHtml.includes(entry.baseUrl),
      `expected active entry URL ${entry.baseUrl}`,
    );
  }
  for (const pending of sourceOutcome.state.waiting) {
    assert.equal(
      activeHtml.includes(pending.baseUrl),
      false,
      `proposed source ${pending.id} must not appear in active destinations`,
    );
  }
}

function assertProposedListNotEnabled(sourceOutcome, proposedIds) {
  for (const id of proposedIds) {
    assert.equal(
      sourceOutcome.state.list.sources.some((source) => source.id === id),
      false,
      `proposed source ${id} must not be silently enabled`,
    );
  }
}

test("source update review page tracks revision, active entries, and notices across fallback, drop, and reappearance", async () => {
  const baselineState = {
    list: {
      format: 1,
      revision: 1,
      sources: [activeAlpha, activeBeta],
    },
    waiting: [],
  };
  const baselineSnapshot = {
    state: structuredClone(baselineState),
    notices: [],
  };
  let savedText = JSON.stringify(baselineState);
  let saveCalls = 0;
  let fetchCalls = 0;

  // Step 1: successful fixture update introducing two known connector entries.
  const rev2List = {
    format: 1,
    revision: 2,
    sources: [activeAlpha, activeBeta, proposalGamma, proposalDeltaV1],
  };
  const rev2Outcome = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
    fetchText: async (url) => {
      fetchCalls += 1;
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev2List);
    },
  });
  const savedAfterRev2 = savedText;
  assert.equal(fetchCalls, 1);
  assert.equal(saveCalls, 1);
  assert.equal(rev2Outcome.state.list.revision, 2);
  assert.deepEqual(
    rev2Outcome.state.list.sources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev2Outcome.state.waiting.map((s) => s.id),
    ["gamma", "delta"],
  );
  assert.deepEqual(
    rev2Outcome.notices.map((n) => [n.kind, n.id]),
    [
      ["new-source", "gamma"],
      ["new-source", "delta"],
    ],
  );
  assertProposedListNotEnabled(rev2Outcome, ["gamma", "delta"]);

  const rev2Summary = summarizeSourceFallback({
    previous: baselineSnapshot,
    current: rev2Outcome,
    refreshAttempted: true,
  });
  assert.equal(rev2Summary.origin, "updated");
  assert.equal(rev2Summary.revision, 2);
  assert.deepEqual(
    rev2Summary.activeSources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev2Summary.pendingNewSources.map((s) => s.id),
    ["gamma", "delta"],
  );
  assert.equal(rev2Summary.refreshTransition.kind, "refreshed-changed");

  const recorder = createInMemoryReviewRecorder();
  const page = createSourceUpdateReviewPage({
    activeSnapshot: baselineSnapshot,
    proposedSnapshot: rev2Outcome,
    recorder,
  });

  const openedRev2 = page.open();
  assert.equal(openedRev2.status, "overview");
  assert.equal(openedRev2.revision, rev2Summary.revision);
  assert.equal(openedRev2.outstandingCount, rev2Outcome.state.waiting.length);
  assert.equal(openedRev2.fallbackActive, false);
  assertNoDuplicateNotices(openedRev2.preservedNotices);
  assert.deepEqual(
    openedRev2.preservedNotices.map((n) => [n.kind, n.id]),
    rev2Outcome.notices.map((n) => [n.kind, n.id]),
  );
  assertActiveListMatchesSourceList(openedRev2.view, rev2Outcome, 1);
  assert.deepEqual(recorder.intentions(), []);

  // Step 2: review gamma and leave it pending; also capture a stale accept form for delta-v1.
  const nextAtRev2 = findForm(openedRev2.view, NEXT_SOURCE_REVIEW_ACTION);
  assert.ok(nextAtRev2, "expected next review form at revision 2");
  const focusingGamma = page.submit(nextAtRev2.fields);
  assert.equal(focusingGamma.status, "reviewing");
  assert.equal(focusingGamma.focusedSourceId, "gamma");
  assert.equal(focusingGamma.revision, 2);

  const leaveGamma = findForm(
    focusingGamma.view,
    LEAVE_SOURCE_PENDING_ACTION,
    "gamma",
  );
  assert.ok(leaveGamma, "expected leave-pending form for gamma");
  const afterGamma = page.submit(leaveGamma.fields);
  assert.equal(afterGamma.status, "overview");
  assert.equal(afterGamma.revision, 2);
  assert.equal(afterGamma.outstandingCount, 2);
  assert.equal(afterGamma.intention?.kind, "leave-pending");
  assert.equal(afterGamma.intention?.sourceId, "gamma");
  assert.equal(recorder.intentions().length, 1);
  assert.deepEqual(
    recorder
      .intentions()
      .map((item) => [item.kind, item.sourceId, item.revision]),
    [["leave-pending", "gamma", 2]],
  );

  const staleDeltaAcceptRev2 = findForm(
    afterGamma.view,
    ACCEPT_SOURCE_ACTION,
    "delta",
  );
  assert.ok(staleDeltaAcceptRev2, "expected accept form for delta at rev 2");
  assert.equal(
    staleDeltaAcceptRev2.fields.entryDigest?.[0],
    sourceEntryDigest(proposalDeltaV1),
  );

  // Step 3: simulate an unavailable refresh; last good copy must be preserved with no duplicate notices.
  const savesBeforeFailure = saveCalls;
  const failedOutcome = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
    fetchText: async (url) => {
      fetchCalls += 1;
      assert.equal(url, SOURCE_LIST_URL);
      throw new Error("simulated unavailable refresh");
    },
  });
  assert.equal(fetchCalls, 2);
  assert.equal(saveCalls, savesBeforeFailure, "failed update must not save");
  assert.equal(
    savedText,
    savedAfterRev2,
    "last good saved copy must be preserved",
  );
  assert.equal(failedOutcome.state.list.revision, 2);
  assert.deepEqual(failedOutcome.state, rev2Outcome.state);
  assert.deepEqual(
    failedOutcome.notices.map((n) => n.kind),
    ["update-failed"],
  );
  assertProposedListNotEnabled(failedOutcome, ["gamma", "delta"]);

  const failedSummary = summarizeSourceFallback({
    previous: rev2Outcome,
    current: failedOutcome,
    refreshAttempted: true,
  });
  assert.equal(failedSummary.origin, "retained-last-good");
  assert.equal(failedSummary.revision, 2);
  assert.equal(failedSummary.updateFailureCount, 1);
  assert.equal(failedSummary.refreshTransition.kind, "failed-retained");
  assert.deepEqual(
    failedSummary.activeSources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    failedSummary.pendingNewSources.map((s) => s.id),
    ["gamma", "delta"],
  );

  const failedFallbackView = sourceFallbackReviewView({
    previous: rev2Outcome,
    current: failedOutcome,
    refreshAttempted: true,
  });
  assert.match(
    renderNodes(failedFallbackView.body),
    /Retained last good list in effect \(revision 2\)/,
  );

  const failureMessage = failedOutcome.notices[0].message;
  const fallbackStep = page.reportUnreadableUpdate(failureMessage);
  assert.equal(fallbackStep.status, "fallback");
  assert.equal(fallbackStep.fallbackActive, true);
  assert.equal(fallbackStep.revision, failedSummary.revision);
  assert.equal(
    fallbackStep.outstandingCount,
    failedOutcome.state.waiting.length,
  );
  assertNoDuplicateNotices(fallbackStep.preservedNotices);
  assert.deepEqual(
    fallbackStep.preservedNotices.map((n) => [n.kind, n.id]),
    [
      ["new-source", "gamma"],
      ["new-source", "delta"],
      ["update-failed", undefined],
    ],
  );
  assertActiveListMatchesSourceList(fallbackStep.view, failedOutcome, 1);

  const fallbackHtml = renderNodes(fallbackStep.view.body);
  assert.match(
    fallbackHtml,
    /Fallback to previous good snapshot \(revision 2\)/,
  );
  const fallbackBanner = findSectionByLabel(
    fallbackStep.view,
    "Update fallback notice",
  );
  assert.ok(fallbackBanner, "expected update fallback notice section");
  const fallbackBannerHtml = renderNodes([fallbackBanner]);
  assert.equal(
    countOccurrences(
      fallbackBannerHtml,
      "New source Gamma Catalog is waiting for approval.",
    ),
    1,
  );
  assert.equal(
    countOccurrences(
      fallbackBannerHtml,
      "New source Delta Directory is waiting for approval.",
    ),
    1,
  );
  assert.equal(
    fallbackStep.preservedNotices.filter((n) => n.kind === "update-failed")
      .length,
    1,
  );
  assert.equal(recorder.intentions().length, 1);

  // Repeating the same unavailable refresh must not duplicate the update-failed notice.
  const repeatedFallback = page.reportUnreadableUpdate(failureMessage);
  assert.equal(repeatedFallback.status, "fallback");
  assert.equal(repeatedFallback.revision, 2);
  assertNoDuplicateNotices(repeatedFallback.preservedNotices);
  assert.equal(
    repeatedFallback.preservedNotices.filter((n) => n.kind === "update-failed")
      .length,
    1,
  );
  assert.equal(recorder.intentions().length, 1);

  // Step 4: supply a valid revision 3 dropping delta while keeping gamma unchanged.
  const rev3List = {
    format: 1,
    revision: 3,
    sources: [activeAlpha, activeBeta, proposalGamma],
  };
  const rev3Outcome = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
    fetchText: async (url) => {
      fetchCalls += 1;
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev3List);
    },
  });
  assert.equal(fetchCalls, 3);
  assert.equal(saveCalls, 2);
  assert.equal(rev3Outcome.state.list.revision, 3);
  assert.deepEqual(
    rev3Outcome.state.list.sources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev3Outcome.state.waiting.map((s) => s.id),
    ["gamma"],
  );
  assert.deepEqual(rev3Outcome.notices, []);
  assertProposedListNotEnabled(rev3Outcome, ["gamma", "delta"]);

  const rev3Summary = summarizeSourceFallback({
    previous: failedOutcome,
    current: rev3Outcome,
    refreshAttempted: true,
  });
  assert.equal(rev3Summary.origin, "updated");
  assert.equal(rev3Summary.revision, 3);
  assert.equal(rev3Summary.refreshTransition.kind, "refreshed-changed");
  assert.deepEqual(
    rev3Summary.activeSources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev3Summary.pendingNewSources.map((s) => s.id),
    ["gamma"],
  );

  const stepRev3 = page.proposeSnapshot(rev3Outcome);
  assert.equal(stepRev3.status, "overview");
  assert.equal(stepRev3.fallbackActive, false);
  assert.equal(stepRev3.revision, rev3Summary.revision);
  assert.equal(stepRev3.outstandingCount, rev3Outcome.state.waiting.length);
  assertNoDuplicateNotices(stepRev3.preservedNotices);
  assert.deepEqual(stepRev3.preservedNotices, rev3Outcome.notices);
  assertActiveListMatchesSourceList(stepRev3.view, rev3Outcome, 1);

  const rev3Html = renderNodes(stepRev3.view.body);
  assert.match(rev3Html, /Gamma Catalog/);
  assert.match(rev3Html, /https:\/\/gamma\.example/);
  assert.equal(
    findForm(stepRev3.view, ACCEPT_SOURCE_ACTION, "delta"),
    undefined,
    "dropped entry delta must not have an accept form at revision 3",
  );
  assert.equal(recorder.intentions().length, 1);

  // Stale rev 2 accept form for the dropped delta entry must be superseded with no new intention.
  const staleSubmitRev3 = page.submit(staleDeltaAcceptRev2.fields);
  assert.equal(staleSubmitRev3.status, "superseded");
  assert.equal(staleSubmitRev3.revision, 3);
  assert.equal(staleSubmitRev3.outstandingCount, 1);
  assert.equal(staleSubmitRev3.intention, null);
  assert.equal(recorder.intentions().length, 1);

  // Step 5: supply a later revision 4 reintroducing delta with different settings.
  const rev4List = {
    format: 1,
    revision: 4,
    sources: [activeAlpha, activeBeta, proposalGamma, proposalDeltaV2],
  };
  const rev4Outcome = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      saveCalls += 1;
      savedText = text;
    },
    fetchText: async (url) => {
      fetchCalls += 1;
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev4List);
    },
  });
  assert.equal(fetchCalls, 4);
  assert.equal(saveCalls, 3);
  assert.equal(rev4Outcome.state.list.revision, 4);
  assert.deepEqual(
    rev4Outcome.state.list.sources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev4Outcome.state.waiting.map((s) => [
      s.id,
      s.baseUrl,
      s.saveResults,
      s.dailyLimit,
    ]),
    [
      ["gamma", "https://gamma.example", false, 25],
      ["delta", "https://delta-v2.example", true, 60],
    ],
  );
  assert.deepEqual(
    rev4Outcome.notices.map((n) => [n.kind, n.id]),
    [["new-source", "delta"]],
  );
  assertProposedListNotEnabled(rev4Outcome, ["gamma", "delta"]);

  const rev4Summary = summarizeSourceFallback({
    previous: rev3Outcome,
    current: rev4Outcome,
    refreshAttempted: true,
  });
  assert.equal(rev4Summary.origin, "updated");
  assert.equal(rev4Summary.revision, 4);
  assert.equal(rev4Summary.refreshTransition.kind, "refreshed-changed");
  assert.deepEqual(
    rev4Summary.activeSources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    rev4Summary.pendingNewSources.map((s) => [s.id, s.baseUrl]),
    [
      ["gamma", "https://gamma.example"],
      ["delta", "https://delta-v2.example"],
    ],
  );

  const stepRev4 = page.proposeSnapshot(rev4Outcome);
  assert.equal(stepRev4.status, "overview");
  assert.equal(stepRev4.fallbackActive, false);
  assert.equal(stepRev4.revision, rev4Summary.revision);
  assert.equal(stepRev4.outstandingCount, rev4Outcome.state.waiting.length);
  assertNoDuplicateNotices(stepRev4.preservedNotices);
  assert.deepEqual(
    stepRev4.preservedNotices.map((n) => [n.kind, n.id]),
    rev4Outcome.notices.map((n) => [n.kind, n.id]),
  );
  assertActiveListMatchesSourceList(stepRev4.view, rev4Outcome, 1);

  const rev4Html = renderNodes(stepRev4.view.body);
  assert.match(rev4Html, /Delta Reintroduced/);
  assert.match(rev4Html, /https:\/\/delta-v2\.example/);
  assert.match(rev4Html, /Gamma Catalog/);
  assert.match(rev4Html, /https:\/\/gamma\.example/);

  // Focus reintroduced delta and verify its updated settings and digest.
  const rev4DeltaAccept = findForm(
    stepRev4.view,
    ACCEPT_SOURCE_ACTION,
    "delta",
  );
  assert.ok(rev4DeltaAccept, "expected accept form for reintroduced delta");
  assert.equal(rev4DeltaAccept.fields.revision?.[0], "4");
  assert.equal(
    rev4DeltaAccept.fields.entryDigest?.[0],
    sourceEntryDigest(proposalDeltaV2),
  );
  assert.notEqual(
    rev4DeltaAccept.fields.entryDigest?.[0],
    sourceEntryDigest(proposalDeltaV1),
  );

  // Confirm no proposed source was silently enabled and only the explicit rev 2 review was recorded.
  assert.deepEqual(
    recorder
      .intentions()
      .map((item) => [item.kind, item.sourceId, item.revision]),
    [["leave-pending", "gamma", 2]],
  );
  assert.deepEqual(
    baselineSnapshot.state.list.sources.map((s) => s.id),
    ["alpha", "beta"],
  );
  assert.equal(baselineSnapshot.state.waiting.length, 0);
});

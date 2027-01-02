import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
  SOURCE_LIST_URL,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  sourceFallbackReviewView,
  summarizeSourceFallback,
} from "../packages/picker/src/source-fallback-review.ts";
import { activeEnabledLabel } from "../packages/picker/src/source-entry-labels.ts";
import {
  ACCEPT_SOURCE_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
} from "../packages/picker/src/source-review-actions.ts";
import { NEXT_SOURCE_REVIEW_ACTION } from "../packages/picker/src/source-review-inbox.ts";
import {
  createInMemoryReviewRecorder,
  createSourceUpdateReviewPage,
} from "../packages/picker/src/source-update-review-page.ts";

function builtInListWithRemoteLobehubEnabled(revision) {
  return {
    format: 1,
    revision,
    sources: BUILT_IN_SOURCES.sources.map((entry) =>
      entry.connector === "lobehub"
        ? { ...entry, enabled: true }
        : { ...entry },
    ),
  };
}

const SYNTH_NEW_V2 = {
  id: "synth-catalog",
  name: "Synthetic Catalog",
  connector: "skills-directory",
  baseUrl: "https://synth-catalog.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 20,
};

const SYNTH_NEW_V3_RENAMED = {
  ...SYNTH_NEW_V2,
  name: "Synthetic Catalog Renamed",
};

const SYNTH_PROPOSED_CHANGE_V3 = {
  ...BUILT_IN_SOURCES.sources[0],
  baseUrl: "https://skillsmp-proposed.example",
  enabled: false,
  saveResults: true,
};

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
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

function extractForms(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === "form") {
    const fields = {};
    const walk = (child) => {
      if (!child || typeof child !== "object") return;
      if (child.tag === "input" && child.attrs?.type === "hidden") {
        const { name, value } = child.attrs;
        fields[name] = fields[name] ? [...fields[name], value] : [value];
      }
      if (Array.isArray(child.children)) {
        for (const nested of child.children) walk(nested);
      }
    };
    walk(node);
    out.push({ fields });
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

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertActiveEntriesAgree(
  reviewView,
  fallbackView,
  expectedSources,
  expectedRevision,
) {
  const reviewActive = findSectionByLabel(
    reviewView,
    "Currently used destinations",
  );
  const fallbackActive = findSectionByLabel(fallbackView, "Active sources");
  assert.ok(reviewActive, "expected review page active destinations section");
  assert.ok(fallbackActive, "expected fallback view active sources section");

  const reviewHtml = renderNodes([reviewActive]);
  const fallbackHtml = renderNodes([fallbackActive]);

  assert.match(
    reviewHtml,
    new RegExp(`active revision ${expectedRevision}\\b`),
  );
  assert.match(
    fallbackHtml,
    new RegExp(`Active sources \\(${expectedSources.length}\\)`),
  );

  for (const entry of expectedSources) {
    const label = activeEnabledLabel(entry);
    const namePattern = new RegExp(escapeRegExp(entry.name));
    const urlPattern = new RegExp(escapeRegExp(entry.baseUrl));
    const statusPattern = new RegExp(escapeRegExp(label));

    assert.match(reviewHtml, namePattern, `review missing active ${entry.id}`);
    assert.match(reviewHtml, urlPattern, `review missing url for ${entry.id}`);
    assert.match(
      reviewHtml,
      statusPattern,
      `review missing status for ${entry.id}`,
    );

    assert.match(
      fallbackHtml,
      namePattern,
      `fallback missing active ${entry.id}`,
    );
    assert.match(
      fallbackHtml,
      urlPattern,
      `fallback missing url for ${entry.id}`,
    );
    assert.match(
      fallbackHtml,
      statusPattern,
      `fallback missing status for ${entry.id}`,
    );
  }

  return { reviewHtml, fallbackHtml };
}

test("source update review page and fallback explanation agree across built-in, added source, unavailable/damaged refreshes, and renamed revision", async () => {
  let memorySaved;
  const saveEvents = [];
  const fetchEvents = [];

  const inMemoryReader = {
    readSaved: async () => memorySaved,
    save: async (text) => {
      saveEvents.push(text);
      memorySaved = text;
    },
  };

  // Stage 0: Built-in data only (offline, no fetchText).
  const builtInOutcome = await loadSources(inMemoryReader);
  assert.equal(builtInOutcome.state.list.revision, 1);
  assert.equal(builtInOutcome.state.waiting.length, 0);
  assert.equal(builtInOutcome.notices.length, 0);
  assert.equal(saveEvents.length, 0);

  const builtInFallbackSummary = summarizeSourceFallback({
    current: builtInOutcome,
    refreshAttempted: false,
  });
  const builtInFallbackView = sourceFallbackReviewView({
    current: builtInOutcome,
    refreshAttempted: false,
  });
  assert.equal(builtInFallbackSummary.origin, "built-in-initial");
  assert.equal(builtInFallbackSummary.revision, 1);

  const builtInPage = createSourceUpdateReviewPage({
    activeSnapshot: builtInOutcome,
    proposedSnapshot: builtInOutcome,
  });
  const builtInStep = builtInPage.open();
  assert.equal(builtInStep.revision, 1);
  assert.equal(builtInStep.outstandingCount, 0);
  assertActiveEntriesAgree(
    builtInStep.view,
    builtInFallbackView,
    builtInOutcome.state.list.sources,
    1,
  );

  // Stage 1: Valid synthetic revision 2 adding a new waiting source.
  const rev2List = {
    ...builtInListWithRemoteLobehubEnabled(2),
    sources: [...builtInListWithRemoteLobehubEnabled(2).sources, SYNTH_NEW_V2],
  };
  const rev2Outcome = await loadSources({
    ...inMemoryReader,
    fetchText: async (url) => {
      fetchEvents.push({ stage: "rev2", url });
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev2List);
    },
  });
  const rev2SnapshotFrozen = deepFreeze(structuredClone(rev2Outcome));
  assert.equal(rev2Outcome.state.list.revision, 2);
  assert.equal(
    rev2Outcome.state.list.sources.some((s) => s.id === SYNTH_NEW_V2.id),
    false,
  );
  assert.deepEqual(
    rev2Outcome.state.waiting.map((s) => [s.id, s.name]),
    [[SYNTH_NEW_V2.id, SYNTH_NEW_V2.name]],
  );
  assert.equal(
    rev2Outcome.notices.some(
      (n) => n.kind === "new-source" && n.id === SYNTH_NEW_V2.id,
    ),
    true,
  );
  assert.equal(saveEvents.length, 1);

  const rev2FallbackSummary = summarizeSourceFallback({
    previous: builtInOutcome,
    current: rev2Outcome,
    refreshAttempted: true,
  });
  const rev2FallbackView = sourceFallbackReviewView({
    previous: builtInOutcome,
    current: rev2Outcome,
    refreshAttempted: true,
  });
  assert.equal(rev2FallbackSummary.origin, "updated");
  assert.equal(rev2FallbackSummary.revision, 2);

  const recorder = createInMemoryReviewRecorder();
  const rev2Page = createSourceUpdateReviewPage({
    activeSnapshot: rev2Outcome,
    proposedSnapshot: rev2Outcome,
    recorder,
  });
  const rev2Opened = rev2Page.open();
  assert.equal(rev2Opened.status, "overview");
  assert.equal(rev2Opened.revision, 2);
  assert.equal(rev2Opened.outstandingCount, 1);

  const { reviewHtml: rev2ActiveReviewHtml, fallbackHtml: rev2ActiveFbHtml } =
    assertActiveEntriesAgree(
      rev2Opened.view,
      rev2FallbackView,
      rev2Outcome.state.list.sources,
      2,
    );
  assert.doesNotMatch(rev2ActiveReviewHtml, /Synthetic Catalog/);
  assert.doesNotMatch(rev2ActiveReviewHtml, /https:\/\/synth-catalog\.example/);
  assert.doesNotMatch(rev2ActiveFbHtml, /Synthetic Catalog/);
  assert.doesNotMatch(rev2ActiveFbHtml, /https:\/\/synth-catalog\.example/);

  // Both views agree on pending new-source notice and waiting entry.
  const expectedNewNotice = rev2Outcome.notices.find(
    (n) => n.kind === "new-source",
  );
  assert.ok(expectedNewNotice);
  assert.deepEqual(rev2Opened.preservedNotices, rev2Outcome.notices);
  assert.match(renderNodes(rev2Opened.view.body), /Synthetic Catalog/);
  assert.match(
    renderNodes(rev2Opened.view.body),
    /Waiting for approval\. This source is not active yet\./,
  );
  assert.match(renderNodes(rev2FallbackView.body), /Synthetic Catalog/);
  assert.match(
    renderNodes(rev2FallbackView.body),
    /Waiting for approval\. This source is not active yet\./,
  );

  // Reviewing the proposal (focus + leave pending) never changes the active list.
  const nextAtRev2 = formsOf(rev2Opened.view).find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(nextAtRev2);
  const focusedRev2 = rev2Page.submit(nextAtRev2.fields);
  assert.equal(focusedRev2.status, "reviewing");
  assert.equal(focusedRev2.focusedSourceId, SYNTH_NEW_V2.id);

  const leaveRev2 = formsOf(focusedRev2.view).find(
    (form) =>
      form.fields.action?.[0] === LEAVE_SOURCE_PENDING_ACTION &&
      form.fields.sourceId?.[0] === SYNTH_NEW_V2.id,
  );
  assert.ok(leaveRev2);
  const afterLeaveRev2 = rev2Page.submit(leaveRev2.fields);
  assert.equal(afterLeaveRev2.status, "overview");
  assert.equal(afterLeaveRev2.intention?.kind, "leave-pending");
  assert.deepEqual(rev2Outcome, rev2SnapshotFrozen);

  // Stage 2: Unavailable update (reader/fetch rejects).
  const savesBeforeUnavailable = saveEvents.length;
  const unavailableOutcome = await loadSources({
    ...inMemoryReader,
    fetchText: async (url) => {
      fetchEvents.push({ stage: "unavailable", url });
      assert.equal(url, SOURCE_LIST_URL);
      throw new Error("fixture source feed unavailable");
    },
  });
  assert.equal(
    saveEvents.length,
    savesBeforeUnavailable,
    "unavailable update must not write settings",
  );
  assert.equal(unavailableOutcome.state.list.revision, 2);
  assert.deepEqual(
    unavailableOutcome.state.waiting.map((s) => s.id),
    [SYNTH_NEW_V2.id],
  );
  assert.equal(
    unavailableOutcome.notices.some((n) => n.kind === "update-failed"),
    true,
  );

  const unavailableSummary = summarizeSourceFallback({
    previous: rev2Outcome,
    current: unavailableOutcome,
    refreshAttempted: true,
  });
  const unavailableFallbackView = sourceFallbackReviewView({
    previous: rev2Outcome,
    current: unavailableOutcome,
    refreshAttempted: true,
  });
  assert.equal(unavailableSummary.origin, "retained-last-good");
  assert.equal(unavailableSummary.revision, 2);
  assert.equal(unavailableSummary.refreshTransition.kind, "failed-retained");
  assert.equal(unavailableSummary.updateFailureCount, 1);

  const reopenedUnavailablePage = createSourceUpdateReviewPage({
    activeSnapshot: unavailableOutcome,
    proposedSnapshot: unavailableOutcome,
  });
  const unavailableStep = reopenedUnavailablePage.open();
  assert.equal(unavailableStep.revision, 2);
  assert.equal(unavailableStep.outstandingCount, 1);
  const {
    reviewHtml: unavailActiveReviewHtml,
    fallbackHtml: unavailActiveFbHtml,
  } = assertActiveEntriesAgree(
    unavailableStep.view,
    unavailableFallbackView,
    unavailableOutcome.state.list.sources,
    2,
  );
  assert.doesNotMatch(unavailActiveReviewHtml, /Synthetic Catalog/);
  assert.doesNotMatch(unavailActiveFbHtml, /Synthetic Catalog/);

  const unavailNotice = unavailableOutcome.notices.find(
    (n) => n.kind === "update-failed",
  );
  assert.ok(unavailNotice);
  assert.match(
    renderNodes(unavailableStep.view.body),
    new RegExp(escapeRegExp(unavailNotice.message)),
  );
  assert.match(
    renderNodes(unavailableFallbackView.body),
    new RegExp(escapeRegExp(unavailNotice.message)),
  );

  // Stage 3: Damaged update (malformed JSON).
  const savesBeforeDamaged = saveEvents.length;
  const damagedOutcome = await loadSources({
    ...inMemoryReader,
    fetchText: async (url) => {
      fetchEvents.push({ stage: "damaged", url });
      assert.equal(url, SOURCE_LIST_URL);
      return '{"format":1,"revision":3,"sources":[';
    },
  });
  assert.equal(
    saveEvents.length,
    savesBeforeDamaged,
    "damaged update must not write settings",
  );
  assert.equal(damagedOutcome.state.list.revision, 2);
  assert.deepEqual(
    damagedOutcome.state.waiting.map((s) => s.id),
    [SYNTH_NEW_V2.id],
  );
  assert.equal(
    damagedOutcome.notices.some((n) => n.kind === "update-failed"),
    true,
  );

  const damagedSummary = summarizeSourceFallback({
    previous: unavailableOutcome,
    current: damagedOutcome,
    refreshAttempted: true,
  });
  const damagedFallbackView = sourceFallbackReviewView({
    previous: unavailableOutcome,
    current: damagedOutcome,
    refreshAttempted: true,
  });
  assert.equal(damagedSummary.origin, "retained-last-good");
  assert.equal(damagedSummary.revision, 2);
  assert.equal(damagedSummary.refreshTransition.kind, "failed-retained");

  const reopenedDamagedPage = createSourceUpdateReviewPage({
    activeSnapshot: damagedOutcome,
    proposedSnapshot: damagedOutcome,
  });
  const damagedStep = reopenedDamagedPage.open();
  assert.equal(damagedStep.revision, 2);
  assert.equal(damagedStep.outstandingCount, 1);
  const {
    reviewHtml: damagedActiveReviewHtml,
    fallbackHtml: damagedActiveFbHtml,
  } = assertActiveEntriesAgree(
    damagedStep.view,
    damagedFallbackView,
    damagedOutcome.state.list.sources,
    2,
  );
  assert.doesNotMatch(damagedActiveReviewHtml, /Synthetic Catalog/);
  assert.doesNotMatch(damagedActiveFbHtml, /Synthetic Catalog/);

  const damagedNotice = damagedOutcome.notices.find(
    (n) => n.kind === "update-failed",
  );
  assert.ok(damagedNotice);
  assert.match(
    renderNodes(damagedStep.view.body),
    new RegExp(escapeRegExp(damagedNotice.message)),
  );
  assert.match(
    renderNodes(damagedFallbackView.body),
    new RegExp(escapeRegExp(damagedNotice.message)),
  );

  // Stage 4: Next valid revision 3 renames both an active source and the pending source.
  const rev3Base = builtInListWithRemoteLobehubEnabled(3);
  const rev3List = {
    ...rev3Base,
    sources: [
      ...rev3Base.sources.map((entry) =>
        entry.id === "skillsmp"
          ? { ...entry, name: "SkillsMP Renamed" }
          : entry,
      ),
      SYNTH_NEW_V3_RENAMED,
    ],
  };
  const rev3Outcome = await loadSources({
    ...inMemoryReader,
    fetchText: async (url) => {
      fetchEvents.push({ stage: "rev3", url });
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(rev3List);
    },
  });
  assert.equal(rev3Outcome.state.list.revision, 3);
  assert.equal(
    rev3Outcome.state.list.sources.find((s) => s.id === "skillsmp")?.name,
    "SkillsMP Renamed",
  );
  assert.equal(
    rev3Outcome.state.list.sources.find((s) => s.id === "lobehub")?.enabled,
    false,
  );
  assert.deepEqual(
    rev3Outcome.state.waiting.map((s) => [s.id, s.name]),
    [[SYNTH_NEW_V3_RENAMED.id, SYNTH_NEW_V3_RENAMED.name]],
  );
  assert.equal(
    rev3Outcome.notices.some(
      (n) =>
        n.kind === "new-source" &&
        n.id === SYNTH_NEW_V3_RENAMED.id &&
        n.message.includes("Synthetic Catalog Renamed"),
    ),
    true,
  );

  const rev3FallbackSummary = summarizeSourceFallback({
    previous: damagedOutcome,
    current: rev3Outcome,
    refreshAttempted: true,
  });
  const rev3FallbackView = sourceFallbackReviewView({
    previous: damagedOutcome,
    current: rev3Outcome,
    refreshAttempted: true,
  });
  assert.equal(rev3FallbackSummary.origin, "updated");
  assert.equal(rev3FallbackSummary.revision, 3);
  assert.equal(rev3FallbackSummary.refreshTransition.kind, "refreshed-changed");

  const reopenedRev3Page = createSourceUpdateReviewPage({
    activeSnapshot: rev3Outcome,
    proposedSnapshot: rev3Outcome,
  });
  const rev3Step = reopenedRev3Page.open();
  assert.equal(rev3Step.revision, 3);
  assert.equal(rev3Step.outstandingCount, 1);

  const { reviewHtml: rev3ActiveReviewHtml, fallbackHtml: rev3ActiveFbHtml } =
    assertActiveEntriesAgree(
      rev3Step.view,
      rev3FallbackView,
      rev3Outcome.state.list.sources,
      3,
    );
  assert.match(rev3ActiveReviewHtml, /SkillsMP Renamed/);
  assert.match(rev3ActiveFbHtml, /SkillsMP Renamed/);
  assert.doesNotMatch(rev3ActiveReviewHtml, /Synthetic Catalog Renamed/);
  assert.doesNotMatch(rev3ActiveFbHtml, /Synthetic Catalog Renamed/);

  const rev3NewNotice = rev3Outcome.notices.find(
    (n) => n.kind === "new-source",
  );
  assert.ok(rev3NewNotice);
  assert.deepEqual(rev3Step.preservedNotices, rev3Outcome.notices);
  assert.match(renderNodes(rev3Step.view.body), /Synthetic Catalog Renamed/);
  assert.match(
    renderNodes(rev3Step.view.body),
    /Waiting for approval\. This source is not active yet\./,
  );
  assert.match(renderNodes(rev3FallbackView.body), /Synthetic Catalog Renamed/);
  assert.match(
    renderNodes(rev3FallbackView.body),
    /Waiting for approval\. This source is not active yet\./,
  );

  assert.deepEqual(
    fetchEvents.map((e) => e.stage),
    ["rev2", "unavailable", "damaged", "rev3"],
  );
});

test("review page fallback after interrupted reader refresh preserves active destination and pending notices without presenting proposed settings as active", () => {
  const activeBaseline = deepFreeze({
    state: {
      list: structuredClone(BUILT_IN_SOURCES),
      waiting: [],
    },
    notices: [],
  });
  const proposedRev2 = deepFreeze({
    state: {
      list: structuredClone(BUILT_IN_SOURCES),
      waiting: [SYNTH_NEW_V2, SYNTH_PROPOSED_CHANGE_V3],
    },
    notices: [
      {
        kind: "new-source",
        id: SYNTH_NEW_V2.id,
        message: "New source Synthetic Catalog is waiting for approval.",
      },
    ],
  });

  const queue = [
    () => proposedRev2,
    () => {
      throw new Error("fixture feed unavailable");
    },
    () => ({
      state: { list: { format: 1, revision: "bad", sources: [] }, waiting: [] },
      notices: [],
    }),
  ];
  let cursor = 0;

  const recorder = createInMemoryReviewRecorder();
  const page = createSourceUpdateReviewPage({
    activeSnapshot: activeBaseline,
    proposedSnapshot: proposedRev2,
    readProposedSnapshot: () => {
      const next = queue[Math.min(cursor, queue.length - 1)];
      cursor += 1;
      return next();
    },
    recorder,
  });

  // Initial open at revision 1 with pending proposals.
  const initial = page.open();
  assert.equal(initial.status, "overview");
  assert.equal(initial.fallbackActive, false);

  // Submitting accept records only an in-memory intention; active destination stays unchanged.
  const nextForm = formsOf(initial.view).find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(nextForm);
  const focused = page.submit(nextForm.fields);
  assert.equal(focused.status, "fallback");
  assert.equal(focused.fallbackActive, true);
  assert.equal(
    focused.preservedNotices.some((n) => n.kind === "new-source"),
    true,
  );
  assert.equal(
    focused.preservedNotices.some((n) => n.kind === "update-failed"),
    true,
  );

  // Damaged snapshot keeps fallback active and never shows proposed address as active.
  const afterDamaged = page.open();
  assert.equal(afterDamaged.status, "fallback");
  assert.equal(afterDamaged.fallbackActive, true);
  const activeSection = findSectionByLabel(
    afterDamaged.view,
    "Currently used destinations",
  );
  assert.ok(activeSection);
  const activeHtml = renderNodes([activeSection]);
  assert.match(activeHtml, /https:\/\/skillsmp\.com/);
  assert.doesNotMatch(activeHtml, /https:\/\/skillsmp-proposed\.example/);
  assert.doesNotMatch(activeHtml, /https:\/\/synth-catalog\.example/);
  assert.equal(
    afterDamaged.preservedNotices.some(
      (n) =>
        n.kind === "new-source" &&
        n.message.includes("Synthetic Catalog is waiting for approval."),
    ),
    true,
  );
  assert.equal(recorder.intentions().length, 0);

  // Even a direct accept-source intention on an independent page does not mutate activeSnapshot.
  const acceptRecorder = createInMemoryReviewRecorder();
  const acceptPage = createSourceUpdateReviewPage({
    activeSnapshot: activeBaseline,
    proposedSnapshot: proposedRev2,
    recorder: acceptRecorder,
  });
  const openForAccept = acceptPage.open();
  const nextForAccept = formsOf(openForAccept.view).find(
    (form) => form.fields.action?.[0] === NEXT_SOURCE_REVIEW_ACTION,
  );
  assert.ok(nextForAccept);
  const focusForAccept = acceptPage.submit(nextForAccept.fields);
  const acceptForm = formsOf(focusForAccept.view).find(
    (form) => form.fields.action?.[0] === ACCEPT_SOURCE_ACTION,
  );
  assert.ok(acceptForm);
  const afterAccept = acceptPage.submit(acceptForm.fields);
  assert.equal(afterAccept.intention?.kind, "accept-source");
  assert.equal(acceptRecorder.intentions().length, 1);

  const activeAfterAccept = findSectionByLabel(
    afterAccept.view,
    "Currently used destinations",
  );
  assert.ok(activeAfterAccept);
  const activeAfterAcceptHtml = renderNodes([activeAfterAccept]);
  assert.match(activeAfterAcceptHtml, /https:\/\/skillsmp\.com/);
  assert.doesNotMatch(
    activeAfterAcceptHtml,
    /https:\/\/synth-catalog\.example/,
  );
  assert.doesNotMatch(
    activeAfterAcceptHtml,
    /https:\/\/skillsmp-proposed\.example/,
  );
});

test("unavailable and damaged updates without a saved revision agree on built-in fallback", async () => {
  let writeAttempts = 0;
  const outcome = await loadSources({
    readSaved: async () => undefined,
    save: async () => {
      writeAttempts += 1;
    },
    fetchText: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(writeAttempts, 0);

  const summary = summarizeSourceFallback({
    current: outcome,
    refreshAttempted: true,
  });
  const fallbackView = sourceFallbackReviewView({
    current: outcome,
    refreshAttempted: true,
  });
  assert.equal(summary.origin, "built-in-fallback");
  assert.equal(summary.revision, 1);

  const page = createSourceUpdateReviewPage({
    activeSnapshot: outcome,
    proposedSnapshot: outcome,
  });
  const step = page.open();
  assert.equal(step.revision, 1);
  assertActiveEntriesAgree(
    step.view,
    fallbackView,
    outcome.state.list.sources,
    1,
  );
  const updateFailed = outcome.notices.find((n) => n.kind === "update-failed");
  assert.ok(updateFailed);
  assert.match(
    renderNodes(step.view.body),
    new RegExp(escapeRegExp(updateFailed.message)),
  );
  assert.match(
    renderNodes(fallbackView.body),
    new RegExp(escapeRegExp(updateFailed.message)),
  );
});

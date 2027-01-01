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

const makeSource = (overrides = {}) => ({
  id: "alpha",
  name: "Alpha Source",
  connector: "skillsmp",
  baseUrl: "https://alpha.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 30,
  ...overrides,
});

const betaSource = makeSource({
  id: "beta",
  name: "Beta Source",
  connector: "skills.sh",
  baseUrl: "https://beta.example",
  saveResults: true,
  dailyLimit: undefined,
});

const pendingGamma = makeSource({
  id: "gamma",
  name: "Gamma Pending",
  connector: "skills-directory",
  baseUrl: "https://gamma.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 10,
});

const savedRevision2 = {
  format: 1,
  revision: 2,
  sources: [makeSource(), betaSource],
};

const remoteRevision3WithPending = {
  format: 1,
  revision: 3,
  sources: [makeSource(), betaSource, pendingGamma],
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

function assertMatchesEffectiveList(view, summary, state) {
  assert.equal(summary.revision, state.list.revision);
  assert.deepEqual(
    summary.activeSources.map((s) => s.id),
    state.list.sources.map((s) => s.id),
  );

  const effectiveHtml = renderNodes([
    findSectionByLabel(view, "Effective source list"),
  ]);
  assert.match(effectiveHtml, new RegExp(`revision ${state.list.revision}`));

  const activeHtml = renderNodes([findSectionByLabel(view, "Active sources")]);
  for (const active of state.list.sources) {
    assert.ok(
      activeHtml.includes(active.name),
      `active section must list ${active.name}`,
    );
  }

  const pendingHtml = renderNodes([
    findSectionByLabel(view, "Pending additions and changes"),
  ]);
  const activeIds = new Set(state.list.sources.map((s) => s.id));
  for (const waiting of state.waiting) {
    if (!activeIds.has(waiting.id)) {
      assert.ok(
        !activeHtml.includes(waiting.name),
        `pending addition ${waiting.name} must not appear as active`,
      );
      assert.ok(
        pendingHtml.includes(waiting.name),
        `pending section must list ${waiting.name}`,
      );
    }
  }
}

test("failed read with no refresh tags stage read-saved and distinguishes unattempted from unknown", async () => {
  const outcome = await loadSources({
    readSaved: async () => {
      throw new Error("fixture read failure");
    },
    save: async () => {
      assert.fail("must not save when read fails");
    },
  });

  assert.equal(outcome.notices.length, 1);
  assert.equal(outcome.notices[0].kind, "update-failed");
  assert.equal(outcome.notices[0].stage, "read-saved");

  // Explicit not-attempted refresh
  const notAttemptedInput = { current: outcome, refreshAttempted: false };
  const notAttemptedSummary = summarizeSourceFallback(notAttemptedInput);
  const notAttemptedView = sourceFallbackReviewView(notAttemptedInput);
  assert.equal(notAttemptedSummary.origin, "built-in-fallback");
  assert.equal(notAttemptedSummary.savedReadFailed, true);
  assert.equal(notAttemptedSummary.updateFailureCount, 1);
  assert.equal(notAttemptedSummary.refreshAttempted, false);
  assert.equal(notAttemptedSummary.refreshTransition.kind, "not-attempted");
  assert.match(
    notAttemptedView.announcement,
    /^Saved source list could not be read; No refresh was attempted\./,
  );
  assert.doesNotMatch(notAttemptedView.announcement, /Update failed/);
  assert.doesNotMatch(
    renderNodes([
      findSectionByLabel(notAttemptedView, "Pending additions and changes"),
    ]),
    /Update failed/,
  );
  assertMatchesEffectiveList(
    notAttemptedView,
    notAttemptedSummary,
    outcome.state,
  );

  // Omitted refreshAttempted remains unknown
  const unknownInput = { current: outcome };
  const unknownSummary = summarizeSourceFallback(unknownInput);
  const unknownView = sourceFallbackReviewView(unknownInput);
  assert.equal(unknownSummary.origin, "built-in-fallback");
  assert.equal(unknownSummary.savedReadFailed, true);
  assert.equal(unknownSummary.refreshAttempted, null);
  assert.equal(unknownSummary.refreshTransition.kind, "unknown");
  assert.match(
    unknownView.announcement,
    /^Saved source list could not be read; Refresh status is unknown\./,
  );
  assert.doesNotMatch(unknownView.announcement, /Update failed/);
  assert.doesNotMatch(
    renderNodes([
      findSectionByLabel(unknownView, "Pending additions and changes"),
    ]),
    /Update failed/,
  );
  assertMatchesEffectiveList(unknownView, unknownSummary, outcome.state);
});

test("two failures together tag read-saved and refresh and report both consistently", async () => {
  const outcome = await loadSources({
    readSaved: async () => {
      throw new Error("fixture read failure");
    },
    save: async () => {
      assert.fail("must not save when read fails");
    },
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      throw new Error("fixture offline");
    },
  });

  assert.deepEqual(
    outcome.notices.map((n) => [n.kind, n.stage]),
    [
      ["update-failed", "read-saved"],
      ["update-failed", "refresh"],
    ],
  );

  const summary = summarizeSourceFallback({ current: outcome });
  const view = sourceFallbackReviewView({ current: outcome });

  assert.equal(summary.origin, "built-in-fallback");
  assert.equal(summary.savedReadFailed, true);
  assert.equal(summary.updateFailureCount, 2);
  assert.equal(summary.refreshAttempted, true);
  assert.equal(summary.refreshTransition.kind, "failed-built-in");
  assert.match(
    view.announcement,
    /^Saved source list could not be read; Update failed\. Built-in fallback \(revision 1\)/,
  );
  const pendingHtml = renderNodes([
    findSectionByLabel(view, "Pending additions and changes"),
  ]);
  assert.match(pendingHtml, /Update failed/);
  assert.ok(pendingHtml.includes(outcome.notices[0].message));
  assert.ok(pendingHtml.includes(outcome.notices[1].message));
  assertMatchesEffectiveList(view, summary, outcome.state);
});

test("successful update after a failed read keeps pending additions separate and has no refresh failure", async () => {
  const outcome = await loadSources({
    readSaved: async () => {
      throw new Error("fixture read failure");
    },
    save: async () => {
      assert.fail("must not save when read fails");
    },
    fetchText: async () => JSON.stringify(remoteRevision3WithPending),
  });

  assert.equal(
    outcome.notices.filter((n) => n.kind === "update-failed").length,
    1,
  );
  assert.equal(
    outcome.notices.find((n) => n.kind === "update-failed").stage,
    "read-saved",
  );
  assert.deepEqual(
    outcome.state.list.sources.map((s) => s.id),
    [],
  );
  assert.deepEqual(
    outcome.state.waiting.map((s) => s.id),
    ["alpha", "beta", "gamma"],
  );

  const summary = summarizeSourceFallback({
    current: outcome,
    refreshAttempted: true,
  });
  const view = sourceFallbackReviewView({
    current: outcome,
    refreshAttempted: true,
  });

  assert.equal(summary.origin, "updated");
  assert.equal(summary.savedReadFailed, true);
  assert.equal(summary.updateFailureCount, 1);
  assert.equal(summary.refreshAttempted, true);
  assert.match(
    view.announcement,
    /^Saved source list could not be read; Refresh succeeded\. Active source list: source list \(revision 3\), 0 active sources, 3 pending additions not active\./,
  );
  assert.doesNotMatch(view.announcement, /Update failed/);
  const pendingHtml = renderNodes([
    findSectionByLabel(view, "Pending additions and changes"),
  ]);
  assert.doesNotMatch(pendingHtml, /Update failed/);
  assertMatchesEffectiveList(view, summary, outcome.state);
});

test("damaged update after a good saved revision tags stage refresh and retains active and pending entries", async () => {
  let savedText = JSON.stringify({
    list: savedRevision2,
    waiting: [pendingGamma],
  });
  let saves = 0;

  const outcome = await loadSources({
    readSaved: async () => savedText,
    save: async () => {
      saves += 1;
    },
    fetchText: async () => '{"format":1,"revision":99',
  });

  assert.equal(saves, 0);
  assert.equal(outcome.notices.length, 1);
  assert.equal(outcome.notices[0].kind, "update-failed");
  assert.equal(outcome.notices[0].stage, "refresh");

  const summary = summarizeSourceFallback({ current: outcome });
  const view = sourceFallbackReviewView({ current: outcome });

  assert.equal(summary.origin, "retained-last-good");
  assert.equal(summary.savedReadFailed, false);
  assert.equal(summary.updateFailureCount, 1);
  assert.equal(summary.refreshAttempted, true);
  assert.equal(summary.refreshTransition.kind, "failed-retained");
  assert.match(
    view.announcement,
    /^Update failed\. Retained last good list \(revision 2\) is in effect with 2 active sources, 1 pending addition not active\./,
  );
  const pendingHtml = renderNodes([
    findSectionByLabel(view, "Pending additions and changes"),
  ]);
  assert.match(pendingHtml, /Update failed/);
  assertMatchesEffectiveList(view, summary, outcome.state);
});

test("stage drives classification regardless of human message wording", () => {
  const builtInState = { list: BUILT_IN_SOURCES, waiting: [] };

  // read-saved stage with refresh-like wording
  const rewordedRead = {
    state: builtInState,
    notices: [
      {
        kind: "update-failed",
        stage: "read-saved",
        message: "The source update could not be loaded (reworded fixture).",
      },
    ],
  };
  const readSummaryNotAttempted = summarizeSourceFallback({
    current: rewordedRead,
    refreshAttempted: false,
  });
  const readViewNotAttempted = sourceFallbackReviewView({
    current: rewordedRead,
    refreshAttempted: false,
  });
  assert.equal(readSummaryNotAttempted.savedReadFailed, true);
  assert.equal(readSummaryNotAttempted.refreshTransition.kind, "not-attempted");
  assert.match(
    readViewNotAttempted.announcement,
    /^Saved source list could not be read; No refresh was attempted\./,
  );
  assert.doesNotMatch(
    renderNodes([
      findSectionByLabel(readViewNotAttempted, "Pending additions and changes"),
    ]),
    /Update failed/,
  );

  // Two read-saved notices with no refresh failure must not be miscounted as a refresh failure
  const doubleRead = {
    state: builtInState,
    notices: [
      {
        kind: "update-failed",
        stage: "read-saved",
        message: "Primary read error",
      },
      {
        kind: "update-failed",
        stage: "read-saved",
        message: "Backup read error",
      },
    ],
  };
  const doubleReadSummary = summarizeSourceFallback({ current: doubleRead });
  const doubleReadView = sourceFallbackReviewView({ current: doubleRead });
  assert.equal(doubleReadSummary.savedReadFailed, true);
  assert.equal(doubleReadSummary.updateFailureCount, 2);
  assert.equal(doubleReadSummary.refreshAttempted, null);
  assert.equal(doubleReadSummary.refreshTransition.kind, "unknown");
  assert.match(
    doubleReadView.announcement,
    /^Saved source list could not be read; Refresh status is unknown\./,
  );
  assert.doesNotMatch(
    renderNodes([
      findSectionByLabel(doubleReadView, "Pending additions and changes"),
    ]),
    /Update failed/,
  );

  // refresh stage with saved-read wording
  const rewordedRefresh = {
    state: { list: savedRevision2, waiting: [pendingGamma] },
    notices: [
      {
        kind: "update-failed",
        stage: "refresh",
        message: "Saved sources could not be read (misleading fixture text).",
      },
    ],
  };
  const refreshSummary = summarizeSourceFallback({ current: rewordedRefresh });
  const refreshView = sourceFallbackReviewView({ current: rewordedRefresh });
  assert.equal(refreshSummary.origin, "retained-last-good");
  assert.equal(refreshSummary.savedReadFailed, false);
  assert.equal(refreshSummary.refreshAttempted, true);
  assert.equal(refreshSummary.refreshTransition.kind, "failed-retained");
  assert.match(
    refreshView.announcement,
    /^Update failed\. Retained last good list \(revision 2\)/,
  );
  const refreshPendingHtml = renderNodes([
    findSectionByLabel(refreshView, "Pending additions and changes"),
  ]);
  assert.match(refreshPendingHtml, /Update failed/);
  assert.ok(refreshPendingHtml.includes(rewordedRefresh.notices[0].message));
  assertMatchesEffectiveList(
    refreshView,
    refreshSummary,
    rewordedRefresh.state,
  );

  // Both stages together with swapped wording
  const swappedBoth = {
    state: builtInState,
    notices: [
      {
        kind: "update-failed",
        stage: "refresh",
        message: "Saved sources could not be read (swapped refresh wording).",
      },
      {
        kind: "update-failed",
        stage: "read-saved",
        message: "Network timeout (swapped read wording).",
      },
    ],
  };
  const bothSummary = summarizeSourceFallback({ current: swappedBoth });
  const bothView = sourceFallbackReviewView({ current: swappedBoth });
  assert.equal(bothSummary.origin, "built-in-fallback");
  assert.equal(bothSummary.savedReadFailed, true);
  assert.equal(bothSummary.updateFailureCount, 2);
  assert.equal(bothSummary.refreshTransition.kind, "failed-built-in");
  assert.match(
    bothView.announcement,
    /^Saved source list could not be read; Update failed\. Built-in fallback \(revision 1\)/,
  );
  assert.match(
    renderNodes([
      findSectionByLabel(bothView, "Pending additions and changes"),
    ]),
    /Update failed/,
  );
});

test("legacy untagged notices continue to work and preserve unattempted vs unknown", () => {
  const builtInState = { list: BUILT_IN_SOURCES, waiting: [] };
  const legacyRead = {
    state: builtInState,
    notices: [
      {
        kind: "update-failed",
        message:
          "Saved sources could not be read; the built-in list is in use for this session.",
      },
    ],
  };
  assert.equal(
    summarizeSourceFallback({ current: legacyRead }).refreshTransition.kind,
    "unknown",
  );
  assert.equal(
    summarizeSourceFallback({ current: legacyRead, refreshAttempted: false })
      .refreshTransition.kind,
    "not-attempted",
  );
  assert.doesNotMatch(
    renderNodes([
      findSectionByLabel(
        sourceFallbackReviewView({ current: legacyRead }),
        "Pending additions and changes",
      ),
    ]),
    /Update failed/,
  );

  const legacyRefresh = {
    state: { list: savedRevision2, waiting: [] },
    notices: [
      {
        kind: "update-failed",
        message: "Legacy network error without stage.",
      },
    ],
  };
  const legacyRefreshSummary = summarizeSourceFallback({
    current: legacyRefresh,
  });
  const legacyRefreshView = sourceFallbackReviewView({
    current: legacyRefresh,
  });
  assert.equal(legacyRefreshSummary.origin, "retained-last-good");
  assert.equal(legacyRefreshSummary.savedReadFailed, false);
  assert.equal(legacyRefreshSummary.refreshTransition.kind, "failed-retained");
  assert.match(
    renderNodes([
      findSectionByLabel(legacyRefreshView, "Pending additions and changes"),
    ]),
    /Update failed/,
  );
});

test("validation rejections tag stage refresh and LobeHub opt-in stays intact", async () => {
  const unsafeUpdate = {
    format: 1,
    revision: 5,
    sources: [
      makeSource({
        id: "unsafe",
        name: "Unsafe Local",
        connector: "skills-directory",
        baseUrl: "https://printer.local",
      }),
    ],
  };
  let savedText = JSON.stringify({ list: savedRevision2, waiting: [] });
  const rejected = await loadSources({
    readSaved: async () => savedText,
    save: async () => {
      assert.fail("invalid update must not be saved");
    },
    fetchText: async () => JSON.stringify(unsafeUpdate),
  });
  assert.equal(rejected.state.list.revision, 2);
  assert.equal(rejected.notices[0].kind, "update-failed");
  assert.equal(rejected.notices[0].stage, "refresh");

  // LobeHub remains disabled without opt-in and enabled with explicit opt-in
  const withoutOptIn = await loadSources({
    readSaved: async () => undefined,
    save: async () => {},
  });
  assert.equal(
    withoutOptIn.state.list.sources.find((s) => s.id === "lobehub").enabled,
    false,
  );
  const withOptIn = await loadSources({
    readSaved: async () => undefined,
    save: async () => {},
    lobehubOptIns: new Set(["lobehub"]),
  });
  assert.equal(
    withOptIn.state.list.sources.find((s) => s.id === "lobehub").enabled,
    true,
  );
});

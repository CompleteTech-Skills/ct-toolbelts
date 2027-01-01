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
  dailyLimit: 40,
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

const pendingAddition = makeSource({
  id: "gamma",
  name: "Gamma Pending",
  connector: "skills-directory",
  baseUrl: "https://gamma.example",
  enabled: true,
  saveResults: false,
  dailyLimit: 25,
});

const revision2List = {
  format: 1,
  revision: 2,
  sources: [makeSource(), betaSource],
};

const revision3WithPending = {
  format: 1,
  revision: 3,
  sources: [makeSource(), betaSource, pendingAddition],
};

const revision4List = {
  format: 1,
  revision: 4,
  sources: [makeSource(), betaSource],
};

function collectTags(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node.tag.toLowerCase());
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectTags(child, out);
  }
  return out;
}

function assertInformationalOnly(view) {
  const forbidden = new Set([
    "button",
    "form",
    "input",
    "select",
    "option",
    "a",
  ]);
  for (const node of view.body) {
    for (const tag of collectTags(node)) {
      assert.equal(
        forbidden.has(tag),
        false,
        `view must stay informational and not render <${tag}>`,
      );
    }
  }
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

test("initial offline startup distinguishes built-in fallback from retained revision", async () => {
  const outcome = await loadSources({
    readSaved: async () => undefined,
    save: async () => {},
    fetchText: async () => {
      throw new Error("offline");
    },
  });
  const snapshot = structuredClone(outcome);

  const summary = summarizeSourceFallback({ current: outcome });
  assert.equal(summary.origin, "built-in-fallback");
  assert.equal(summary.revision, BUILT_IN_SOURCES.revision);
  assert.equal(summary.activeSources.length, BUILT_IN_SOURCES.sources.length);
  assert.equal(summary.pendingNewSources.length, 0);
  assert.equal(summary.updateFailureCount, 1);
  assert.equal(summary.refreshTransition.kind, "failed-built-in");
  assert.equal(summary.refreshTransition.revisionChanged, false);

  const view = sourceFallbackReviewView({ current: outcome });
  assertInformationalOnly(view);
  assert.deepEqual(outcome, snapshot);

  const html = renderNodes(view.body);
  assert.equal(view.title, "Effective source list");
  assert.match(html, /Built-in fallback in effect \(revision 1\)/);
  assert.doesNotMatch(html, /Retained last good revision in effect/);
  assert.ok(view.announcement !== null);
  assert.match(view.announcement, /Update failed/);
  assert.match(view.announcement, /Built-in fallback \(revision 1\)/);
  assert.match(view.announcement, /5 active sources/);

  const activeSection = findSectionByLabel(view, "Active sources");
  assert.ok(activeSection);
  const activeHtml = renderNodes([activeSection]);
  assert.match(activeHtml, /SkillsMP/);
  assert.match(activeHtml, /https:\/\/skillsmp\.com/);
  assert.match(activeHtml, /agentskill\.sh/);
});

test("initial startup without fetch shows built-in source list clearly", async () => {
  const outcome = await loadSources({
    readSaved: async () => undefined,
    save: async () => {},
  });

  const summary = summarizeSourceFallback({ current: outcome });
  assert.equal(summary.origin, "built-in-initial");
  assert.equal(summary.revision, 1);
  assert.equal(summary.updateFailureCount, 0);
  assert.equal(summary.refreshTransition.kind, "initial");

  const view = sourceFallbackReviewView({ current: outcome });
  assertInformationalOnly(view);
  const html = renderNodes(view.body);
  assert.match(html, /Built-in source list in effect \(revision 1\)/);
  assert.match(html, /No later refresh was compared/);
  assert.equal(
    view.announcement,
    "Active source list: built-in list (revision 1), 5 active sources.",
  );
});

test("saved revision with an unchanged first fetch is not labeled updated", async () => {
  const current = await loadSources({
    readSaved: async () => JSON.stringify({ list: revision2List, waiting: [] }),
    save: async () => {},
    fetchText: async () => JSON.stringify(revision2List),
  });

  const summary = summarizeSourceFallback({ current });
  assert.equal(summary.origin, "active-current");
  assert.equal(summary.refreshTransition.kind, "initial");

  const view = sourceFallbackReviewView({ current });
  const html = renderNodes(view.body);
  assert.match(html, /Active source list in effect \(revision 2\)/);
  assert.doesNotMatch(html, /Active source list updated/);
  assert.match(html, /No later refresh was compared\. Revision 2 is active\./);
  assert.equal(
    view.announcement,
    "Active source list: source list (revision 2), 2 active sources.",
  );
});

test("damaged replacement after a valid update retains last good revision and rejects built-in fallback label", async () => {
  let savedText = JSON.stringify({ list: revision2List, waiting: [] });
  const validUpdate = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async (url) => {
      assert.equal(url, SOURCE_LIST_URL);
      return JSON.stringify(revision2List);
    },
  });

  const damagedOutcome = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async () => '{"format":1,"revision":99',
  });

  const snapshot = structuredClone({
    previous: validUpdate,
    current: damagedOutcome,
  });

  const summary = summarizeSourceFallback({
    previous: validUpdate,
    current: damagedOutcome,
  });
  assert.equal(summary.origin, "retained-last-good");
  assert.equal(summary.revision, 2);
  assert.equal(summary.updateFailureCount, 1);
  assert.equal(summary.refreshTransition.kind, "failed-retained");
  assert.equal(summary.refreshTransition.previousRevision, 2);
  assert.equal(summary.refreshTransition.currentRevision, 2);
  assert.equal(summary.refreshTransition.revisionChanged, false);

  const view = sourceFallbackReviewView({
    previous: validUpdate,
    current: damagedOutcome,
  });
  assertInformationalOnly(view);
  assert.deepEqual(
    { previous: validUpdate, current: damagedOutcome },
    snapshot,
  );

  const html = renderNodes(view.body);
  assert.match(html, /Retained last good list in effect \(revision 2\)/);
  assert.doesNotMatch(html, /Built-in fallback in effect/);
  assert.match(html, /active revision remained at 2/);
  assert.match(view.announcement, /Update failed/);
  assert.match(view.announcement, /Retained last good list \(revision 2\)/);
  assert.match(view.announcement, /2 active sources/);
});

test("unavailable update with pending additions keeps pending entries separate from active sites", async () => {
  let savedText = JSON.stringify({ list: revision2List, waiting: [] });
  const seeded = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async () => JSON.stringify(revision3WithPending),
  });

  const unavailable = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async () => {
      throw new Error("network unavailable");
    },
  });

  const summary = summarizeSourceFallback({
    previous: seeded,
    current: unavailable,
  });
  assert.equal(summary.origin, "retained-last-good");
  assert.equal(summary.revision, 3);
  assert.deepEqual(
    summary.activeSources.map((source) => source.id),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    summary.pendingNewSources.map((source) => source.id),
    ["gamma"],
  );
  assert.equal(summary.refreshTransition.kind, "failed-retained");

  const view = sourceFallbackReviewView({
    previous: seeded,
    current: unavailable,
  });
  assertInformationalOnly(view);

  const activeSection = findSectionByLabel(view, "Active sources");
  const pendingSection = findSectionByLabel(
    view,
    "Pending additions and changes",
  );
  assert.ok(activeSection);
  assert.ok(pendingSection);

  const activeHtml = renderNodes([activeSection]);
  const pendingHtml = renderNodes([pendingSection]);

  assert.match(activeHtml, /Alpha Source/);
  assert.match(activeHtml, /Beta Source/);
  assert.doesNotMatch(activeHtml, /Gamma Pending/);
  assert.doesNotMatch(activeHtml, /https:\/\/gamma\.example/);

  assert.match(pendingHtml, /Gamma Pending/);
  assert.match(pendingHtml, /https:\/\/gamma\.example/);
  assert.match(pendingHtml, /not usable until approved/);

  assert.match(
    view.announcement,
    /Update failed\. Retained last good list \(revision 3\) is in effect with 2 active sources, 1 pending addition not active\./,
  );
});

test("subsequent recovery explains whether refresh changed the active revision", async () => {
  let savedText = JSON.stringify({ list: revision2List, waiting: [] });
  const seeded = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async () => JSON.stringify(revision3WithPending),
  });

  const failed = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async () => {
      throw new Error("offline");
    },
  });

  // Case A: refresh succeeds at same revision (no revision change)
  const sameRevisionRecovery = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async () => JSON.stringify(revision3WithPending),
  });

  const unchangedSummary = summarizeSourceFallback({
    previous: failed,
    current: sameRevisionRecovery,
    refreshAttempted: true,
  });
  assert.equal(unchangedSummary.origin, "active-current");
  assert.equal(unchangedSummary.refreshTransition.kind, "refreshed-unchanged");
  assert.equal(unchangedSummary.refreshTransition.previousRevision, 3);
  assert.equal(unchangedSummary.refreshTransition.currentRevision, 3);
  assert.equal(unchangedSummary.refreshTransition.revisionChanged, false);

  const unchangedView = sourceFallbackReviewView({
    previous: failed,
    current: sameRevisionRecovery,
    refreshAttempted: true,
  });
  assertInformationalOnly(unchangedView);
  const unchangedHtml = renderNodes(unchangedView.body);
  assert.match(
    unchangedHtml,
    /The refresh succeeded without changing the active revision \(still revision 3\)\./,
  );
  assert.match(
    unchangedView.announcement,
    /Source list refreshed\. Active revision stayed at 3 with 2 active sources, 1 pending addition not active\./,
  );

  // Case B: refresh succeeds at newer revision (revision changed 3 -> 4)
  const newerRevisionRecovery = await loadSources({
    readSaved: async () => savedText,
    save: async (text) => {
      savedText = text;
    },
    fetchText: async () => JSON.stringify(revision4List),
  });

  const changedSummary = summarizeSourceFallback({
    previous: failed,
    current: newerRevisionRecovery,
    refreshAttempted: true,
  });
  assert.equal(changedSummary.origin, "updated");
  assert.equal(changedSummary.refreshTransition.kind, "refreshed-changed");
  assert.equal(changedSummary.refreshTransition.previousRevision, 3);
  assert.equal(changedSummary.refreshTransition.currentRevision, 4);
  assert.equal(changedSummary.refreshTransition.revisionChanged, true);

  const changedView = sourceFallbackReviewView({
    previous: failed,
    current: newerRevisionRecovery,
    refreshAttempted: true,
  });
  assertInformationalOnly(changedView);
  const changedHtml = renderNodes(changedView.body);
  assert.match(
    changedHtml,
    /The refresh succeeded and changed the active revision from 3 to 4\./,
  );
  assert.match(
    changedView.announcement,
    /Source list refreshed\. Active revision changed from 3 to 4 with 2 active sources\./,
  );

  // Sanity check that seeded outcome was not affected
  assert.equal(seeded.state.list.revision, 3);
});

test("unreadable saved state falls back to built-in list even after a prior valid update", async () => {
  const validPrior = {
    state: { list: revision2List, waiting: [] },
    notices: [],
  };

  const unreadable = await loadSources({
    readSaved: async () => {
      throw new Error("disk unreadable");
    },
    save: async () => {},
    fetchText: async () => {
      throw new Error("offline");
    },
  });

  const summary = summarizeSourceFallback({
    previous: validPrior,
    current: unreadable,
  });
  assert.equal(summary.origin, "built-in-fallback");
  assert.equal(summary.revision, 1);
  assert.equal(summary.refreshTransition.kind, "failed-built-in");
  assert.equal(summary.refreshTransition.previousRevision, 2);
  assert.equal(summary.refreshTransition.currentRevision, 1);
  assert.equal(summary.refreshTransition.revisionChanged, true);

  const view = sourceFallbackReviewView({
    previous: validPrior,
    current: unreadable,
  });
  assertInformationalOnly(view);
  const html = renderNodes(view.body);
  assert.match(html, /Built-in fallback in effect \(revision 1\)/);
  assert.match(html, /dropped from revision 2 to the built-in fallback/);
  assert.match(view.announcement, /Built-in fallback \(revision 1\)/);
});

test("successful refresh after unreadable saved state reports the fetched revision", async () => {
  const previous = {
    state: { list: BUILT_IN_SOURCES, waiting: [] },
    notices: [],
  };
  const current = await loadSources({
    readSaved: async () => {
      throw new Error("disk unreadable");
    },
    save: async () => {},
    fetchText: async () => JSON.stringify(revision2List),
  });

  const summary = summarizeSourceFallback({
    previous,
    current,
    refreshAttempted: true,
  });
  assert.equal(summary.origin, "updated");
  assert.equal(summary.revision, 2);
  assert.equal(summary.updateFailureCount, 1);
  assert.equal(summary.refreshTransition.kind, "refreshed-changed");
  assert.equal(summary.refreshTransition.revisionChanged, true);

  const view = sourceFallbackReviewView({
    previous,
    current,
    refreshAttempted: true,
  });
  assertInformationalOnly(view);
  const html = renderNodes(view.body);
  assert.match(html, /Active source list updated \(revision 2\)/);
  assert.match(
    html,
    /The refresh succeeded and changed the active revision from 1 to 2\./,
  );
  assert.match(
    view.announcement,
    /Source list refreshed\. Active revision changed from 1 to 2 with 0 active sources, 2 pending additions not active\./,
  );
  assert.doesNotMatch(html, /Built-in fallback in effect/);
  assert.doesNotMatch(view.announcement, /Update failed/);
});

test("unreadable saved state without a fetch says no refresh was attempted", async () => {
  const current = await loadSources({
    readSaved: async () => {
      throw new Error("disk unreadable");
    },
    save: async () => {},
  });

  const summary = summarizeSourceFallback({ current, refreshAttempted: false });
  assert.equal(summary.refreshAttempted, false);
  assert.match(
    summary.refreshTransition.summary,
    /^No refresh was attempted\./,
  );
  assert.doesNotMatch(summary.refreshTransition.summary, /succeeded/);

  const view = sourceFallbackReviewView({ current, refreshAttempted: false });
  assert.match(
    view.announcement,
    /Saved source list could not be read; No refresh was attempted\./,
  );
  assert.doesNotMatch(view.announcement, /Refresh succeeded/);
  assert.match(renderNodes(view.body), /No refresh was attempted\./);
});

test("unreadable saved state with a successful unchanged built-in refresh is reported", async () => {
  const current = await loadSources({
    readSaved: async () => {
      throw new Error("disk unreadable");
    },
    save: async () => {},
    fetchText: async () => JSON.stringify(BUILT_IN_SOURCES),
  });

  const summary = summarizeSourceFallback({ current, refreshAttempted: true });
  assert.equal(summary.origin, "built-in-fallback");
  assert.equal(summary.revision, 1);
  assert.equal(summary.savedReadFailed, true);
  assert.equal(summary.refreshTransition.kind, "initial");
  assert.match(
    summary.refreshTransition.summary,
    /The refresh succeeded and confirmed the built-in list \(revision 1\)/,
  );

  const view = sourceFallbackReviewView({ current, refreshAttempted: true });
  const html = renderNodes(view.body);
  assert.match(html, /Built-in fallback in effect \(revision 1\)/);
  assert.match(html, /The refresh succeeded and confirmed the built-in list/);
  assert.match(html, /The saved source list could not be read/);
  assert.doesNotMatch(html, /The refresh failed/);
  assert.doesNotMatch(html, /Update failed|The source list was not refreshed/);
  assert.match(
    view.announcement,
    /Saved source list could not be read; Refresh succeeded\. Active source list: built-in list \(revision 1\), 5 active sources\./,
  );
  assert.doesNotMatch(view.announcement, /Update failed/);
});

test("unreadable saved state warning stays in unchanged and reverted announcements", async () => {
  const current = await loadSources({
    readSaved: async () => {
      throw new Error("disk unreadable");
    },
    save: async () => {},
    fetchText: async () => JSON.stringify(BUILT_IN_SOURCES),
  });
  const atRevision1 = {
    state: { list: BUILT_IN_SOURCES, waiting: [] },
    notices: [],
  };
  const atRevision2 = {
    state: { list: revision2List, waiting: [] },
    notices: [],
  };

  const unchangedView = sourceFallbackReviewView({
    previous: atRevision1,
    current,
    refreshAttempted: true,
  });
  assert.match(
    unchangedView.announcement,
    /^Saved source list could not be read; Source list refreshed\. Active revision stayed at 1 with 5 active sources\./,
  );

  const revertedView = sourceFallbackReviewView({
    previous: atRevision2,
    current,
    refreshAttempted: true,
  });
  assert.match(
    revertedView.announcement,
    /^Saved source list could not be read; Active revision changed from 2 to 1 \(built-in list\) with 5 active sources\./,
  );
});

test("unreadable saved state with a successful newer refresh does not claim the built-in list was confirmed", async () => {
  const current = await loadSources({
    readSaved: async () => {
      throw new Error("disk unreadable");
    },
    save: async () => {},
    fetchText: async () => JSON.stringify(revision2List),
  });

  const summary = summarizeSourceFallback({ current, refreshAttempted: true });
  assert.equal(summary.origin, "updated");
  assert.equal(summary.revision, 2);
  assert.equal(summary.refreshTransition.kind, "initial");
  assert.equal(
    summary.refreshTransition.summary,
    "No later refresh was compared. Revision 2 is active.",
  );

  const view = sourceFallbackReviewView({ current, refreshAttempted: true });
  const html = renderNodes(view.body);
  assert.match(html, /Active source list updated \(revision 2\)/);
  assert.match(html, /No later refresh was compared\. Revision 2 is active\./);
  assert.doesNotMatch(html, /confirmed the built-in list/);
  assert.match(
    view.announcement,
    /Active source list: source list \(revision 2\)/,
  );
  assert.doesNotMatch(view.announcement, /Update failed/);
});

test("omitted refresh status after unreadable saved state stays unknown", async () => {
  for (const [list, label] of [
    [BUILT_IN_SOURCES, "built-in list"],
    [revision2List, "source list"],
  ]) {
    const current = await loadSources({
      readSaved: async () => {
        throw new Error("disk unreadable");
      },
      save: async () => {},
      fetchText: async () => JSON.stringify(list),
    });

    const summary = summarizeSourceFallback({ current });
    assert.equal(summary.refreshAttempted, null);
    assert.equal(summary.refreshTransition.kind, "unknown");
    assert.match(
      summary.refreshTransition.summary,
      /Refresh status is unknown/,
    );
    assert.match(
      summary.refreshTransition.summary,
      new RegExp(`Revision ${list.revision}`),
    );

    const view = sourceFallbackReviewView({ current });
    assert.match(
      view.announcement,
      /Saved source list could not be read; Refresh status is unknown/,
    );
    assert.match(
      view.announcement,
      new RegExp(`${label} \\(revision ${list.revision}\\)`),
    );
    assert.match(renderNodes(view.body), /Refresh status is unknown/);
  }
});

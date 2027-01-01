import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  SEARCH_PICKER_BACK_ACTION,
  createSearchPickerActionLoop,
} from "../packages/picker/src/search-picker-action-loop.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const QUERY = "site check";
const SHARED_NAME = "Site Check";

const oldRow = {
  id: "skill-old",
  kind: "skill",
  name: SHARED_NAME,
  description: "Version 1.0.0",
  provider: "Alpha Org",
  sources: ["local"],
  trust: "Old trust label",
  scores: [{ source: "local", label: "Stars", value: 11 }],
};

const newRow = {
  id: "skill-new",
  kind: "skill",
  name: SHARED_NAME,
  description: "Version 2.0.0",
  provider: "Beta Org",
  sources: ["local", "catalog"],
  trust: "New verified trust",
  scores: [{ source: "catalog", label: "Stars", value: 98 }],
};

const firstSkipped = [
  { source: "catalog", reason: "timeout", message: "Timed out" },
];

const retryPartialSkipped = [
  { source: "mirror", reason: "offline", message: "Offline" },
];

const retryOfflineSkipped = [
  { source: "mirror", reason: "offline", message: "Offline" },
];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(rows, skipped, respondingSources) {
  const state = searchStateFrom(QUERY, rows, skipped, respondingSources);
  return {
    text: QUERY,
    rows,
    skipped,
    state,
    view: searchView(state),
    skillsById: new Map(rows.map((row) => [row.id, { id: row.id }])),
    beltsById: new Map(),
  };
}

function makeResolved(row, tokens) {
  return {
    ok: true,
    value: {
      name: row.name,
      description: row.description,
      items: [
        {
          id: row.id,
          kind: "skill",
          name: row.name,
          description: row.description,
          provider: row.provider,
          trust: row.trust,
          tokens,
        },
      ],
    },
  };
}

function makeScorePreview(tokens) {
  return {
    score: calculateLoadScore({
      items: [{ kind: "skill", tokens, loaded: true }],
      totalContext: 10000,
    }),
    estimate: false,
    personPresent: true,
  };
}

async function runRaceScenario({ secondState, oldPreviewOutcome }) {
  const oldPreview = deferred();
  const oldScore = makeScorePreview(6200);
  const newScore = makeScorePreview(120);
  const snapshots = [
    makeSnapshot([oldRow], firstSkipped, 1),
    secondState === "offline"
      ? makeSnapshot([newRow], retryOfflineSkipped, 0)
      : makeSnapshot([newRow], retryPartialSkipped, 2),
  ];

  let searchCalls = 0;
  let previewCalls = 0;
  const loop = createSearchPickerActionLoop({
    search: async (text) => {
      assert.equal(text, QUERY);
      const next = snapshots[searchCalls];
      assert.ok(next !== undefined, "unexpected extra search call");
      searchCalls += 1;
      return next;
    },
    resolveItems: async (target) => {
      assert.equal(target.kind, "items");
      if (target.ids[0] === oldRow.id) {
        return makeResolved(oldRow, 6200);
      }
      assert.equal(target.ids[0], newRow.id);
      return makeResolved(newRow, 120);
    },
    previewScore: async (request) => {
      previewCalls += 1;
      if (request.items[0].id === oldRow.id) {
        return oldPreview.promise;
      }
      assert.equal(request.items[0].id, newRow.id);
      return newScore;
    },
  });

  // First search: catalog is skipped due to timeout.
  await loop.actions.search({ text: [QUERY] });
  const firstHtml = renderNodes(loop.currentView().body);
  assert.match(firstHtml, /Partial results/);
  assert.match(firstHtml, /catalog: Timed out/);
  assert.match(firstHtml, /Alpha Org/);
  assert.match(firstHtml, /Old trust label/);
  assert.match(firstHtml, /local: Stars 11/);
  assert.match(firstHtml, /Version 1\.0\.0/);

  // Start score preview for old result, but keep it pending.
  const oldPickPromise = loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [oldRow.id],
  });

  // Repeat search for the same words: catalog has returned, mirror is offline.
  await loop.actions.search({ text: [QUERY] });
  const secondHtml = renderNodes(loop.currentView().body);
  assert.match(secondHtml, /Site Check/);
  assert.match(secondHtml, /Beta Org/);
  assert.match(secondHtml, /New verified trust/);
  assert.match(secondHtml, /catalog: Stars 98/);
  assert.match(secondHtml, /Version 2\.0\.0/);
  assert.match(secondHtml, /mirror: Offline/);
  assert.doesNotMatch(secondHtml, /catalog: Timed out/);
  assert.doesNotMatch(secondHtml, /Alpha Org/);
  assert.doesNotMatch(secondHtml, /Old trust label/);
  assert.doesNotMatch(secondHtml, /local: Stars 11/);
  assert.doesNotMatch(secondHtml, /Version 1\.0\.0/);
  if (secondState === "offline") {
    assert.match(secondHtml, /You are offline/);
  } else {
    assert.match(secondHtml, /Partial results/);
  }

  // Resolve the new selection preview first.
  const newPickUpdate = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [newRow.id],
  });
  const expectedPreviewAnnouncement = newPickUpdate.announcement;
  const expectedPreviewScore = newScore.score.display;
  const stalePreviewScore = oldScore.score.display;

  assert.notEqual(
    expectedPreviewScore,
    stalePreviewScore,
    "synthetic old and new scores must differ",
  );
  assert.match(newPickUpdate.main, /Beta Org/);
  assert.match(newPickUpdate.main, /New verified trust/);
  assert.match(newPickUpdate.main, /Version 2\.0\.0/);
  assert.ok(newPickUpdate.main.includes(expectedPreviewScore));

  // Now finish the delayed old preview (either success or error).
  if (oldPreviewOutcome === "success") {
    oldPreview.resolve(oldScore);
  } else {
    oldPreview.reject(new Error("stale preview failed"));
  }
  const lateUpdate = await oldPickPromise;

  // Inspect late update, full rendered page, and announcement.
  assert.equal(lateUpdate.announcement, expectedPreviewAnnouncement);
  assert.equal(loop.currentView().announcement, expectedPreviewAnnouncement);
  const pageHtml = await loop.page();
  for (const html of [lateUpdate.main, pageHtml]) {
    assert.match(html, /Site Check/);
    assert.match(html, /Beta Org/);
    assert.match(html, /New verified trust/);
    assert.match(html, /Version 2\.0\.0/);
    assert.ok(html.includes(expectedPreviewScore));
    assert.doesNotMatch(html, /Alpha Org/);
    assert.doesNotMatch(html, /Old trust label/);
    assert.doesNotMatch(html, /Version 1\.0\.0/);
    assert.doesNotMatch(html, /Could not calculate load score preview/);
    assert.doesNotMatch(html, /stale preview failed/);
    assert.doesNotMatch(html, new RegExp(`: ${stalePreviewScore}\\b`));
  }

  // Trigger Back action and verify latest results, source status, and selection.
  const backUpdate = await loop.actions[SEARCH_PICKER_BACK_ACTION]({
    action: [SEARCH_PICKER_BACK_ACTION],
  });
  const backPageHtml = await loop.page();
  for (const html of [backUpdate.main, backPageHtml]) {
    assert.match(html, /value="site check"/);
    assert.match(html, /Site Check/);
    assert.match(html, /Beta Org/);
    assert.match(html, /New verified trust/);
    assert.match(html, /catalog: Stars 98/);
    assert.match(html, /Version 2\.0\.0/);
    assert.match(html, /mirror: Offline/);
    assert.match(html, /value="skill-new"[^>]*checked/);
    assert.doesNotMatch(html, /value="skill-old"/);
    assert.doesNotMatch(html, /catalog: Timed out/);
    assert.doesNotMatch(html, /Alpha Org/);
    assert.doesNotMatch(html, /Old trust label/);
    assert.doesNotMatch(html, /local: Stars 11/);
    assert.doesNotMatch(html, /Version 1\.0\.0/);
    assert.doesNotMatch(html, /Could not calculate load score preview/);
    assert.doesNotMatch(html, /stale preview failed/);
  }

  if (secondState === "offline") {
    assert.match(backUpdate.main, /You are offline/);
    assert.equal(
      backUpdate.announcement,
      "Offline. 1 result, 1 skipped source.",
    );
  } else {
    assert.match(backUpdate.main, /Partial results/);
    assert.equal(backUpdate.announcement, "1 result, 1 skipped source.");
  }
  assert.equal(loop.currentView().announcement, backUpdate.announcement);
  assert.equal(searchCalls, 2);
  assert.equal(previewCalls, 2);
}

test("late successful old preview does not overwrite new partial+offline search selection", async () => {
  await runRaceScenario({
    secondState: "partial",
    oldPreviewOutcome: "success",
  });
});

test("late failed old preview does not overwrite new partial+offline search selection", async () => {
  await runRaceScenario({
    secondState: "partial",
    oldPreviewOutcome: "error",
  });
});

test("late successful old preview does not overwrite new offline search selection", async () => {
  await runRaceScenario({
    secondState: "offline",
    oldPreviewOutcome: "success",
  });
});

test("late failed old preview does not overwrite new offline search selection", async () => {
  await runRaceScenario({
    secondState: "offline",
    oldPreviewOutcome: "error",
  });
});

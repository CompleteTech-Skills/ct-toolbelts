import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  SEARCH_PICKER_BACK_ACTION,
  createSearchPickerActionLoop,
} from "../packages/picker/src/search-picker-action-loop.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const partialSkill = {
  id: "skill-partial",
  kind: "skill",
  name: "Partial Checker",
  description: "Checks partial results.",
  provider: "Partial Org",
  sources: ["local"],
  trust: "Local",
  scores: [{ source: "local", label: "Stars", value: 42 }],
};

const offlineSkill = {
  id: "skill-offline",
  kind: "skill",
  name: "Saved Checker",
  description: "Available offline.",
  provider: "Saved Org",
  sources: ["saved"],
  trust: "Local",
  scores: [{ source: "saved", label: "Stars", value: 7 }],
};

const retrySkill = {
  id: "skill-retry",
  kind: "skill",
  name: "Retry Checker",
  description: "Returned on clean retry.",
  provider: "Retry Org",
  sources: ["catalog"],
  trust: "Verified",
  scores: [{ source: "catalog", label: "Stars", value: 99 }],
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSnapshot(text, rows, skipped, respondingSources) {
  const state = searchStateFrom(text, rows, skipped, respondingSources);
  return {
    text,
    rows,
    skipped,
    state,
    view: searchView(state),
    skillsById: new Map(
      rows
        .filter((row) => row.kind !== "belt")
        .map((row) => [row.id, { id: row.id }]),
    ),
    beltsById: new Map(
      rows
        .filter((row) => row.kind === "belt")
        .map((row) => [row.id, { id: row.id }]),
    ),
  };
}

function makeResolved(row) {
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
          tokens: 120,
        },
      ],
    },
  };
}

function makePreviewScore() {
  return {
    score: calculateLoadScore({
      items: [{ kind: "skill", tokens: 120, loaded: true }],
      totalContext: 10000,
    }),
    estimate: false,
    personPresent: true,
  };
}

function assertUpdateMatchesCurrent(loop, update) {
  const expected = renderUpdate(loop.currentView());
  assert.equal(update.main, expected.main);
  assert.equal(update.announcement, expected.announcement);
}

test("superseded search rejections return current partial results and active preview, then clean retry", async () => {
  const pending = new Map([
    ["first-search", deferred()],
    ["second-search", deferred()],
    ["third-partial", deferred()],
    ["failed-retry", deferred()],
    ["clean-retry", deferred()],
  ]);
  const rowsById = new Map([
    [partialSkill.id, partialSkill],
    [retrySkill.id, retrySkill],
  ]);

  const loop = createSearchPickerActionLoop({
    search: (text) => {
      const slot = pending.get(text);
      assert.ok(slot !== undefined, `unexpected query: ${text}`);
      return slot.promise;
    },
    resolveItems: async (target) => {
      assert.equal(target.kind, "items");
      const row = rowsById.get(target.ids[0]);
      assert.ok(row !== undefined);
      return makeResolved(row);
    },
    previewScore: async () => makePreviewScore(),
  });

  // Issue three deferred searches in sequence.
  const firstPromise = loop.actions.search({ text: ["first-search"] });
  const secondPromise = loop.actions.search({ text: ["second-search"] });
  const thirdPromise = loop.actions.search({ text: ["third-partial"] });

  assert.equal(loop.currentSnapshot(), null);
  assert.match(
    renderNodes(loop.currentView().body),
    /Searching for third-partial/,
  );

  // Resolve the third search with partial results.
  const partialSnapshot = makeSnapshot(
    "third-partial",
    [partialSkill],
    [{ source: "catalog-alpha", reason: "timeout", message: "timed out" }],
    1,
  );
  pending.get("third-partial").resolve(partialSnapshot);
  const thirdUpdate = await thirdPromise;

  assertUpdateMatchesCurrent(loop, thirdUpdate);
  assert.equal(loop.currentSnapshot(), partialSnapshot);
  assert.match(thirdUpdate.main, /Partial results/);
  assert.match(thirdUpdate.main, /catalog-alpha: Timed out/);
  assert.match(thirdUpdate.main, /Partial Checker/);
  assert.match(thirdUpdate.main, /value="third-partial"/);
  assert.equal(thirdUpdate.announcement, "1 result, 1 skipped source.");

  // Reject the second search out of order while partial results are visible.
  pending.get("second-search").reject(new Error("second boom"));
  const secondUpdate = await secondPromise;

  assertUpdateMatchesCurrent(loop, secondUpdate);
  assert.equal(loop.currentSnapshot(), partialSnapshot);
  assert.equal(secondUpdate.main, thirdUpdate.main);
  assert.equal(secondUpdate.announcement, thirdUpdate.announcement);
  assert.doesNotMatch(secondUpdate.main, /Searching for second-search/);
  assert.doesNotMatch(secondUpdate.main, /second boom/);

  // Activate a score preview for the partial result row.
  const previewUpdate = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [partialSkill.id],
  });
  assertUpdateMatchesCurrent(loop, previewUpdate);
  assert.match(previewUpdate.main, /Load score/);
  assert.match(previewUpdate.main, /Partial Checker/);
  assert.doesNotMatch(previewUpdate.main, /name="action" value="load-items"/);

  // Reject the first search out of order while the score preview is active.
  pending.get("first-search").reject(new Error("first boom"));
  const firstUpdate = await firstPromise;

  assertUpdateMatchesCurrent(loop, firstUpdate);
  assert.equal(loop.currentSnapshot(), partialSnapshot);
  assert.equal(firstUpdate.main, previewUpdate.main);
  assert.equal(firstUpdate.announcement, previewUpdate.announcement);
  assert.doesNotMatch(firstUpdate.main, /Searching for first-search/);
  assert.doesNotMatch(firstUpdate.main, /first boom/);

  // Back navigation returns to the partial results with selection and skipped source.
  const backUpdate = await loop.actions[SEARCH_PICKER_BACK_ACTION]({
    action: [SEARCH_PICKER_BACK_ACTION],
  });
  assertUpdateMatchesCurrent(loop, backUpdate);
  assert.equal(loop.currentSnapshot(), partialSnapshot);
  assert.match(backUpdate.main, /value="third-partial"/);
  assert.match(backUpdate.main, /Partial results/);
  assert.match(backUpdate.main, /catalog-alpha: Timed out/);
  assert.match(backUpdate.main, /value="skill-partial"[^>]*checked/);
  assert.equal(backUpdate.announcement, "1 result, 1 skipped source.");

  // A failed replacement search must leave no selectable snapshot from the previous query.
  const failedRetryPromise = loop.actions.search({ text: ["failed-retry"] });
  assert.equal(loop.currentSnapshot(), null);
  pending.get("failed-retry").reject(new Error("replacement exploded"));
  const failedRetryUpdate = await failedRetryPromise;

  assertUpdateMatchesCurrent(loop, failedRetryUpdate);
  assert.equal(loop.currentSnapshot(), null);
  assert.match(failedRetryUpdate.main, /value="failed-retry"/);
  assert.match(failedRetryUpdate.main, /replacement exploded/);
  assert.equal(
    failedRetryUpdate.announcement,
    "Search failed: replacement exploded",
  );
  assert.doesNotMatch(failedRetryUpdate.main, /Partial Checker/);

  // Attempting to select from the previous query must be refused.
  const refusedPick = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [partialSkill.id],
  });
  assertUpdateMatchesCurrent(loop, refusedPick);
  assert.equal(loop.currentSnapshot(), null);
  assert.match(refusedPick.main, /Search before choosing a result\./);

  // Clean retry succeeds and restores consistency.
  const retryPromise = loop.actions.search({ text: ["clean-retry"] });
  const retrySnapshot = makeSnapshot("clean-retry", [retrySkill], [], 1);
  pending.get("clean-retry").resolve(retrySnapshot);
  const retryUpdate = await retryPromise;

  assertUpdateMatchesCurrent(loop, retryUpdate);
  assert.equal(loop.currentSnapshot(), retrySnapshot);
  assert.match(retryUpdate.main, /value="clean-retry"/);
  assert.match(retryUpdate.main, /Retry Checker/);
  assert.doesNotMatch(retryUpdate.main, /replacement exploded/);
  assert.equal(retryUpdate.announcement, "1 result, 0 skipped sources.");
});

test("superseded search rejections preserve offline results, active preview, and back navigation", async () => {
  const pending = new Map([
    ["offline-one", deferred()],
    ["offline-two", deferred()],
    ["offline-three", deferred()],
  ]);

  const loop = createSearchPickerActionLoop({
    search: (text) => {
      const slot = pending.get(text);
      assert.ok(slot !== undefined, `unexpected query: ${text}`);
      return slot.promise;
    },
    resolveItems: async () => makeResolved(offlineSkill),
    previewScore: async () => makePreviewScore(),
  });

  const p1 = loop.actions.search({ text: ["offline-one"] });
  const p2 = loop.actions.search({ text: ["offline-two"] });
  const p3 = loop.actions.search({ text: ["offline-three"] });

  const offlineSnapshot = makeSnapshot(
    "offline-three",
    [offlineSkill],
    [{ source: "skills.sh", reason: "offline", message: "offline" }],
    0,
  );
  pending.get("offline-three").resolve(offlineSnapshot);
  const u3 = await p3;

  assertUpdateMatchesCurrent(loop, u3);
  assert.match(u3.main, /You are offline/);
  assert.match(u3.main, /skills\.sh: Offline/);
  assert.equal(u3.announcement, "Offline. 1 result, 1 skipped source.");

  const previewUpdate = await loop.actions["pick-items"]({
    action: ["pick-items"],
    item: [offlineSkill.id],
  });
  assert.match(previewUpdate.main, /Load score/);

  // Reject search 1 first, then search 2.
  pending.get("offline-one").reject(new Error("one failed"));
  const u1 = await p1;
  pending.get("offline-two").reject(new Error("two failed"));
  const u2 = await p2;

  for (const stale of [u1, u2]) {
    assertUpdateMatchesCurrent(loop, stale);
    assert.equal(loop.currentSnapshot(), offlineSnapshot);
    assert.equal(stale.main, previewUpdate.main);
    assert.equal(stale.announcement, previewUpdate.announcement);
    assert.doesNotMatch(stale.main, /Searching for offline-one/);
    assert.doesNotMatch(stale.main, /Searching for offline-two/);
    assert.doesNotMatch(stale.main, /one failed|two failed/);
  }

  const backUpdate = await loop.actions[SEARCH_PICKER_BACK_ACTION]({
    action: [SEARCH_PICKER_BACK_ACTION],
  });
  assertUpdateMatchesCurrent(loop, backUpdate);
  assert.match(backUpdate.main, /value="offline-three"/);
  assert.match(backUpdate.main, /You are offline/);
  assert.match(backUpdate.main, /skills\.sh: Offline/);
  assert.match(backUpdate.main, /value="skill-offline"[^>]*checked/);
  assert.equal(backUpdate.announcement, "Offline. 1 result, 1 skipped source.");
});

test("genuine current error stays visible when earlier deferred searches reject out of order", async () => {
  const pending = new Map([
    ["err-one", deferred()],
    ["err-two", deferred()],
    ["err-three", deferred()],
    ["err-retry", deferred()],
  ]);

  const loop = createSearchPickerActionLoop({
    search: (text) => pending.get(text).promise,
    resolveItems: async () => makeResolved(retrySkill),
    previewScore: async () => makePreviewScore(),
  });

  const p1 = loop.actions.search({ text: ["err-one"] });
  const p2 = loop.actions.search({ text: ["err-two"] });
  const p3 = loop.actions.search({ text: ["err-three"] });

  pending.get("err-three").reject(new Error("current failure"));
  const u3 = await p3;
  assertUpdateMatchesCurrent(loop, u3);
  assert.equal(loop.currentSnapshot(), null);
  assert.match(u3.main, /value="err-three"/);
  assert.match(u3.main, /current failure/);
  assert.equal(u3.announcement, "Search failed: current failure");

  pending.get("err-two").reject(new Error("stale two"));
  const u2 = await p2;
  pending.get("err-one").reject(new Error("stale one"));
  const u1 = await p1;

  for (const stale of [u2, u1]) {
    assertUpdateMatchesCurrent(loop, stale);
    assert.equal(loop.currentSnapshot(), null);
    assert.equal(stale.main, u3.main);
    assert.equal(stale.announcement, u3.announcement);
    assert.doesNotMatch(stale.main, /stale one|stale two/);
    assert.doesNotMatch(
      stale.main,
      /Searching for err-one|Searching for err-two/,
    );
  }

  const backUpdate = await loop.actions[SEARCH_PICKER_BACK_ACTION]({
    action: [SEARCH_PICKER_BACK_ACTION],
  });
  assertUpdateMatchesCurrent(loop, backUpdate);
  assert.equal(backUpdate.main, u3.main);

  const retryPromise = loop.actions.search({ text: ["err-retry"] });
  const retrySnapshot = makeSnapshot("err-retry", [retrySkill], [], 1);
  pending.get("err-retry").resolve(retrySnapshot);
  const retryUpdate = await retryPromise;

  assertUpdateMatchesCurrent(loop, retryUpdate);
  assert.equal(loop.currentSnapshot(), retrySnapshot);
  assert.match(retryUpdate.main, /value="err-retry"/);
  assert.match(retryUpdate.main, /Retry Checker/);
});

test("mismatched and invalid replacement searches clear previous snapshot", async () => {
  const loop = createSearchPickerActionLoop({
    search: async (text) => {
      if (text === "mismatch") {
        return makeSnapshot("other-query", [partialSkill], [], 1);
      }
      return makeSnapshot(text, [retrySkill], [], 1);
    },
    resolveItems: async () => makeResolved(retrySkill),
    previewScore: async () => makePreviewScore(),
  });

  await loop.actions.search({ text: ["initial"] });
  assert.ok(loop.currentSnapshot() !== null);

  const mismatchUpdate = await loop.actions.search({ text: ["mismatch"] });
  assertUpdateMatchesCurrent(loop, mismatchUpdate);
  assert.equal(loop.currentSnapshot(), null);
  assert.match(mismatchUpdate.main, /value="mismatch"/);
  assert.match(
    mismatchUpdate.main,
    /Search returned results for a different query\./,
  );

  await loop.actions.search({ text: ["second-valid"] });
  assert.ok(loop.currentSnapshot() !== null);

  const invalidUpdate = await loop.actions.search({ text: ["   "] });
  assertUpdateMatchesCurrent(loop, invalidUpdate);
  assert.equal(loop.currentSnapshot(), null);
  assert.match(
    invalidUpdate.main,
    /Enter a search term of 1 to 200 characters\./,
  );
});

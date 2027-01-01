import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  createUnloadRefreshCoordinator,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/unload-refresh-ordering.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  reviewUnloadReclaimedSpace,
  withUnloadReclaimedSpaceReview,
} from "../packages/picker/src/unload-reclaimed-space-review.ts";

const first = { id: "first", kind: "skill", name: "First", tokens: 900 };
const second = { id: "second", kind: "tool", name: "Second", tokens: 700 };
const changing = {
  id: "changing",
  kind: "skill",
  name: "Changing",
  tokens: 300,
};

function snapshot(loaded, staying = []) {
  const contextItems = [...loaded, ...staying];
  const score = calculateLoadScore({
    totalContext: 10_000,
    items: contextItems.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: loaded.some((row) => row.id === item.id),
      inContext: true,
    })),
  });
  return {
    loaded,
    staying,
    contextItems,
    warning: describeScore(score, { personPresent: true, estimate: true }),
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function viewIds(view) {
  return [
    ...renderNodes(view.body).matchAll(/name="item" value="([^\"]+)"/g),
  ].map((match) => match[1]);
}

for (const staleTiming of ["before", "after"]) {
  test(`a stale refresh resolving ${staleTiming} the second confirmation cannot replace either unload`, async () => {
    const initial = snapshot([first, second, changing]);
    const afterFirst = snapshot(
      [second, { ...changing, tokens: 700 }],
      [first],
    );
    const beforeSecond = afterFirst;
    const afterSecond = snapshot([{ ...changing, tokens: 1_100 }], [first]);
    const reads = Array.from({ length: 5 }, deferred);
    const readStarted = Array.from({ length: 5 }, deferred);
    const unloadSecond = deferred();
    const secondStarted = deferred();
    const published = [];
    const unloadCalls = [];
    let readIndex = 0;
    const coordinator = createUnloadRefreshCoordinator(
      {
        read() {
          const index = readIndex++;
          readStarted[index].resolve();
          return reads[index].promise;
        },
        async unload(id) {
          unloadCalls.push(id);
          if (id === second.id) {
            secondStarted.resolve();
            await unloadSecond.promise;
          }
          return { ok: true };
        },
      },
      { title: "Loaded items", body: [], announcement: "Initial" },
      (view) => published.push(view),
    );

    const staleRefresh = coordinator.handle({
      action: [REFRESH_LOADED_ITEMS_ACTION],
    });
    await readStarted[0].promise;
    const firstUnload = coordinator.handle({ item: [first.id] });
    const secondUnload = coordinator.handle({ item: [second.id] });

    await readStarted[1].promise;
    reads[1].resolve(initial);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unloadCalls, [first.id]);
    reads[2].resolve(afterFirst);
    await readStarted[3].promise;
    reads[3].resolve(beforeSecond);
    await secondStarted.promise;

    if (staleTiming === "before") reads[0].resolve(initial);
    unloadSecond.resolve();
    await readStarted[4].promise;
    reads[4].resolve(afterSecond);
    if (staleTiming === "after") reads[0].resolve(initial);

    const [firstView, secondView] = await Promise.all([
      firstUnload,
      secondUnload,
    ]);
    await staleRefresh;
    assert.equal(firstView, secondView);
    assert.deepEqual(unloadCalls, [first.id, second.id]);
    assert.deepEqual(published, [secondView]);

    const firstReview = reviewUnloadReclaimedSpace({
      before: initial,
      refreshed: afterFirst,
      requestedId: first.id,
      unloadAccepted: true,
    });
    const secondReview = reviewUnloadReclaimedSpace({
      before: beforeSecond,
      refreshed: afterSecond,
      requestedId: second.id,
      unloadAccepted: true,
    });
    assert.equal(firstReview.requestedStatus, "still in context");
    assert.equal(firstReview.netReclaimedTokens, 0);
    assert.equal(firstReview.otherChange, 400);
    assert.equal(firstReview.beforeScore, initial.warning.score);
    assert.equal(firstReview.refreshedScore, afterFirst.warning.score);
    assert.equal(secondReview.requestedStatus, "disappeared");
    assert.equal(secondReview.netReclaimedTokens, 700);
    assert.equal(secondReview.requestedChange, -700);
    assert.equal(secondReview.otherChange, 400);
    assert.equal(secondReview.beforeScore, beforeSecond.warning.score);
    assert.equal(secondReview.refreshedScore, afterSecond.warning.score);

    const firstReviewed = withUnloadReclaimedSpaceReview(
      firstView,
      firstReview,
    );
    const reviewed = withUnloadReclaimedSpaceReview(secondView, secondReview);
    const html = renderNodes(reviewed.body);
    assert.match(firstReviewed.announcement, /reclaimed no space/i);
    assert.match(firstReviewed.announcement, /First/);
    assert.deepEqual(viewIds(reviewed), [changing.id]);
    assert.match(html, /Changing — about 1100 tokens/);
    assert.match(html, /First — about 900 tokens/);
    assert.ok(html.indexOf("skill: Changing") < html.indexOf("skill: First"));
    assert.ok(html.includes(afterSecond.warning.score));
    assert.match(reviewed.announcement, /First unloaded\./);
    assert.match(reviewed.announcement, /Second unloaded\./);
    assert.match(reviewed.announcement, new RegExp(afterSecond.warning.score));
    assert.match(reviewed.announcement, /reclaimed about 700 tokens/i);
    assert.doesNotMatch(html, /Initial|stale/i);
  });
}

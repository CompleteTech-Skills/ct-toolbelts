import assert from "node:assert/strict";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { explainSaveQuestionFirstEligibleRound } from "../packages/core/src/save-question-first-eligible-round.ts";
import { explainSaveQuestionRound } from "../packages/core/src/save-question-round-explanation.ts";
import {
  addedItems,
  compareItems,
  completedRoundPrefix,
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const ALPHA = Object.freeze({ kind: "skill", id: "skill:alpha" });
const BETA = Object.freeze({ kind: "tool", id: "tool:example/beta" });
const AUTO = Object.freeze({ kind: "skill", id: "skill:auto" });
const BELT_MEMBER = Object.freeze({
  kind: "skill",
  id: "skill:belt-member",
});
const GAMMA = Object.freeze({ kind: "tool", id: "tool:example/gamma" });

const BELT_ITEMS = Object.freeze([BELT_MEMBER]);
const T1 = "2026-12-30T12:01:00.000Z";
const BOUNDARY_TIME = "2026-12-30T12:02:00.000Z";
const T4 = "2026-12-30T12:04:00.000Z";

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

function recorded(type, round, time, extra = {}) {
  return Object.freeze({ type, time, round, ...extra });
}

function inMemoryCacheFile() {
  let content;
  let lock = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
    snapshot() {
      return content;
    },
  };
}

function applyDocumentedExclusions(entries, beltItems) {
  const excluded = new Set(beltItems.map(itemKey));
  return entries
    .filter(
      (entry) =>
        entry.cause === "user" &&
        (entry.item.kind === "skill" || entry.item.kind === "tool") &&
        !excluded.has(itemKey(entry.item)),
    )
    .map((entry) => ({ kind: entry.item.kind, id: entry.item.id }))
    .sort(compareItems);
}

function buildEventsThroughUnfinishedRoundThree() {
  return [
    recorded("load", 1, T1, { item: ALPHA, cause: "user" }),
    recorded("load", 1, T1, { item: AUTO, cause: "user" }),
    recorded("unload", 1, T1, { item: AUTO }),
    recorded("load", 1, T1, { item: AUTO, cause: "automatic" }),
    recorded("round-end", 1, T1),
    recorded("load", 2, BOUNDARY_TIME, { item: BETA, cause: "user" }),
    recorded("load", 2, BOUNDARY_TIME, { item: BELT_MEMBER, cause: "user" }),
    recorded("round-end", 2, BOUNDARY_TIME),
    // Immediately after the round 2 boundary at the exact same timestamp.
    recorded("unload", 3, BOUNDARY_TIME, { item: BETA }),
    recorded("load", 3, BOUNDARY_TIME, { item: GAMMA, cause: "user" }),
  ];
}

function withClosedRoundThree(events) {
  return [...events, recorded("round-end", 3, BOUNDARY_TIME)];
}

function withReturnToOriginalSetInDifferentOrder(closedRoundThree) {
  return [
    ...closedRoundThree,
    recorded("unload", 4, T4, { item: ALPHA }),
    recorded("unload", 4, T4, { item: GAMMA }),
    recorded("load", 4, T4, { item: BETA, cause: "user" }),
    recorded("load", 4, T4, { item: ALPHA, cause: "user" }),
    recorded("round-end", 4, T4),
  ];
}

test("reconciles round 2 closing with round 3 opening and excludes automatic reload and belt member", async () => {
  const events = buildEventsThroughUnfinishedRoundThree();
  const prefix = completedRoundPrefix(events);

  assert.equal(prefix.length, 8);
  assert.deepEqual(prefix, events.slice(0, 8));
  assert.equal(prefix.at(-1)?.type, "round-end");
  assert.equal(prefix.at(-1)?.round, 2);

  const round2 = replayRoundOpeningState(events, 2);
  const round3 = replayRoundOpeningState(events, 3);

  assert.equal(round2.completed, true);
  assert.equal(round3.completed, false);
  assert.deepEqual(round2.closing, round3.opening);
  assert.deepEqual(
    round3.opening.map((entry) => ({
      item: entry.item,
      eventPosition: entry.eventPosition,
      cause: entry.cause,
    })),
    [
      { item: ALPHA, eventPosition: 0, cause: "user" },
      { item: AUTO, eventPosition: 3, cause: "automatic" },
      { item: BETA, eventPosition: 5, cause: "user" },
      { item: BELT_MEMBER, eventPosition: 6, cause: "user" },
    ],
  );
  assert.deepEqual(
    round3.added.map((entry) => ({
      item: entry.item,
      eventPosition: entry.eventPosition,
      cause: entry.cause,
    })),
    [{ item: GAMMA, eventPosition: 9, cause: "user" }],
  );

  const eligibleFromOpening = applyDocumentedExclusions(
    round3.opening,
    BELT_ITEMS,
  );
  const eligibleFromPrefix = addedItems(prefix, BELT_ITEMS);

  assert.deepEqual(eligibleFromPrefix, eligibleFromOpening);
  assert.deepEqual(eligibleFromPrefix, [ALPHA, BETA]);

  // Live unfinished events already reflect the same-timestamp unload and replacement.
  assert.deepEqual(addedItems(events, BELT_ITEMS), [ALPHA, GAMMA]);

  // First eligible round and round explanation both operate on the completed prefix.
  assert.deepEqual(
    explainSaveQuestionFirstEligibleRound({ events, beltItems: BELT_ITEMS }),
    {
      items: [ALPHA, BETA],
      afterRounds: 2,
      completedRounds: 2,
      firstEligibleRound: 2,
      latestUninterruptedRunStartRound: 2,
    },
  );

  const memory = openSaveMemory(inMemoryCacheFile());
  const explanation = await explainSaveQuestionRound({
    memory,
    project: "project-reconcile",
    events,
    beltItems: BELT_ITEMS,
  });
  assert.equal(explanation.promptStatus, "not-recorded");
  assert.equal(explanation.completedRounds, 2);
  assert.deepEqual(explanation.decision, {
    ask: true,
    items: [ALPHA, BETA],
    reason: "ask",
  });
  assert.deepEqual(explanation.breakdown, {
    candidates: [ALPHA, BETA],
    automatic: [AUTO],
    belt: [BELT_MEMBER],
    unloaded: [],
  });
});

test("save memory tracks sets before and after closing round 3 and across an order-reversed return", async () => {
  const file = inMemoryCacheFile();
  const memory = openSaveMemory(file);
  const project = "project-turnover";

  const beforeClose = buildEventsThroughUnfinishedRoundThree();
  const round2Prefix = completedRoundPrefix(beforeClose);

  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: round2Prefix,
      beltItems: BELT_ITEMS,
    }),
    { ask: true, items: [ALPHA, BETA], reason: "ask" },
  );
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: beforeClose,
      beltItems: BELT_ITEMS,
    }),
    { ask: true, items: [ALPHA, GAMMA], reason: "ask" },
  );

  // Record the round 2 set in reverse order.
  assert.deepEqual(await memory.claimAsk(project, [BETA, ALPHA]), {
    claimed: true,
  });
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: round2Prefix,
      beltItems: BELT_ITEMS,
    }),
    { ask: false, items: [ALPHA, BETA], reason: "already-asked" },
  );
  // The replacement set in unfinished round 3 has not been asked yet.
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: beforeClose,
      beltItems: BELT_ITEMS,
    }),
    { ask: true, items: [ALPHA, GAMMA], reason: "ask" },
  );

  // Close round 3 at the exact same timestamp.
  const afterClose = withClosedRoundThree(beforeClose);
  const round3State = replayRoundOpeningState(afterClose, 3);
  assert.equal(round3State.completed, true);
  assert.deepEqual(
    addedItems(completedRoundPrefix(afterClose), BELT_ITEMS),
    applyDocumentedExclusions(round3State.closing, BELT_ITEMS),
  );
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: afterClose,
      beltItems: BELT_ITEMS,
    }),
    { ask: true, items: [ALPHA, GAMMA], reason: "ask" },
  );
  assert.deepEqual(await memory.claimAsk(project, [GAMMA, ALPHA]), {
    claimed: true,
  });
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: afterClose,
      beltItems: BELT_ITEMS,
    }),
    { ask: false, items: [ALPHA, GAMMA], reason: "already-asked" },
  );

  // Round 4 rebuilds the original {ALPHA, BETA} set in reverse load order.
  const returned = withReturnToOriginalSetInDifferentOrder(afterClose);
  assert.equal(setKey([BETA, ALPHA]), setKey([ALPHA, BETA]));
  assert.deepEqual(addedItems(returned, BELT_ITEMS), [ALPHA, BETA]);
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: returned,
      beltItems: BELT_ITEMS,
    }),
    { ask: false, items: [ALPHA, BETA], reason: "already-asked" },
  );
  assert.deepEqual(await memory.claimAsk(project, [ALPHA, BETA]), {
    claimed: false,
    reason: "already-asked",
  });
});

test("project opt-out suppresses asks before and after closing round 3 without affecting other projects", async () => {
  const file = inMemoryCacheFile();
  const memory = openSaveMemory(file);
  const optedOutProject = "project-opt-out";
  const otherProject = "project-other";

  const beforeClose = buildEventsThroughUnfinishedRoundThree();
  const round2Prefix = completedRoundPrefix(beforeClose);
  const afterClose = withClosedRoundThree(beforeClose);
  const returned = withReturnToOriginalSetInDifferentOrder(afterClose);

  await memory.optOut(optedOutProject);
  const snapshotAfterOptOut = file.snapshot();

  for (const [events, expectedItems] of [
    [round2Prefix, [ALPHA, BETA]],
    [beforeClose, [ALPHA, GAMMA]],
    [afterClose, [ALPHA, GAMMA]],
    [returned, [ALPHA, BETA]],
  ]) {
    assert.deepEqual(
      await memory.shouldAsk({
        project: optedOutProject,
        events,
        beltItems: BELT_ITEMS,
      }),
      { ask: false, items: expectedItems, reason: "opted-out" },
    );
  }

  assert.deepEqual(await memory.claimAsk(optedOutProject, [ALPHA, GAMMA]), {
    claimed: false,
    reason: "opted-out",
  });
  assert.equal(file.snapshot(), snapshotAfterOptOut);

  assert.deepEqual(
    await memory.shouldAsk({
      project: otherProject,
      events: afterClose,
      beltItems: BELT_ITEMS,
    }),
    { ask: true, items: [ALPHA, GAMMA], reason: "ask" },
  );
});

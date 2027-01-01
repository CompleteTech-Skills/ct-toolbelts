import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { explainSaveQuestionFirstEligibleRound } from "../packages/core/src/save-question-first-eligible-round.ts";
import {
  addedItems,
  completedRoundPrefix,
  openSaveMemory,
} from "../packages/core/src/save-question-timing.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const BELT_ITEM = { kind: "skill", id: "skill:belt-member" };
const ITEM_A = { kind: "skill", id: "skill:alpha" };
const ITEM_B = { kind: "tool", id: "tool:beta" };
const ITEM_C = { kind: "skill", id: "skill:gamma" };
const ITEM_D = { kind: "tool", id: "tool:delta" };
const BELT_ITEMS = [BELT_ITEM];

function eventFilesForPlatform() {
  const files = nodeEventFiles();
  if (process.platform !== "win32") return files;
  return {
    ...files,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

function fixedClock() {
  let step = 0;
  const start = Date.parse("2026-12-30T12:00:00.000Z");
  return () => new Date(start + step++ * 1000);
}

function createMemoryCacheFile() {
  let text = undefined;
  let queue = Promise.resolve();
  return {
    withLock(operation) {
      const task = queue.then(operation, operation);
      queue = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    snapshot() {
      return text;
    },
  };
}

async function createRoot(t, prefix) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function completedPrefixes(events) {
  const prefixes = [];
  for (let index = 0; index < events.length; index++) {
    if (events[index].type === "round-end") {
      prefixes.push(events.slice(0, index + 1));
    }
  }
  return prefixes;
}

test("once-per-set save timing survives reopening across an automatic load gap", async (t) => {
  const root = await createRoot(t, "save-auto-gap-");
  const eventsRoot = path.join(root, "events");
  const projectA = "project-alpha";
  const projectB = "project-beta";
  const store = createMemoryCacheFile();
  const clock = fixedClock();

  const session = await openSessionEvents({
    root: eventsRoot,
    sessionId: "automatic-gap-session",
    files: eventFilesForPlatform(),
    now: clock,
  });

  // Round 1: load belt member and two manual items.
  await session.record({ type: "load", item: BELT_ITEM, cause: "automatic" });
  await session.record({ type: "load", item: ITEM_A, cause: "user" });
  await session.record({ type: "load", item: ITEM_B, cause: "user" });
  await session.record({ type: "round-end" });

  // Round 2: complete second round with the same pair.
  await session.record({ type: "round-end" });

  const round2Events = session.list();
  const memory1 = openSaveMemory(store);
  const initialDecision = await memory1.shouldAsk({
    project: projectA,
    events: round2Events,
    beltItems: BELT_ITEMS,
  });
  assert.deepEqual(initialDecision, {
    ask: true,
    items: [ITEM_A, ITEM_B],
    reason: "ask",
  });

  await memory1.markAsked(projectA, initialDecision.items);
  assert.ok(typeof store.snapshot() === "string");

  // Reopen memory immediately and confirm the asked state persisted.
  const memory2 = openSaveMemory(store);
  assert.deepEqual(
    await memory2.shouldAsk({
      project: projectA,
      events: round2Events,
      beltItems: BELT_ITEMS,
    }),
    {
      ask: false,
      items: [ITEM_A, ITEM_B],
      reason: "already-asked",
    },
  );

  // Round 3: unload one member.
  await session.record({ type: "unload", item: ITEM_B });
  await session.record({ type: "round-end" });

  // Round 4: bring that member back automatically.
  await session.record({ type: "load", item: ITEM_B, cause: "automatic" });
  await session.record({ type: "round-end" });

  // Round 5: empty round with no load/unload events.
  await session.record({ type: "round-end" });

  // Round 6: manually re-add the same member so the original set reappears.
  await session.record({ type: "load", item: ITEM_B, cause: "user" });
  await session.record({ type: "round-end" });

  // Round 7: manually add a genuinely new member alongside the pair.
  await session.record({ type: "load", item: ITEM_C, cause: "user" });
  await session.record({ type: "round-end" });

  // Unfinished tail (no round-end): add another member after round 7.
  await session.record({ type: "load", item: ITEM_D, cause: "user" });

  // Reopen both session event log and save memory before checking prefixes.
  const reopenedSession = await openSessionEvents({
    root: eventsRoot,
    sessionId: "automatic-gap-session",
    files: eventFilesForPlatform(),
    now: clock,
  });
  const fullEvents = reopenedSession.list();
  const reopenedMemory = openSaveMemory(store);
  const prefixes = completedPrefixes(fullEvents);

  assert.equal(prefixes.length, 7);
  assert.deepEqual(completedRoundPrefix(fullEvents), prefixes[6]);
  assert.equal(fullEvents.length, prefixes[6].length + 1);

  const expectedRounds = [
    {
      round: 1,
      items: [ITEM_A, ITEM_B],
      decision: { ask: false, reason: "too-early" },
      firstEligibleRound: null,
      latestRunStart: null,
    },
    {
      round: 2,
      items: [ITEM_A, ITEM_B],
      decision: { ask: false, reason: "already-asked" },
      firstEligibleRound: 2,
      latestRunStart: 2,
    },
    {
      round: 3,
      items: [ITEM_A],
      decision: { ask: false, reason: "too-few" },
      firstEligibleRound: null,
      latestRunStart: null,
    },
    {
      round: 4,
      items: [ITEM_A],
      decision: { ask: false, reason: "too-few" },
      firstEligibleRound: null,
      latestRunStart: null,
    },
    {
      round: 5,
      items: [ITEM_A],
      decision: { ask: false, reason: "too-few" },
      firstEligibleRound: null,
      latestRunStart: null,
    },
    {
      round: 6,
      items: [ITEM_A, ITEM_B],
      decision: { ask: false, reason: "already-asked" },
      firstEligibleRound: 2,
      latestRunStart: 6,
    },
    {
      round: 7,
      items: [ITEM_A, ITEM_C, ITEM_B],
      decision: { ask: true, reason: "ask" },
      firstEligibleRound: 7,
      latestRunStart: 7,
    },
  ];

  for (const [index, expected] of expectedRounds.entries()) {
    const prefix = prefixes[index];
    const items = addedItems(prefix, BELT_ITEMS);
    const decision = await reopenedMemory.shouldAsk({
      project: projectA,
      events: prefix,
      beltItems: BELT_ITEMS,
    });
    const explanation = explainSaveQuestionFirstEligibleRound({
      events: prefix,
      beltItems: BELT_ITEMS,
    });

    assert.deepEqual(items, expected.items, `round ${expected.round} items`);
    assert.deepEqual(
      decision,
      { ...expected.decision, items: expected.items },
      `round ${expected.round} decision`,
    );
    assert.deepEqual(
      explanation,
      {
        items: expected.items,
        afterRounds: 2,
        completedRounds: expected.round,
        firstEligibleRound: expected.firstEligibleRound,
        latestUninterruptedRunStartRound: expected.latestRunStart,
      },
      `round ${expected.round} explanation`,
    );
  }

  // On the unfinished tail, the first-eligible helper ignores the unclosed event
  // while shouldAsk reflects live addedItems from the full event list.
  const tailExplanation = explainSaveQuestionFirstEligibleRound({
    events: fullEvents,
    beltItems: BELT_ITEMS,
  });
  assert.deepEqual(tailExplanation, {
    items: [ITEM_A, ITEM_C, ITEM_B],
    afterRounds: 2,
    completedRounds: 7,
    firstEligibleRound: 7,
    latestUninterruptedRunStartRound: 7,
  });
  assert.deepEqual(
    await reopenedMemory.shouldAsk({
      project: projectA,
      events: completedRoundPrefix(fullEvents),
      beltItems: BELT_ITEMS,
    }),
    {
      ask: true,
      items: [ITEM_A, ITEM_C, ITEM_B],
      reason: "ask",
    },
  );
  assert.deepEqual(addedItems(fullEvents, BELT_ITEMS), [
    ITEM_A,
    ITEM_C,
    ITEM_B,
    ITEM_D,
  ]);
  assert.deepEqual(
    await reopenedMemory.shouldAsk({
      project: projectA,
      events: fullEvents,
      beltItems: BELT_ITEMS,
    }),
    {
      ask: true,
      items: [ITEM_A, ITEM_C, ITEM_B, ITEM_D],
      reason: "ask",
    },
  );

  // Also test project opt-out surviving reopen without suppressing another project.
  await reopenedMemory.optOut(projectA);
  const afterOptOutMemory = openSaveMemory(store);

  assert.deepEqual(
    await afterOptOutMemory.shouldAsk({
      project: projectA,
      events: prefixes[5],
      beltItems: BELT_ITEMS,
    }),
    {
      ask: false,
      items: [ITEM_A, ITEM_B],
      reason: "opted-out",
    },
  );
  assert.deepEqual(
    await afterOptOutMemory.shouldAsk({
      project: projectA,
      events: prefixes[6],
      beltItems: BELT_ITEMS,
    }),
    {
      ask: false,
      items: [ITEM_A, ITEM_C, ITEM_B],
      reason: "opted-out",
    },
  );
  assert.deepEqual(
    await afterOptOutMemory.claimAsk(projectA, [ITEM_A, ITEM_C, ITEM_B]),
    {
      claimed: false,
      reason: "opted-out",
    },
  );

  // A different project sharing the same memory store is unaffected by projectA's
  // asked history or opt-out.
  assert.deepEqual(
    await afterOptOutMemory.shouldAsk({
      project: projectB,
      events: prefixes[5],
      beltItems: BELT_ITEMS,
    }),
    {
      ask: true,
      items: [ITEM_A, ITEM_B],
      reason: "ask",
    },
  );
  assert.deepEqual(
    await afterOptOutMemory.shouldAsk({
      project: projectB,
      events: prefixes[6],
      beltItems: BELT_ITEMS,
    }),
    {
      ask: true,
      items: [ITEM_A, ITEM_C, ITEM_B],
      reason: "ask",
    },
  );

  // Recording projectB's pair question does not affect projectB's larger set or projectA.
  await afterOptOutMemory.markAsked(projectB, [ITEM_A, ITEM_B]);
  const finalMemory = openSaveMemory(store);
  assert.deepEqual(
    await finalMemory.shouldAsk({
      project: projectB,
      events: prefixes[5],
      beltItems: BELT_ITEMS,
    }),
    {
      ask: false,
      items: [ITEM_A, ITEM_B],
      reason: "already-asked",
    },
  );
  assert.deepEqual(
    await finalMemory.shouldAsk({
      project: projectB,
      events: prefixes[6],
      beltItems: BELT_ITEMS,
    }),
    {
      ask: true,
      items: [ITEM_A, ITEM_C, ITEM_B],
      reason: "ask",
    },
  );
  assert.deepEqual(
    await finalMemory.shouldAsk({
      project: projectA,
      events: prefixes[6],
      beltItems: BELT_ITEMS,
    }),
    {
      ask: false,
      items: [ITEM_A, ITEM_C, ITEM_B],
      reason: "opted-out",
    },
  );
});

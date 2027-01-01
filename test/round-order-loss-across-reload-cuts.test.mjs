import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectEventRoundOrderLoss } from "../packages/core/src/event-round-order-loss.ts";
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

function assertNoConversationContent(events) {
  for (const event of events) {
    const keys = Object.keys(event).sort();
    const expected =
      event.type === "round-end"
        ? ["round", "time", "type"]
        : event.type === "load"
          ? ["cause", "item", "round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(keys, expected);
    if (event.item) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

function buildChronologicalLedger(events) {
  const active = new Map();
  const lifetimes = [];
  const rounds = [{ round: 1, completed: false, events: [] }];
  let completedRounds = 0;

  events.forEach((event, position) => {
    while (rounds.length < event.round) {
      rounds.push({ round: rounds.length + 1, completed: false, events: [] });
    }
    const roundEntry = rounds[event.round - 1];

    if (event.type === "load") {
      const item = { kind: event.item.kind, id: event.item.id };
      roundEntry.events.push({
        position,
        type: "load",
        item,
        cause: event.cause,
      });
      const key = itemKey(item);
      if (!active.has(key)) {
        const lifetime = {
          item,
          cause: event.cause,
          loadedRound: event.round,
          usedRound: null,
          unloadedRound: null,
        };
        active.set(key, lifetime);
        lifetimes.push(lifetime);
      }
    } else if (event.type === "unload") {
      const item = { kind: event.item.kind, id: event.item.id };
      roundEntry.events.push({ position, type: "unload", item });
      const key = itemKey(item);
      const lifetime = active.get(key);
      if (lifetime) {
        lifetime.unloadedRound = event.round;
        active.delete(key);
      }
    } else if (event.type === "use") {
      const item = { kind: event.item.kind, id: event.item.id };
      roundEntry.events.push({ position, type: "use", item });
      const lifetime = active.get(itemKey(item));
      assert.ok(
        lifetime,
        `use at position ${position} must match an active load`,
      );
      if (lifetime.usedRound === null) {
        lifetime.usedRound = event.round;
      }
    } else {
      roundEntry.completed = true;
      roundEntry.events.push({ position, type: "round-end" });
      completedRounds = event.round;
      rounds.push({ round: event.round + 1, completed: false, events: [] });
    }
  });

  const carryover = lifetimes
    .filter(
      (lifetime) =>
        lifetime.usedRound !== null &&
        lifetime.loadedRound < lifetime.usedRound &&
        lifetime.usedRound <= completedRounds,
    )
    .map(({ item, cause, loadedRound, usedRound }) => ({
      item,
      cause,
      loadedRound,
      usedRound,
    }));

  const currentOpenRound = completedRounds + 1;
  return {
    completedRounds,
    currentOpenRound,
    rounds,
    lifetimes,
    carryover,
  };
}

function projectGroupedFromOrderLoss(detail) {
  return detail.map(({ round, completed, events }) => ({
    round,
    completed,
    userLoads: events
      .filter((entry) => entry.type === "load" && entry.cause === "user")
      .map((entry) => entry.item),
    automaticLoads: events
      .filter((entry) => entry.type === "load" && entry.cause === "automatic")
      .map((entry) => entry.item),
    unloads: events
      .filter((entry) => entry.type === "unload")
      .map((entry) => entry.item),
    firstUses: events
      .filter((entry) => entry.type === "use")
      .map((entry) => entry.item),
  }));
}

async function reopenAndCheckCut(openStore, expectedSnapshot, expectedState) {
  const reopened = await openStore();
  const events = structuredClone(reopened.list());
  assert.deepEqual(events, expectedSnapshot);
  assertNoConversationContent(events);

  const ledger = buildChronologicalLedger(events);
  const orderLoss = projectEventRoundOrderLoss(events);
  const carryover = summarizeRoundUseCarryover(events);
  const grouped = projectRoundActivity(events);

  assert.deepEqual(orderLoss, ledger.rounds);
  assert.deepEqual(projectGroupedFromOrderLoss(orderLoss), grouped);
  assert.deepEqual(carryover, ledger.carryover);

  // Original event positions stay strictly contiguous from 0 to events.length - 1.
  const positions = orderLoss.flatMap((round) =>
    round.events.map((entry) => entry.position),
  );
  assert.deepEqual(
    positions,
    events.map((_, index) => index),
  );

  // Open vs finished round agreement across grouped, order-loss and carryover views.
  assert.equal(
    orderLoss.filter((round) => round.completed).length,
    ledger.completedRounds,
  );
  assert.equal(orderLoss.at(-1).round, ledger.currentOpenRound);
  assert.equal(orderLoss.at(-1).completed, false);
  assert.equal(
    grouped.filter((round) => round.completed).length,
    ledger.completedRounds,
  );
  assert.equal(grouped.at(-1).round, ledger.currentOpenRound);
  assert.equal(grouped.at(-1).completed, false);
  assert.equal(
    carryover.every((entry) => entry.usedRound <= ledger.completedRounds),
    true,
  );

  if (expectedState) {
    assert.equal(ledger.completedRounds, expectedState.completedRounds);
    if (expectedState.carryover !== undefined) {
      assert.deepEqual(carryover, expectedState.carryover);
    }
    if (expectedState.lastRoundCompleted !== undefined) {
      assert.equal(
        orderLoss[expectedState.completedRounds - 1]?.completed ?? false,
        expectedState.lastRoundCompleted,
      );
    }
  }

  return { session: reopened, events, ledger, orderLoss, carryover, grouped };
}

test("grouped round loses reload/load order across first use while order-loss and carryover agree across reopened cuts", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-order-loss-reload-cuts-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createFiles();

  const returningItem = { kind: "skill", id: "returning-item" };
  const swappedItem = { kind: "tool", id: "swapped-order" };

  async function runVariant(sessionId, firstLoadCause, secondLoadCause) {
    let tick = 0;
    const openStore = () =>
      openSessionEvents({
        root,
        sessionId,
        files,
        now: () => new Date(Date.UTC(2026, 11, 30, 14, 0, tick++)),
      });

    let session = await openStore();

    // Round 1: load both items, unload returningItem unused, finish round 1.
    await session.record({ type: "load", item: returningItem, cause: "user" });
    await session.record({ type: "load", item: swappedItem, cause: "user" });
    await session.record({ type: "unload", item: returningItem });
    await session.record({ type: "unload", item: swappedItem });
    await session.record({ type: "round-end" });

    // Cut immediately before the round-2 reload of swappedItem.
    const beforeReloadCut = await reopenAndCheckCut(
      openStore,
      structuredClone(session.list()),
      { completedRounds: 1, carryover: [] },
    );
    session = beforeReloadCut.session;

    // Reload swappedItem on the left side of its first use, then use it, then load opposite cause.
    await session.record({
      type: "load",
      item: swappedItem,
      cause: firstLoadCause,
    });
    const afterReloadCut = await reopenAndCheckCut(
      openStore,
      structuredClone(session.list()),
      { completedRounds: 1, carryover: [] },
    );
    session = afterReloadCut.session;

    await session.record({ type: "use", item: swappedItem });
    // Repeated use is ignored by session-events and must not shift positions or append.
    const ignoredUse = await session.record({ type: "use", item: swappedItem });
    assert.equal(ignoredUse, null);

    await session.record({
      type: "load",
      item: swappedItem,
      cause: secondLoadCause,
    });

    // returningItem returns in round 2 with an automatic load, unused until round 3.
    await session.record({
      type: "load",
      item: returningItem,
      cause: "automatic",
    });

    // Cut immediately before round-2 end.
    const beforeRound2End = await reopenAndCheckCut(
      openStore,
      structuredClone(session.list()),
      { completedRounds: 1, carryover: [] },
    );
    session = beforeRound2End.session;

    await session.record({ type: "round-end" });

    // Cut immediately after round-2 end.
    const afterRound2End = await reopenAndCheckCut(
      openStore,
      structuredClone(session.list()),
      { completedRounds: 2, carryover: [] },
    );
    session = afterRound2End.session;

    // Round 3: use returningItem in an open round (carryover must stay empty until round-end).
    await session.record({ type: "use", item: returningItem });
    const beforeRound3End = await reopenAndCheckCut(
      openStore,
      structuredClone(session.list()),
      { completedRounds: 2, carryover: [] },
    );
    session = beforeRound3End.session;

    await session.record({ type: "round-end" });

    // Cut immediately after round-3 end (carryover attributes use to round 2 automatic lifetime).
    const afterRound3End = await reopenAndCheckCut(
      openStore,
      structuredClone(session.list()),
      {
        completedRounds: 3,
        carryover: [
          {
            item: returningItem,
            cause: "automatic",
            loadedRound: 2,
            usedRound: 3,
          },
        ],
      },
    );

    return {
      beforeReloadCut,
      afterReloadCut,
      beforeRound2End,
      afterRound2End,
      beforeRound3End,
      afterRound3End,
    };
  }

  const autoBeforeUse = await runVariant(
    "auto-reload-before-use",
    "automatic",
    "user",
  );
  const userBeforeUse = await runVariant(
    "user-load-before-use",
    "user",
    "automatic",
  );

  // Grouped round activity is identical despite opposite ordering around the first use.
  assert.deepEqual(
    autoBeforeUse.afterRound3End.grouped,
    userBeforeUse.afterRound3End.grouped,
  );

  // Order-loss projection distinguishes the two histories with exact positions and causes.
  assert.notDeepEqual(
    autoBeforeUse.afterRound3End.orderLoss,
    userBeforeUse.afterRound3End.orderLoss,
  );
  assert.deepEqual(
    autoBeforeUse.afterRound3End.orderLoss[1].events.map((entry) => [
      entry.position,
      entry.type,
      entry.cause ?? null,
    ]),
    [
      [5, "load", "automatic"],
      [6, "use", null],
      [7, "load", "user"],
      [8, "load", "automatic"],
      [9, "round-end", null],
    ],
  );
  assert.deepEqual(
    userBeforeUse.afterRound3End.orderLoss[1].events.map((entry) => [
      entry.position,
      entry.type,
      entry.cause ?? null,
    ]),
    [
      [5, "load", "user"],
      [6, "use", null],
      [7, "load", "automatic"],
      [8, "load", "automatic"],
      [9, "round-end", null],
    ],
  );

  // First use of swappedItem attributes to the active lifetime opened at position 5.
  const autoSwappedLifetimes =
    autoBeforeUse.afterRound3End.ledger.lifetimes.filter(
      (entry) => entry.item.id === swappedItem.id,
    );
  assert.deepEqual(autoSwappedLifetimes, [
    {
      item: swappedItem,
      cause: "user",
      loadedRound: 1,
      usedRound: null,
      unloadedRound: 1,
    },
    {
      item: swappedItem,
      cause: "automatic",
      loadedRound: 2,
      usedRound: 2,
      unloadedRound: null,
    },
  ]);

  const userSwappedLifetimes =
    userBeforeUse.afterRound3End.ledger.lifetimes.filter(
      (entry) => entry.item.id === swappedItem.id,
    );
  assert.deepEqual(userSwappedLifetimes, [
    {
      item: swappedItem,
      cause: "user",
      loadedRound: 1,
      usedRound: null,
      unloadedRound: 1,
    },
    {
      item: swappedItem,
      cause: "user",
      loadedRound: 2,
      usedRound: 2,
      unloadedRound: null,
    },
  ]);

  // returningItem was unloaded unused in round 1; carryover must point to the round-2 automatic lifetime.
  assert.deepEqual(autoBeforeUse.afterRound3End.carryover, [
    { item: returningItem, cause: "automatic", loadedRound: 2, usedRound: 3 },
  ]);
  assert.deepEqual(userBeforeUse.afterRound3End.carryover, [
    { item: returningItem, cause: "automatic", loadedRound: 2, usedRound: 3 },
  ]);
});

test("reloaded item with repeated opposite cause before round end keeps current lifetime attribution across cuts", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-order-loss-return-lifetime-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createFiles();

  let tick = 0;
  const openStore = () =>
    openSessionEvents({
      root,
      sessionId: "return-lifetime-attribution",
      files,
      now: () => new Date(Date.UTC(2026, 11, 30, 15, 0, tick++)),
    });

  const item = { kind: "skill", id: "reloaded-carry" };
  let session = await openStore();

  // Round 1: initial user load, then unloaded unused before round end.
  await session.record({ type: "load", item, cause: "user" });
  await session.record({ type: "unload", item });
  await session.record({ type: "round-end" });

  // Cut immediately before the returning automatic reload in round 2.
  const beforeReturn = await reopenAndCheckCut(
    openStore,
    structuredClone(session.list()),
    { completedRounds: 1, carryover: [] },
  );
  session = beforeReturn.session;

  // Round 2: automatic reload opens a new lifetime; repeated user load stays in that lifetime.
  await session.record({ type: "load", item, cause: "automatic" });
  const afterReturn = await reopenAndCheckCut(
    openStore,
    structuredClone(session.list()),
    { completedRounds: 1, carryover: [] },
  );
  session = afterReturn.session;

  await session.record({ type: "load", item, cause: "user" });
  const beforeRound2End = await reopenAndCheckCut(
    openStore,
    structuredClone(session.list()),
    { completedRounds: 1, carryover: [] },
  );
  session = beforeRound2End.session;

  await session.record({ type: "round-end" });
  const afterRound2End = await reopenAndCheckCut(
    openStore,
    structuredClone(session.list()),
    { completedRounds: 2, carryover: [] },
  );
  session = afterRound2End.session;

  // Round 3: first use happens in an open round (no carryover yet).
  await session.record({ type: "use", item });
  const beforeRound3End = await reopenAndCheckCut(
    openStore,
    structuredClone(session.list()),
    { completedRounds: 2, carryover: [] },
  );
  session = beforeRound3End.session;

  await session.record({ type: "round-end" });
  const afterRound3End = await reopenAndCheckCut(
    openStore,
    structuredClone(session.list()),
    {
      completedRounds: 3,
      carryover: [{ item, cause: "automatic", loadedRound: 2, usedRound: 3 }],
    },
  );

  // Confirm round 1 lifetime remains unused and round 2 automatic lifetime owns the round 3 use.
  assert.deepEqual(afterRound3End.ledger.lifetimes, [
    {
      item,
      cause: "user",
      loadedRound: 1,
      usedRound: null,
      unloadedRound: 1,
    },
    {
      item,
      cause: "automatic",
      loadedRound: 2,
      usedRound: 3,
      unloadedRound: null,
    },
  ]);

  // Verify the original positions in round 2 match [load(auto), load(user), round-end].
  assert.deepEqual(
    afterRound3End.orderLoss[1].events.map((entry) => [
      entry.position,
      entry.type,
      entry.cause ?? null,
    ]),
    [
      [3, "load", "automatic"],
      [4, "load", "user"],
      [5, "round-end", null],
    ],
  );
});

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
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";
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

async function createFixture(t, sessionId) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "prior-use-idle-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const files = createFiles();
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const openStore = () => openSessionEvents({ root, sessionId, files, now });
  return { openStore };
}

function assertMetadataOnly(events) {
  for (const event of events) {
    assert.deepEqual(
      Object.keys(event).sort(),
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"],
    );
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
    assert.equal(JSON.stringify(event).includes("conversation text"), false);
  }
}

test("prior lifetime use survives idle rounds, reloads, and same-ID tools", async (t) => {
  const { openStore } = await createFixture(t, "prior-use-idle");
  const skill = { kind: "skill", id: "shared-id" };
  const tool = { kind: "tool", id: "shared-id" };
  let store = await openStore();

  await store.record({ type: "load", item: skill, cause: "user" }); // event 1
  await store.record({ type: "use", item: skill }); // event 2
  await store.record({ type: "unload", item: skill }); // event 3
  await store.record({ type: "load", item: skill, cause: "automatic" }); // event 4
  await store.record({ type: "load", item: skill, cause: "automatic" }); // event 5, repeated active load
  await store.record({ type: "load", item: tool, cause: "user" }); // event 6, same ID, distinct kind
  await store.record({ type: "round-end" }); // event 7

  for (const completedRound of [2, 3]) {
    await store.record({ type: "round-end" });
    assert.equal(store.list().at(-1).round, completedRound);
    store = await openStore(); // reopen between each idle round
    assert.equal(store.list().at(-1).type, "round-end");
  }

  await store.record({ type: "use", item: tool }); // event 10
  assert.equal(await store.record({ type: "use", item: skill }), null); // suppressed since event 2
  await store.record({ type: "unload", item: skill }); // event 11
  await store.record({ type: "unload", item: tool }); // event 12
  await store.record({ type: "round-end" }); // event 13

  const events = store.list();
  assertMetadataOnly(events);
  assert.equal(events.length, 13);
  assert.equal(events[10].type, "unload");
  assert.equal(events[10].item.kind, "skill");
  assert.deepEqual(summarizeRoundUseCarryover(events), [
    { item: tool, cause: "user", loadedRound: 1, usedRound: 4 },
  ]);

  const report = joinRoundUseAndRemoval(events);
  const priorLifetimeRemoval = report.rounds[3].removals.find(
    (removal) => removal.item.kind === "skill",
  );
  const sameIdToolRemoval = report.rounds[3].removals.find(
    (removal) => removal.item.kind === "tool",
  );
  assert.deepEqual(
    {
      lifetime: priorLifetimeRemoval.lifetime,
      cause: priorLifetimeRemoval.cause,
      loadedRound: priorLifetimeRemoval.loadedRound,
      removedRound: priorLifetimeRemoval.removedRound,
      carriedFromPreviousRound: priorLifetimeRemoval.carriedFromPreviousRound,
      repeatedLoadCount: priorLifetimeRemoval.repeatedLoadCount,
      usedInInterval: priorLifetimeRemoval.usedInInterval,
      priorLifetimeUseRound: priorLifetimeRemoval.priorLifetimeUseRound,
      priorLifetimeUseOnly: priorLifetimeRemoval.priorLifetimeUseOnly,
      usedInSession: priorLifetimeRemoval.usedInSession,
    },
    {
      lifetime: 2,
      cause: "automatic",
      loadedRound: 1,
      removedRound: 4,
      carriedFromPreviousRound: true,
      repeatedLoadCount: 1,
      usedInInterval: false,
      priorLifetimeUseRound: 1,
      priorLifetimeUseOnly: true,
      usedInSession: true,
    },
  );
  assert.deepEqual(
    {
      qualifiedId: sameIdToolRemoval.qualifiedId,
      usedInInterval: sameIdToolRemoval.usedInInterval,
      priorLifetimeUseRound: sameIdToolRemoval.priorLifetimeUseRound,
      priorLifetimeUseOnly: sameIdToolRemoval.priorLifetimeUseOnly,
    },
    {
      qualifiedId: "tool:shared-id",
      usedInInterval: true,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
    },
  );
  assert.deepEqual(report.rounds[3].counts, {
    removedItems: 2,
    usedInInterval: 1,
    unusedInInterval: 1,
    priorLifetimeUseOnly: 1,
    neverUsedInSession: 0,
    userLoaded: 1,
    automaticLoaded: 1,
    removedBelts: 0,
  });
});

test("first use immediately before later removal is current lifetime use", async (t) => {
  const { openStore } = await createFixture(t, "first-use-at-removal");
  const skill = { kind: "skill", id: "new-to-use" };
  let store = await openStore();

  await store.record({ type: "load", item: skill, cause: "automatic" });
  await store.record({ type: "round-end" });
  for (const round of [2, 3]) {
    await store.record({ type: "round-end" });
    assert.equal(store.list().at(-1).round, round);
    store = await openStore();
  }
  await store.record({ type: "use", item: skill });
  await store.record({ type: "unload", item: skill });
  await store.record({ type: "round-end" });

  const events = store.list();
  assertMetadataOnly(events);
  const removal = joinRoundUseAndRemoval(events).rounds[3].removals[0];
  assert.deepEqual(
    {
      lifetime: removal.lifetime,
      loadedRound: removal.loadedRound,
      removedRound: removal.removedRound,
      usedInInterval: removal.usedInInterval,
      firstUseInIntervalRound: removal.firstUseInIntervalRound,
      priorLifetimeUseRound: removal.priorLifetimeUseRound,
      priorLifetimeUseOnly: removal.priorLifetimeUseOnly,
      usedInSession: removal.usedInSession,
    },
    {
      lifetime: 1,
      loadedRound: 1,
      removedRound: 4,
      usedInInterval: true,
      firstUseInIntervalRound: 4,
      priorLifetimeUseRound: null,
      priorLifetimeUseOnly: false,
      usedInSession: true,
    },
  );
  assert.deepEqual(summarizeRoundUseCarryover(events), [
    { item: skill, cause: "automatic", loadedRound: 1, usedRound: 4 },
  ]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeStore(options = {}) {
  const recorded = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let tick = 0;

  return {
    recorded,
    get maxInFlight() {
      return maxInFlight;
    },
    async record(event) {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      try {
        if (options.onRecord) {
          const override = await options.onRecord(event, recorded.length);
          if (override === null) return null;
        }
        const stored = {
          ...event,
          time: new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString(),
          round: 1,
        };
        recorded.push(stored);
        return stored;
      } finally {
        inFlight -= 1;
      }
    },
  };
}

test("snapshots mixed load identity, cause, member array, and nested tool records before queueing", async () => {
  const firstEntered = deferred();
  const releaseFirst = deferred();
  let blockedOnce = false;

  const store = createFakeStore({
    async onRecord() {
      if (!blockedOnce) {
        blockedOnce = true;
        firstEntered.resolve();
        await releaseFirst.promise;
      }
    },
  });
  const recorder = createCommandEventRecorder(store);

  const firstTool = { kind: "tool", server: "alpha", name: "inspect" };
  const firstLoad = {
    command: "load",
    status: "loaded",
    name: "first-belt",
    cause: "user",
    isBelt: true,
    items: [firstTool],
  };

  const queuedTool = { kind: "tool", server: "browser", name: "snapshot" };
  const queuedSkill = { kind: "skill", name: "audit" };
  const queuedLoad = {
    command: "load",
    status: "loaded",
    name: "web-check",
    cause: "user",
    isBelt: true,
    items: [queuedSkill, queuedTool, { kind: "skill", name: "audit" }],
    conversation: "SECRET_CONVERSATION",
    instructions: "SECRET_INSTRUCTIONS",
  };

  const firstPromise = recorder.recordOutcome(firstLoad);
  await firstEntered.promise;

  // Mutate the first command after it started writing.
  firstLoad.name = "mutated-first-belt";
  firstLoad.cause = "automatic";
  firstTool.server = "mutated-server";
  firstTool.name = "mutated-tool";
  firstLoad.items.push({ kind: "skill", name: "extra-first" });

  // Enqueue a second mixed load while the first write is still blocked.
  const secondPromise = recorder.recordOutcome(queuedLoad);

  // Mutate every mutable field before the second command's turn begins.
  queuedLoad.name = "reused-belt";
  queuedLoad.cause = "automatic";
  queuedLoad.isBelt = false;
  queuedSkill.name = "mutated-skill";
  queuedTool.server = "mutated-browser";
  queuedTool.name = "mutated-snapshot";
  queuedLoad.items.splice(0, queuedLoad.items.length, {
    kind: "tool",
    server: "replaced",
    name: "item",
  });

  releaseFirst.resolve();
  const [firstStored, secondStored] = await Promise.all([
    firstPromise,
    secondPromise,
  ]);

  assert.equal(firstStored.length, 2);
  assert.equal(secondStored.length, 3);
  assert.equal(store.maxInFlight, 1);

  assert.deepEqual(
    store.recorded.map(({ type, item, cause }) => ({ type, item, cause })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:first-belt" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:alpha/inspect" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "belt", id: "belt:web-check" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:audit" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:browser/snapshot" },
        cause: "user",
      },
    ],
  );

  const serialized = JSON.stringify(store.recorded);
  assert.equal(serialized.includes("SECRET_CONVERSATION"), false);
  assert.equal(serialized.includes("SECRET_INSTRUCTIONS"), false);
  assert.equal(serialized.includes("mutated"), false);
  assert.equal(serialized.includes("reused-belt"), false);
});

test("snapshots unload belts and removed items while an earlier write is blocked", async () => {
  const firstEntered = deferred();
  const releaseFirst = deferred();
  let blockedOnce = false;

  const store = createFakeStore({
    async onRecord() {
      if (!blockedOnce) {
        blockedOnce = true;
        firstEntered.resolve();
        await releaseFirst.promise;
      }
    },
  });
  const recorder = createCommandEventRecorder(store);

  const firstPromise = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "setup",
    items: [{ kind: "skill", name: "init" }],
  });
  await firstEntered.promise;

  const removedTool = { kind: "tool", server: "files", name: "read" };
  const removedSkill = { kind: "skill", name: "review" };
  const unloadOutcome = {
    command: "unload",
    status: "unloaded",
    belts: ["web-check"],
    removed: [removedSkill, removedTool],
    conversation: "SECRET_UNLOAD_TEXT",
  };

  const unloadPromise = recorder.recordOutcome(unloadOutcome);

  unloadOutcome.belts[0] = "other-belt";
  unloadOutcome.belts.push("extra-belt");
  removedSkill.name = "other-skill";
  removedTool.server = "other-server";
  removedTool.name = "other-tool";
  unloadOutcome.removed.length = 0;

  releaseFirst.resolve();
  const [, unloaded] = await Promise.all([firstPromise, unloadPromise]);

  assert.equal(unloaded.length, 3);
  assert.equal(store.maxInFlight, 1);
  assert.deepEqual(
    store.recorded.map(({ type, item }) => ({ type, item })),
    [
      { type: "load", item: { kind: "skill", id: "skill:init" } },
      { type: "unload", item: { kind: "belt", id: "belt:web-check" } },
      { type: "unload", item: { kind: "skill", id: "skill:review" } },
      { type: "unload", item: { kind: "tool", id: "tool:files/read" } },
    ],
  );
  assert.equal(
    JSON.stringify(store.recorded).includes("SECRET_UNLOAD_TEXT"),
    false,
  );
});

test("snapshots first-use run_tool and read_skill events and ignores status mutations on refused outcomes", async () => {
  const firstEntered = deferred();
  const releaseFirst = deferred();
  let blockedOnce = false;

  const store = createFakeStore({
    async onRecord() {
      if (!blockedOnce) {
        blockedOnce = true;
        firstEntered.resolve();
        await releaseFirst.promise;
      }
    },
  });
  const recorder = createCommandEventRecorder(store);

  const firstPromise = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "initial",
    items: [{ kind: "skill", name: "guide" }],
  });
  await firstEntered.promise;

  const toolUse = {
    command: "run_tool",
    status: "ok",
    server: "docs",
    name: "lookup",
    arguments: { query: "SECRET_QUERY" },
    output: "SECRET_OUTPUT",
  };
  const skillUse = {
    command: "read_skill",
    status: "ok",
    name: "guide",
    conversation: "SECRET_CONVERSATION",
  };
  const waitingLoad = {
    command: "load",
    status: "waiting",
    name: "pending-belt",
    isBelt: true,
    items: [{ kind: "skill", name: "should-not-record" }],
  };

  const toolPromise = recorder.recordOutcome(toolUse);
  const skillPromise = recorder.recordOutcome(skillUse);
  const waitingPromise = recorder.recordOutcome(waitingLoad);

  toolUse.server = "mutated-docs";
  toolUse.name = "mutated-lookup";
  toolUse.status = "error";
  skillUse.name = "mutated-guide";
  skillUse.status = "error";
  waitingLoad.status = "loaded";

  releaseFirst.resolve();
  const [, toolEvents, skillEvents, waitingEvents] = await Promise.all([
    firstPromise,
    toolPromise,
    skillPromise,
    waitingPromise,
  ]);

  assert.equal(toolEvents.length, 1);
  assert.equal(skillEvents.length, 1);
  assert.equal(waitingEvents.length, 0);
  assert.equal(store.maxInFlight, 1);
  assert.deepEqual(
    store.recorded.map(({ type, item }) => ({ type, item })),
    [
      { type: "load", item: { kind: "skill", id: "skill:guide" } },
      { type: "use", item: { kind: "tool", id: "tool:docs/lookup" } },
      { type: "use", item: { kind: "skill", id: "skill:guide" } },
    ],
  );

  const serialized = JSON.stringify(store.recorded);
  for (const forbidden of [
    "SECRET_QUERY",
    "SECRET_OUTPUT",
    "SECRET_CONVERSATION",
    "should-not-record",
    "mutated",
  ]) {
    assert.equal(serialized.includes(forbidden), false);
  }
});

test("rejects invalid outcomes asynchronously and lets later queued commands proceed after a write failure", async () => {
  const firstEntered = deferred();
  const releaseFirst = deferred();
  let calls = 0;

  const store = createFakeStore({
    async onRecord() {
      calls += 1;
      if (calls === 1) {
        firstEntered.resolve();
        await releaseFirst.promise;
        throw new Error("disk write failed");
      }
    },
  });
  const recorder = createCommandEventRecorder(store);

  const firstPromise = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "failing",
    items: [{ kind: "skill", name: "fail-me" }],
  });
  await firstEntered.promise;

  // Invalid outcome must return a rejected promise instead of throwing synchronously.
  const invalidPromise = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "bad",
    cause: "unknown",
    items: [{ kind: "skill", name: "nope" }],
  });
  assert.ok(invalidPromise instanceof Promise);
  await assert.rejects(() => invalidPromise, TypeError);

  const nextTool = { kind: "tool", server: "srv", name: "after" };
  const nextLoad = {
    command: "load",
    status: "loaded",
    name: "recovery-belt",
    cause: "user",
    isBelt: true,
    items: [nextTool],
  };
  const nextPromise = recorder.recordOutcome(nextLoad);
  nextLoad.name = "mutated-recovery";
  nextLoad.cause = "automatic";
  nextTool.server = "mutated-srv";
  nextTool.name = "mutated-after";

  releaseFirst.resolve();

  await assert.rejects(() => firstPromise, { message: "disk write failed" });
  const recovered = await nextPromise;

  assert.equal(recovered.length, 2);
  assert.equal(store.maxInFlight, 1);
  assert.deepEqual(
    store.recorded.map(({ type, item, cause }) => ({ type, item, cause })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:recovery-belt" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:srv/after" },
        cause: "user",
      },
    ],
  );
});

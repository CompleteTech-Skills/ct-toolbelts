import test from "node:test";
import assert from "node:assert/strict";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function deferredMemoryFile(initial) {
  let content = initial;
  let reads = 0;
  let writes = 0;
  const pendingReads = [];

  return {
    async read() {
      reads++;
      if (pendingReads.length > 0) {
        const next = pendingReads.shift();
        await next.promise;
        if (next.mode === "error") {
          throw next.error;
        }
        if (next.mode === "value") {
          return next.value;
        }
      }
      return content;
    },
    async replace(text) {
      writes++;
      content = text;
    },
    deferNextRead() {
      const gate = deferred();
      const entry = {
        promise: gate.promise,
        mode: "current",
        value: undefined,
        error: undefined,
      };
      pendingReads.push(entry);
      return {
        resolve() {
          gate.resolve();
        },
        resolveWith(value) {
          entry.mode = "value";
          entry.value = value;
          gate.resolve();
        },
        rejectWith(error) {
          entry.mode = "error";
          entry.error = error;
          gate.resolve();
        },
      };
    },
    snapshot() {
      return content;
    },
    counts() {
      return { reads, writes };
    },
  };
}

function load(kind, id, cause = "user", round = 1) {
  return {
    type: "load",
    item: { kind, id },
    cause,
    time: "2026-12-30T10:00:00.000Z",
    round,
  };
}

function unload(kind, id, round = 1) {
  return {
    type: "unload",
    item: { kind, id },
    time: "2026-12-30T10:00:01.000Z",
    round,
  };
}

function roundEnd(round) {
  return {
    type: "round-end",
    time: "2026-12-30T10:00:02.000Z",
    round,
  };
}

test("shouldAsk snapshots project, items, and round count before awaiting memory", async () => {
  const file = deferredMemoryFile(undefined);
  const memory = openSaveMemory(file);

  await memory.optOut("/projects/opted-out");
  const writesBefore = file.counts().writes;

  const request = {
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
    ],
    beltItems: [],
  };

  const gate = file.deferNextRead();
  const pending = memory.shouldAsk(request);

  // Mutate every input while the memory read is still pending.
  request.events.push(roundEnd(2));
  request.events.push(unload("tool", "b", 2));
  request.project = "/projects/opted-out";

  gate.resolve();
  const initialDecision = await pending;

  assert.deepEqual(initialDecision, {
    ask: false,
    reason: "too-early",
    items: [
      { kind: "skill", id: "a" },
      { kind: "tool", id: "b" },
    ],
  });

  const subsequent = await memory.shouldAsk(request);
  assert.deepEqual(subsequent, {
    ask: false,
    reason: "opted-out",
    items: [{ kind: "skill", id: "a" }],
  });

  const alphaAfterEdits = await memory.shouldAsk({
    project: "/projects/alpha",
    events: request.events,
    beltItems: [],
  });
  assert.deepEqual(alphaAfterEdits, {
    ask: false,
    reason: "too-few",
    items: [{ kind: "skill", id: "a" }],
  });

  assert.equal(file.counts().writes, writesBefore);
});

test("shouldAsk returns ask from initial snapshot even when mutated to opted-out", async () => {
  const file = deferredMemoryFile(undefined);
  const memory = openSaveMemory(file);

  await memory.optOut("/projects/opted-out");
  const writesBefore = file.counts().writes;

  const request = {
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
      roundEnd(2),
    ],
    beltItems: [],
  };

  const gate = file.deferNextRead();
  const pending = memory.shouldAsk(request);

  request.events.push(unload("tool", "b", 2));
  request.project = "/projects/opted-out";

  gate.resolve();
  const initialDecision = await pending;

  assert.deepEqual(initialDecision, {
    ask: true,
    reason: "ask",
    items: [
      { kind: "skill", id: "a" },
      { kind: "tool", id: "b" },
    ],
  });

  const subsequent = await memory.shouldAsk(request);
  assert.deepEqual(subsequent, {
    ask: false,
    reason: "opted-out",
    items: [{ kind: "skill", id: "a" }],
  });

  assert.equal(file.counts().writes, writesBefore);
});

test("shouldAsk preserves already-asked decision for a previously claimed set", async () => {
  const file = deferredMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const initialItems = [
    { kind: "skill", id: "a" },
    { kind: "tool", id: "b" },
  ];

  const claimed = await memory.claimAsk("/projects/alpha", initialItems);
  assert.deepEqual(claimed, { claimed: true });
  const writesAfterClaim = file.counts().writes;

  const request = {
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
      roundEnd(2),
    ],
    beltItems: [],
  };

  const gate = file.deferNextRead();
  const pending = memory.shouldAsk(request);

  request.events.push(load("tool", "c", "user", 3));
  request.events.push(roundEnd(3));
  request.project = "/projects/beta";

  gate.resolve();
  const initialDecision = await pending;

  assert.deepEqual(initialDecision, {
    ask: false,
    reason: "already-asked",
    items: initialItems,
  });

  const subsequent = await memory.shouldAsk(request);
  assert.deepEqual(subsequent, {
    ask: true,
    reason: "ask",
    items: [
      { kind: "skill", id: "a" },
      { kind: "tool", id: "b" },
      { kind: "tool", id: "c" },
    ],
  });

  const duplicateClaim = await memory.claimAsk("/projects/alpha", initialItems);
  assert.deepEqual(duplicateClaim, {
    claimed: false,
    reason: "already-asked",
  });

  const parsed = JSON.parse(file.snapshot());
  assert.deepEqual(Object.values(parsed.projects)[0].asked, [
    setKey(initialItems),
  ]);
  assert.equal(file.counts().writes, writesAfterClaim);
});

test("shouldAsk keeps initial items when the memory store is unreadable", async () => {
  const damaged = "{not valid json";
  const file = deferredMemoryFile(damaged);
  const memory = openSaveMemory(file);

  const request = {
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
    ],
    beltItems: [],
  };

  const gate = file.deferNextRead();
  const pending = memory.shouldAsk(request);

  request.events.push(roundEnd(2));
  request.events.push(unload("tool", "b", 2));
  request.project = "/projects/opted-out";

  gate.resolve();
  const initialDecision = await pending;

  assert.deepEqual(initialDecision, {
    ask: false,
    reason: "memory-unreadable",
    items: [
      { kind: "skill", id: "a" },
      { kind: "tool", id: "b" },
    ],
  });

  const errorGate = file.deferNextRead();
  const errorPending = memory.shouldAsk(request);
  request.events.push(load("tool", "c", "user", 2));
  errorGate.rejectWith(new Error("disk failure"));

  const errorDecision = await errorPending;
  assert.deepEqual(errorDecision, {
    ask: false,
    reason: "memory-unreadable",
    items: [{ kind: "skill", id: "a" }],
  });

  assert.equal(file.snapshot(), damaged);
  assert.equal(file.counts().writes, 0);
});

test("shouldAsk handles automatic reloads consistently across pending reads", async () => {
  const file = deferredMemoryFile(undefined);
  const memory = openSaveMemory(file);

  await memory.optOut("/projects/opted-out");

  const request = {
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      load("skill", "auto-only", "automatic", 1),
      roundEnd(1),
      roundEnd(2),
    ],
    beltItems: [],
  };

  const gate = file.deferNextRead();
  const pending = memory.shouldAsk(request);

  // Unload a user item and automatically reload it while switching project.
  request.events.push(unload("tool", "b", 2));
  request.events.push(load("tool", "b", "automatic", 2));
  request.project = "/projects/opted-out";

  gate.resolve();
  const initialDecision = await pending;

  assert.deepEqual(initialDecision, {
    ask: true,
    reason: "ask",
    items: [
      { kind: "skill", id: "a" },
      { kind: "tool", id: "b" },
    ],
  });

  const alphaSubsequent = await memory.shouldAsk({
    project: "/projects/alpha",
    events: request.events,
    beltItems: [],
  });
  assert.deepEqual(alphaSubsequent, {
    ask: false,
    reason: "too-few",
    items: [{ kind: "skill", id: "a" }],
  });

  const optedOutSubsequent = await memory.shouldAsk(request);
  assert.deepEqual(optedOutSubsequent, {
    ask: false,
    reason: "opted-out",
    items: [{ kind: "skill", id: "a" }],
  });
});

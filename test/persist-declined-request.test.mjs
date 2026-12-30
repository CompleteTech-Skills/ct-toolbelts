import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";

function memoryFiles() {
  const values = new Map();
  const locks = new Map();
  let failWrite = false;
  return {
    values,
    failWrites(value = true) {
      failWrite = value;
    },
    api: {
      async read(path) {
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        if (failWrite) throw new Error("write failed");
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolveLock) => {
          release = resolveLock;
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
    },
  };
}

const waitingPath = resolve("settings", "waiting.json");
let handleNumber = 0;

function makeQueue(files) {
  const handle = ++handleNumber;
  let nextId = 0;
  return createWaitingQueueReopen({
    path: waitingPath,
    files,
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `handle-${handle}-request-${++nextId}`,
  });
}

const request = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer Skill",
  version: "1.0.0",
  operation: "load",
  reason: "Needs approval before loading",
};

function selected(entry) {
  return {
    itemId: entry.itemId,
    operation: entry.operation,
    version: entry.version,
  };
}

test("a declined request stays refused after reopening and permits a later request", async () => {
  const storage = memoryFiles();
  const first = makeQueue(storage.api);
  const added = await first.add(request);

  assert.match(
    await first.agentWaitingMessage(added.id),
    /is waiting for the user/,
  );
  assert.equal(await first.decline(added.id, selected(added)), "declined");
  assert.equal(await first.agentWaitingMessage(added.id), undefined);
  const reopened = makeQueue(storage.api);
  assert.equal((await reopened.list())[0].status, "refused");
  assert.ok((await reopened.list())[0].answeredAt);
  assert.equal(await reopened.agentWaitingMessage(added.id), undefined);
  const again = await reopened.add(request);
  assert.notEqual(again.id, added.id);
  assert.equal((await reopened.list()).length, 2);
});

test("two handles cannot decline the same waiting request twice", async () => {
  const storage = memoryFiles();
  const first = makeQueue(storage.api);
  const second = makeQueue(storage.api);
  const added = await first.add(request);

  const outcomes = await Promise.all([
    first.decline(added.id, selected(added)),
    second.decline(added.id, selected(added)),
  ]);
  assert.deepEqual(outcomes.sort(), ["already-answered", "declined"]);
  const saved = await second.list();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].status, "refused");
});

test("declining one request leaves an unrelated pending download waiting", async () => {
  const storage = memoryFiles();
  const queue = makeQueue(storage.api);
  const declined = await queue.add(request);
  const download = await queue.add({ ...request, operation: "download" });

  assert.equal(
    await queue.decline(declined.id, selected(declined)),
    "declined",
  );
  const listed = await queue.list();
  assert.equal(
    listed.find((entry) => entry.id === declined.id).status,
    "refused",
  );
  assert.equal(
    listed.find((entry) => entry.id === download.id).status,
    "waiting",
  );
  assert.equal(
    listed.find((entry) => entry.id === download.id).answeredAt,
    null,
  );
});

test("missing, closed, or stale selections do not answer a request", async () => {
  const storage = memoryFiles();
  const queue = makeQueue(storage.api);
  const added = await queue.add(request);

  assert.equal(await queue.decline(undefined, selected(added)), "not-found");
  assert.equal(await queue.decline(added.id, undefined), "not-found");
  assert.equal(
    await queue.decline(added.id, { ...selected(added), version: "2.0.0" }),
    "stale",
  );
  assert.equal(
    await queue.decline(added.id, {
      ...selected(added),
      itemId: "skill:other",
    }),
    "stale",
  );
  assert.equal(
    await queue.decline(added.id, {
      ...selected(added),
      operation: "download",
    }),
    "stale",
  );
  assert.equal((await queue.list())[0].status, "waiting");
  assert.equal((await queue.list())[0].answeredAt, null);
});

test("a failed refusal write rejects and leaves the saved request waiting", async () => {
  const storage = memoryFiles();
  const queue = makeQueue(storage.api);
  const added = await queue.add(request);
  const before = storage.values.get(waitingPath);
  storage.failWrites();

  await assert.rejects(
    queue.decline(added.id, selected(added)),
    /write failed/,
  );
  assert.equal(storage.values.get(waitingPath), before);

  storage.failWrites(false);
  assert.equal((await makeQueue(storage.api).list())[0].status, "waiting");
});

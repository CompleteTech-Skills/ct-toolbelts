import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";

function memoryFiles(initial = new Map()) {
  const values = initial;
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
    },
  };
}

let handleNumber = 0;

function makeQueue(files, options = {}) {
  const handle = ++handleNumber;
  let nextId = 0;
  return createWaitingQueueReopen({
    path: resolve("settings", "waiting.json"),
    files,
    now: options.now ?? (() => new Date("2026-12-30T10:00:00.000Z")),
    newId: options.newId ?? (() => `handle-${handle}-request-${++nextId}`),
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

test("two handles preserve concurrent additions and deduplicate exact request tuples", async () => {
  const storage = memoryFiles();
  const first = makeQueue(storage.api);
  const second = makeQueue(storage.api);

  const [a, b] = await Promise.all([
    first.add(request),
    second.add({ ...request, itemId: "skill:editor" }),
  ]);
  assert.notEqual(a.id, b.id);

  const duplicate = await second.add({
    ...request,
    itemName: "Renamed",
    reason: "Another explanation",
  });
  assert.equal(duplicate.id, a.id);
  assert.equal((await first.list()).length, 2);

  const nextVersion = await second.add({ ...request, version: "1.0.1" });
  const nextOperation = await second.add({ ...request, operation: "download" });
  const nextKind = await second.add({ ...request, kind: "flagged" });
  assert.equal(
    new Set([a.id, nextVersion.id, nextOperation.id, nextKind.id]).size,
    4,
  );
  assert.equal((await first.list()).length, 5);
});

test("reopening after a long delay keeps requests waiting and returns the latest message", async () => {
  const storage = memoryFiles();
  const original = makeQueue(storage.api);
  const added = await original.add(request);
  const reopened = makeQueue(storage.api, {
    now: () => new Date("2046-12-30T10:00:00.000Z"),
  });

  assert.deepEqual(await reopened.list(), [added]);
  assert.match(
    await reopened.agentWaitingMessage(added.id),
    /waiting for the user/i,
  );
  assert.match(await reopened.agentWaitingMessage(added.id), /not loaded/i);
  assert.equal(await reopened.agentWaitingMessage("missing"), undefined);
  assert.equal((await original.list())[0].status, "waiting");
  assert.equal((await reopened.list())[0].answeredAt, null);
});

test("damaged snapshots reject reads and additions without replacing the file", async () => {
  const raw = '{"format":1,"value":{"format":1,"requests":[{"bad":true}]}}\n';
  const path = resolve("settings", "waiting.json");
  const storage = memoryFiles(new Map([[path, raw]]));
  const queue = makeQueue(storage.api);

  await assert.rejects(queue.list(), /Invalid settings file/);
  await assert.rejects(queue.add(request), /Invalid settings file/);
  assert.equal(storage.values.get(path), raw);
});

test("failed writes reject and do not report a request as recorded", async () => {
  const storage = memoryFiles();
  const queue = makeQueue(storage.api);
  storage.failWrites();

  await assert.rejects(queue.add(request), /write failed/);
  assert.equal(storage.values.has("/settings/waiting.json"), false);

  storage.failWrites(false);
  assert.deepEqual(await queue.list(), []);
});

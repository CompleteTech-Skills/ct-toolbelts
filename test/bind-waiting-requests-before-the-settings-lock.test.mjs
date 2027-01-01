import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";

const load = {
  kind: "approval",
  itemId: "skill:writer",
  itemName: "Writer",
  version: "1.0.0",
  operation: "load",
  reason: "Review before loading",
};
const download = { ...load, operation: "download", reason: "Review download" };
const other = {
  kind: "flagged",
  itemId: "skill:editor",
  itemName: "Editor",
  version: "2.0.0",
  operation: "download",
  reason: "Review a finding",
};
const firstTime = "2026-12-30T10:00:00.000Z";
const secondTime = "2026-12-30T11:00:00.000Z";

function memoryQueue() {
  let text = null;
  let nextId = 0;
  let lock = Promise.resolve();
  let pause;
  const files = {
    async read() {
      return text;
    },
    async replace(path, next) {
      const pending = pause;
      pause = undefined;
      if (pending) {
        pending.started.resolve();
        await pending.finish.promise;
      }
      text = next;
    },
    withLock(path, action) {
      const result = lock.then(action);
      lock = result.catch(() => {});
      return result;
    },
  };
  function open(time = secondTime) {
    return createWaitingQueueReopen({
      path: resolve("waiting.json"),
      files,
      now: () => new Date(time),
      newId: () => `request-${++nextId}`,
    });
  }
  return {
    first: open(firstTime),
    second: open(),
    open,
    pauseNextReplace() {
      const started = Promise.withResolvers();
      const finish = Promise.withResolvers();
      pause = { started, finish };
      return {
        started: started.promise,
        release: finish.resolve,
        fail: finish.reject,
      };
    },
  };
}

test("a waiting add keeps the submitted fields and message separate from the download", async () => {
  const { first, second, open, pauseNextReplace } = memoryQueue();
  const write = pauseNextReplace();
  const downloading = first.add(download);
  await write.started;
  const form = { ...load };
  const loading = second.add(form);
  Object.assign(form, other);
  write.release();

  const savedDownload = await downloading;
  const savedLoad = await loading;
  assert.notEqual(savedLoad.id, savedDownload.id);
  assert.equal(savedDownload.operation, "download");
  assert.equal(savedDownload.status, "waiting");
  assert.deepEqual(savedLoad, {
    ...load,
    id: savedLoad.id,
    askedAt: secondTime,
    status: "waiting",
    answeredAt: null,
  });
  const reopened = open();
  assert.deepEqual(await reopened.list(), [savedDownload, savedLoad]);
  assert.equal(
    await reopened.agentWaitingMessage(savedLoad.id),
    "The load request for Writer (version 1.0.0) is waiting for the user. It was not loaded. Do not treat it as approved. You can carry on with other work.",
  );
});

test("a queued duplicate reuses the request committed while it waited", async () => {
  const { first, second, open, pauseNextReplace } = memoryQueue();
  const write = pauseNextReplace();
  const adding = first.add(load);
  await write.started;
  const form = { ...load, itemName: "Renamed", reason: "Asked again" };
  const duplicate = second.add(form);
  Object.assign(form, other);
  write.release();

  const original = await adding;
  assert.deepEqual(await duplicate, original);
  assert.deepEqual(await open().list(), [original]);
});

test("editing any stale selection to match cannot decline the request", async () => {
  const { first, second, open, pauseNextReplace } = memoryQueue();
  const pending = await first.add(load);
  const write = pauseNextReplace();
  const adding = first.add(download);
  await write.started;
  const declines = ["itemId", "version", "operation"].map((field) => {
    const selection = { ...load, [field]: other[field] };
    const result = second.decline(pending.id, selection);
    selection[field] = load[field];
    return result;
  });
  write.release();

  const savedDownload = await adding;
  assert.deepEqual(await Promise.all(declines), ["stale", "stale", "stale"]);
  assert.deepEqual(await open().list(), [pending, savedDownload]);
});

test("a matching decline sees an answer committed by the other handle", async () => {
  const { first, second, open, pauseNextReplace } = memoryQueue();
  const pending = await first.add(load);
  const write = pauseNextReplace();
  const answering = first.decline(pending.id, load);
  await write.started;
  const selection = { ...load };
  const again = second.decline(pending.id, selection);
  Object.assign(selection, other);
  write.release();

  assert.equal(await answering, "declined");
  assert.equal(await again, "already-answered");
  assert.deepEqual(await open().list(), [
    { ...pending, status: "refused", answeredAt: firstTime },
  ]);
});

test("a queued retry after a failed replacement declines only the submitted load", async () => {
  const { first, second, open, pauseNextReplace } = memoryQueue();
  const pending = await first.add(load);
  const savedDownload = await first.add(download);
  const write = pauseNextReplace();
  const answering = first.decline(pending.id, load);
  await write.started;
  const retryWrite = pauseNextReplace();
  const selection = { ...load };
  const retry = second.decline(pending.id, selection);
  Object.assign(selection, other);
  write.fail(new Error("replacement failed"));

  await assert.rejects(answering, /replacement failed/);
  await retryWrite.started;
  assert.deepEqual(await open().list(), [pending, savedDownload]);
  retryWrite.release();
  assert.equal(await retry, "declined");
  const reopened = open();
  assert.equal(await reopened.agentWaitingMessage(pending.id), undefined);
  assert.match(
    await reopened.agentWaitingMessage(savedDownload.id),
    /download request for Writer/,
  );
  const later = await reopened.add(load);
  assert.notEqual(later.id, pending.id);
  assert.deepEqual(await open().list(), [
    { ...pending, status: "refused", answeredAt: secondTime },
    savedDownload,
    later,
  ]);
});

test("a later edit cannot repair invalid input and non-plain forms stay invalid", async () => {
  const { first, second, open, pauseNextReplace } = memoryQueue();
  const write = pauseNextReplace();
  const adding = first.add(download);
  await write.started;
  const form = { ...load, version: " " };
  const invalid = second.add(form);
  form.version = load.version;
  write.release();

  await assert.rejects(invalid, /version must be a non-blank string/);
  for (const input of [null, Object.assign([], load), Object.create(load)]) {
    await assert.rejects(second.add(input), /input must be an object/);
  }
  const savedDownload = await adding;
  assert.deepEqual(await open().list(), [savedDownload]);
});

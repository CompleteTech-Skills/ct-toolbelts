import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const item = { kind: "skill", id: "café-工具" };
const automaticItem = { kind: "tool", id: "synthetic-tool" };
const sessionId = "synthetic-truncation-retry";

function sessionFilePath(root, id) {
  return join(root, `${createHash("sha256").update(id).digest("hex")}.jsonl`);
}

function clock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function createEventFiles() {
  let failTruncate = false;
  let appendCount = 0;
  const files = {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      appendCount++;
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      if (failTruncate) {
        failTruncate = false;
        throw new Error("synthetic truncate failure");
      }
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(_path, action) {
      return action();
    },
  };
  return {
    files,
    failNextTruncate() {
      failTruncate = true;
    },
    appendCount() {
      return appendCount;
    },
  };
}

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-truncate-retry-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openEvents(root, files, id = sessionId) {
  return openSessionEvents({ root, sessionId: id, files, now: clock() });
}

test("failed torn-tail repair can be retried through another handle", async (t) => {
  const root = await temporaryRoot(t);
  const store = createEventFiles();
  const initial = await openEvents(root, store.files);
  await initial.record({ type: "load", item, cause: "user" });
  await initial.record({
    type: "load",
    item: automaticItem,
    cause: "automatic",
  });
  await initial.record({ type: "use", item });
  await initial.record({ type: "round-end" });

  const path = sessionFilePath(root, sessionId);
  await appendFile(
    path,
    '{"type":"load","item":{"kind":"skill","id":"unfinished',
  );
  const damagedBytes = await readFile(path);
  store.failNextTruncate();

  await assert.rejects(
    openEvents(root, store.files),
    /synthetic truncate failure/,
  );
  assert.deepEqual(await readFile(path), damagedBytes);
  assert.equal(store.appendCount(), 4);

  const recovered = await openEvents(root, store.files);
  assert.deepEqual(
    recovered.list().map(({ type, round, cause, item: ref }) => ({
      type,
      round,
      cause: cause ?? null,
      item: ref ?? null,
    })),
    [
      { type: "load", item, cause: "user", round: 1 },
      { type: "load", item: automaticItem, cause: "automatic", round: 1 },
      { type: "use", item, cause: null, round: 1 },
      { type: "round-end", item: null, cause: null, round: 1 },
    ],
  );
  assert.equal(await recovered.record({ type: "use", item }), null);
  const next = await recovered.record({ type: "use", item: automaticItem });
  assert.deepEqual(
    { type: next.type, item: next.item, round: next.round },
    { type: "use", item: automaticItem, round: 2 },
  );

  const reopened = await openEvents(root, store.files);
  assert.deepEqual(
    reopened.list().map(({ type, round, cause, item: ref }) => ({
      type,
      round,
      cause: cause ?? null,
      item: ref ?? null,
    })),
    [
      { type: "load", item, cause: "user", round: 1 },
      { type: "load", item: automaticItem, cause: "automatic", round: 1 },
      { type: "use", item, cause: null, round: 1 },
      { type: "round-end", item: null, cause: null, round: 1 },
      { type: "use", item: automaticItem, cause: null, round: 2 },
    ],
  );
  assert.equal(
    await reopened.record({ type: "use", item: automaticItem }),
    null,
  );
});

test("a complete final event without a newline gets only a separator", async (t) => {
  const root = await temporaryRoot(t);
  const store = createEventFiles();
  const events = await openEvents(
    root,
    store.files,
    "synthetic-missing-newline",
  );
  await events.record({ type: "load", item, cause: "automatic" });
  const path = sessionFilePath(root, "synthetic-missing-newline");
  const completeRecord = JSON.parse((await readFile(path, "utf8")).trim());
  const withoutNewline = `${JSON.stringify(completeRecord)}`;
  const handle = await open(path, "w");
  try {
    await handle.writeFile(withoutNewline, "utf8");
  } finally {
    await handle.close();
  }

  const reopened = await openEvents(
    root,
    store.files,
    "synthetic-missing-newline",
  );
  assert.equal(reopened.list()[0].cause, "automatic");
  const next = await reopened.record({
    type: "load",
    item: automaticItem,
    cause: "user",
  });
  assert.equal(next.round, 1);
  assert.deepEqual(
    reopened.list().map(({ type, round, cause }) => ({
      type,
      round,
      cause: cause ?? null,
    })),
    [
      { type: "load", round: 1, cause: "automatic" },
      { type: "load", round: 1, cause: "user" },
    ],
  );
});

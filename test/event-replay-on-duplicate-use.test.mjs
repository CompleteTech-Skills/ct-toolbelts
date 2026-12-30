import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function memoryFiles() {
  const files = new Map();
  const locks = new Map();
  return {
    files,
    api: {
      async mkdir() {},
      async read(path) {
        return files.get(path) ?? null;
      },
      async truncate(path, length) {
        files.set(
          path,
          Buffer.from(files.get(path)).subarray(0, length).toString(),
        );
      },
      async append(path, text) {
        files.set(path, (files.get(path) ?? "") + text);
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

function opener(files) {
  let tick = 0;
  return openSessionEvents({
    root: resolve(join(tmpdir(), "event-replay-on-duplicate-use")),
    sessionId: "shared-session",
    files,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
}

const automaticItem = { kind: "skill", id: "automatic-skill" };
const userItem = { kind: "tool", id: "user-tool" };

test("duplicate use refreshes a stale handle from replay without writing", async () => {
  const { api, files } = memoryFiles();
  const first = await opener(api);
  const second = await opener(api);
  const file = join(
    resolve(join(tmpdir(), "event-replay-on-duplicate-use")),
    `${createHash("sha256").update("shared-session").digest("hex")}.jsonl`,
  );

  await first.record({ type: "load", item: automaticItem, cause: "automatic" });
  await first.record({ type: "use", item: automaticItem });
  const oldSnapshot = second.list();
  assert.deepEqual(oldSnapshot, []);
  const bytesBeforeDuplicate = files.get(file);

  assert.equal(await second.record({ type: "use", item: automaticItem }), null);
  assert.equal(files.get(file), bytesBeforeDuplicate);
  assert.deepEqual(
    second.list().map(({ type, round, cause }) => ({ type, round, cause })),
    [
      { type: "load", round: 1, cause: "automatic" },
      { type: "use", round: 1, cause: undefined },
    ],
  );
  assert.deepEqual(oldSnapshot, []);

  await first.record({ type: "round-end" });
  await first.record({ type: "load", item: userItem, cause: "user" });
  await first.record({ type: "use", item: userItem });
  const bytesBeforeRepeatedDuplicates = files.get(file);

  assert.equal(await second.record({ type: "use", item: automaticItem }), null);
  assert.equal(await second.record({ type: "use", item: userItem }), null);
  assert.equal(await second.record({ type: "use", item: userItem }), null);
  assert.equal(files.get(file), bytesBeforeRepeatedDuplicates);
  assert.deepEqual(
    second.list().map(({ type, round }) => [type, round]),
    [
      ["load", 1],
      ["use", 1],
      ["round-end", 1],
      ["load", 2],
      ["use", 2],
    ],
  );
  assert.deepEqual(oldSnapshot, []);

  assert.equal((await second.record({ type: "round-end" })).round, 2);
  assert.deepEqual(
    second.list().map(({ type, round }) => [type, round]),
    [
      ["load", 1],
      ["use", 1],
      ["round-end", 1],
      ["load", 2],
      ["use", 2],
      ["round-end", 2],
    ],
  );
});

test("a failed append does not publish replayed state", async () => {
  let failAppend = false;
  const { api } = memoryFiles();
  const append = api.append;
  api.append = async (...args) => {
    if (failAppend) throw new Error("write failed");
    return append(...args);
  };
  const first = await opener(api);
  const second = await opener(api);
  await first.record({ type: "round-end" });

  failAppend = true;
  await assert.rejects(second.record({ type: "round-end" }), /write failed/);
  assert.deepEqual(second.list(), []);

  failAppend = false;
  assert.equal((await second.record({ type: "round-end" })).round, 2);
  assert.deepEqual(
    second.list().map(({ round }) => round),
    [1, 2],
  );
});

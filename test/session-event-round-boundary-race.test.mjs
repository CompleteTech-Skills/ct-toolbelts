import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function deferred() {
  let resolvePromise;
  const promise = new Promise((done) => {
    resolvePromise = done;
  });
  return { promise, resolve: resolvePromise };
}

function createEventFiles() {
  const contents = new Map();
  const locks = new Map();
  const lockPauses = [];
  return {
    contents,
    pauseNextLock() {
      const entered = deferred();
      const release = deferred();
      lockPauses.push({ entered, release });
      return { entered: entered.promise, release: release.resolve };
    },
    files: {
      async mkdir() {},
      async read(path) {
        return contents.get(path) ?? null;
      },
      async append(path, text) {
        contents.set(path, (contents.get(path) ?? "") + text);
      },
      async truncate(path, byteLength) {
        contents.set(
          path,
          Buffer.from(contents.get(path) ?? "")
            .subarray(0, byteLength)
            .toString(),
        );
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let releaseLock;
        const current = new Promise((done) => {
          releaseLock = done;
        });
        locks.set(path, current);
        await previous;
        const pause = lockPauses.shift();
        try {
          if (pause) {
            pause.entered.resolve();
            await pause.release.promise;
          }
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          releaseLock();
        }
      },
    },
  };
}

const root = resolve(join(tmpdir(), "session-event-round-boundary-race"));
const item = Object.freeze({ kind: "skill", id: "synthetic-boundary-skill" });

function pathFor(sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function open(files, sessionId) {
  let tick = 0;
  return openSessionEvents({
    root,
    sessionId,
    files,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
}

function parseHistory(contents, path) {
  return contents
    .get(path)
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function assertConversationFree(history, raw) {
  const sentinels = [
    "SYNTHETIC_PROMPT_TEXT",
    "SYNTHETIC_RESPONSE_TEXT",
    "SYNTHETIC_TOOL_OUTPUT",
  ];
  for (const event of history) {
    const keys = Object.keys(event).sort();
    assert.deepEqual(
      keys,
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"],
    );
  }
  for (const sentinel of sentinels) assert.equal(raw.includes(sentinel), false);
}

test("first use and round end commit to the round determined by shared lock order", async (t) => {
  await t.test("round end owns the lock first", async () => {
    const store = createEventFiles();
    const sessionId = "round-end-lock-first";
    const first = await open(store.files, sessionId);
    const second = await open(store.files, sessionId);
    await first.record({ type: "load", item, cause: "user" });

    const gate = store.pauseNextLock();
    const roundEnd = first.record({ type: "round-end" });
    await gate.entered;
    const firstUse = second.record({ type: "use", item });
    gate.release();

    assert.equal((await roundEnd).round, 1);
    assert.equal((await firstUse).round, 2);
    const reopened = await open(store.files, sessionId);
    const history = reopened.list();
    assert.deepEqual(
      history.map(({ type, round }) => [type, round]),
      [
        ["load", 1],
        ["round-end", 1],
        ["use", 2],
      ],
    );
    assertConversationFree(history, store.contents.get(pathFor(sessionId)));
  });

  await t.test("first use owns the lock first", async () => {
    const store = createEventFiles();
    const sessionId = "first-use-lock-first";
    const first = await open(store.files, sessionId);
    const second = await open(store.files, sessionId);
    await first.record({ type: "load", item, cause: "user" });

    const gate = store.pauseNextLock();
    const firstUse = first.record({ type: "use", item });
    await gate.entered;
    const roundEnd = second.record({ type: "round-end" });
    gate.release();

    assert.equal((await firstUse).round, 1);
    assert.equal((await roundEnd).round, 1);
    const reopened = await open(store.files, sessionId);
    assert.deepEqual(
      reopened.list().map(({ type, round }) => [type, round]),
      [
        ["load", 1],
        ["use", 1],
        ["round-end", 1],
      ],
    );
    assertConversationFree(
      reopened.list(),
      store.contents.get(pathFor(sessionId)),
    );
  });

  await t.test(
    "simultaneous first-use reports straddling a boundary write once",
    async () => {
      const store = createEventFiles();
      const sessionId = "duplicate-use-across-boundary";
      const first = await open(store.files, sessionId);
      const second = await open(store.files, sessionId);
      await first.record({ type: "load", item, cause: "user" });

      const gate = store.pauseNextLock();
      const beforeBoundary = first.record({ type: "use", item });
      await gate.entered;
      const roundEnd = second.record({ type: "round-end" });
      const afterBoundary = second.record({ type: "use", item });
      gate.release();

      assert.equal((await beforeBoundary).round, 1);
      assert.equal((await roundEnd).round, 1);
      assert.equal(await afterBoundary, null);
      const reopened = await open(store.files, sessionId);
      const history = reopened.list();
      assert.deepEqual(
        history.map(({ type, round }) => [type, round]),
        [
          ["load", 1],
          ["use", 1],
          ["round-end", 1],
        ],
      );
      assertConversationFree(history, store.contents.get(pathFor(sessionId)));
    },
  );
});

test("round end preserves use lifetime while unload and automatic reload allow an unused item first use", async () => {
  const store = createEventFiles();
  const sessionId = "round-and-reload-lifetimes";
  const usedItem = { kind: "tool", id: "synthetic-used-tool" };
  const reloadedItem = { kind: "skill", id: "synthetic-reloaded-skill" };
  const events = await open(store.files, sessionId);
  await events.record({ type: "load", item: usedItem, cause: "user" });
  await events.record({ type: "use", item: usedItem });
  await events.record({ type: "load", item: reloadedItem, cause: "user" });
  await events.record({ type: "round-end" });

  const reopened = await open(store.files, sessionId);
  assert.equal(await reopened.record({ type: "use", item: usedItem }), null);
  assert.equal(
    (await reopened.record({ type: "unload", item: reloadedItem })).round,
    2,
  );
  const reload = await reopened.record({
    type: "load",
    item: reloadedItem,
    cause: "automatic",
  });
  const firstUse = await reopened.record({ type: "use", item: reloadedItem });
  assert.equal(reload.round, 2);
  assert.equal(reload.cause, "automatic");
  assert.equal(firstUse.round, 2);

  const final = await open(store.files, sessionId);
  const history = final.list();
  const raw = store.contents.get(pathFor(sessionId));
  assert.deepEqual(
    history
      .filter(
        ({ type }) =>
          type === "load" ||
          type === "use" ||
          type === "round-end" ||
          type === "unload",
      )
      .map(({ type, item: eventItem, cause, round }) => [
        type,
        eventItem?.id,
        cause,
        round,
      ]),
    [
      ["load", usedItem.id, "user", 1],
      ["use", usedItem.id, undefined, 1],
      ["load", reloadedItem.id, "user", 1],
      ["round-end", undefined, undefined, 1],
      ["unload", reloadedItem.id, undefined, 2],
      ["load", reloadedItem.id, "automatic", 2],
      ["use", reloadedItem.id, undefined, 2],
    ],
  );
  assertConversationFree(history, raw);
});

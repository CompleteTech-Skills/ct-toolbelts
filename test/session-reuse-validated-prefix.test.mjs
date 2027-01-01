import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const memoryRoot = resolve(tmpdir(), "session-reuse-validated-prefix-memory");
const sessionPath = (id) =>
  join(memoryRoot, `${createHash("sha256").update(id).digest("hex")}.jsonl`);

function createMemoryFiles(hooks = {}) {
  const files = new Map();
  const locks = new Map();
  const ops = [];
  return {
    files,
    ops,
    api: {
      async mkdir() {},
      async read(path) {
        ops.push("read");
        if (hooks.read) return hooks.read(path, files);
        return files.get(path) ?? null;
      },
      async truncate(path, length) {
        ops.push("truncate");
        if (hooks.truncate) await hooks.truncate(path, length, files);
        const current = files.get(path) ?? "";
        files.set(
          path,
          Buffer.from(current, "utf8").subarray(0, length).toString("utf8"),
        );
      },
      async append(path, text) {
        ops.push("append");
        if (hooks.append) await hooks.append(path, text, files);
        files.set(path, (files.get(path) ?? "") + text);
      },
      async withLock(path, action) {
        ops.push("lock-enter");
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((res) => {
          release = res;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          ops.push("lock-exit");
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function createClock(startSeconds = 0) {
  let tick = startSeconds;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function jsonLine(event) {
  return `${JSON.stringify(event)}\n`;
}

async function countJsonParses(action) {
  const original = JSON.parse;
  let count = 0;
  JSON.parse = function (...args) {
    count++;
    return original.apply(this, args);
  };
  try {
    const result = await action();
    return { count, result };
  } finally {
    JSON.parse = original;
  }
}

test("long log reuses validated prefix on local record, unchanged refresh, and foreign append", async () => {
  const memory = createMemoryFiles();
  const sessionId = "long-log";
  const path = sessionPath(sessionId);
  const now = createClock();

  const historyLines = [];
  for (let i = 0; i < 60; i++) {
    const item = { kind: "skill", id: `skill-${String(i).padStart(3, "0")}` };
    historyLines.push(
      jsonLine({
        type: "load",
        item,
        cause: i % 2 === 0 ? "user" : "automatic",
        time: now().toISOString(),
        round: i + 1,
      }),
    );
    historyLines.push(
      jsonLine({
        type: "use",
        item,
        time: now().toISOString(),
        round: i + 1,
      }),
    );
    historyLines.push(
      jsonLine({
        type: "round-end",
        time: now().toISOString(),
        round: i + 1,
      }),
    );
  }
  const initialCount = historyLines.length; // 180 records
  memory.files.set(path, historyLines.join(""));

  const opened = await countJsonParses(() =>
    openSessionEvents({
      root: memoryRoot,
      sessionId,
      files: memory.api,
      now,
    }),
  );
  assert.equal(opened.count, initialCount);
  const handle = opened.result;
  assert.equal(handle.list().length, initialCount);

  // Local record on an unchanged file parses zero historical lines.
  const localItem = { kind: "tool", id: "tool-local" };
  const rec1 = await countJsonParses(() =>
    handle.record({ type: "load", item: localItem, cause: "user" }),
  );
  assert.equal(rec1.count, 0);
  assert.equal(rec1.result?.round, 61);

  // Second local record (use) also parses zero historical lines.
  const rec2 = await countJsonParses(() =>
    handle.record({ type: "use", item: localItem }),
  );
  assert.equal(rec2.count, 0);
  assert.equal(handle.list().length, initialCount + 2);

  // Refresh with no change parses zero lines.
  const refSame = await countJsonParses(() => handle.refresh());
  assert.equal(refSame.count, 0);
  assert.equal(refSame.result.length, initialCount + 2);

  // Foreign append adds two records; refresh parses only those two.
  const foreignItem = { kind: "belt", id: "belt-foreign" };
  const foreignText =
    jsonLine({
      type: "load",
      item: foreignItem,
      cause: "automatic",
      time: now().toISOString(),
      round: 61,
    }) +
    jsonLine({
      type: "use",
      item: foreignItem,
      time: now().toISOString(),
      round: 61,
    });
  memory.files.set(path, memory.files.get(path) + foreignText);

  const refForeign = await countJsonParses(() => handle.refresh());
  assert.equal(refForeign.count, 2);
  assert.ok(refForeign.count < initialCount);
  assert.equal(refForeign.result.length, initialCount + 4);
});

test("two handles alternate records and only parse each other's suffix", async () => {
  const memory = createMemoryFiles();
  const sessionId = "two-handles";
  const now = createClock();
  const skill = { kind: "skill", id: "alpha" };
  const tool = { kind: "tool", id: "beta" };

  const a = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const b = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });

  // Seed history through A.
  for (let i = 0; i < 10; i++) {
    const item = { kind: "skill", id: `seed-${i}` };
    await a.record({ type: "load", item, cause: "user" });
    await a.record({ type: "unload", item });
  }
  const seedLen = 20;

  // B refreshes and validates all 20 seeded records once.
  const bFirst = await countJsonParses(() => b.refresh());
  assert.equal(bFirst.count, seedLen);

  // A records 2 events; B records 1 event -> B parses only A's 2 events.
  await a.record({ type: "load", item: skill, cause: "user" });
  await a.record({ type: "use", item: skill });

  const bDup = await countJsonParses(() =>
    b.record({ type: "use", item: skill }),
  );
  assert.equal(bDup.count, 2);
  assert.equal(bDup.result, null);

  // B records a new load; A refreshes and parses only B's 1 event.
  const bLoad = await countJsonParses(() =>
    b.record({ type: "load", item: tool, cause: "automatic" }),
  );
  assert.equal(bLoad.count, 0);

  const aRefresh = await countJsonParses(() => a.refresh());
  assert.equal(aRefresh.count, 1);
  assert.equal(aRefresh.result.length, seedLen + 3);
  assert.deepEqual(a.list(), b.list());
});

test("foreign append suffix enforces round, loaded, and JSON checks without publishing invalid state", async () => {
  const memory = createMemoryFiles();
  const sessionId = "suffix-checks";
  const path = sessionPath(sessionId);
  const now = createClock();
  const skill = { kind: "skill", id: "check-skill" };

  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  await handle.record({ type: "load", item: skill, cause: "user" });
  const baseText = memory.files.get(path);
  const baseList = handle.list();

  // Bad round in foreign append.
  memory.files.set(
    path,
    baseText +
      jsonLine({
        type: "use",
        item: skill,
        time: now().toISOString(),
        round: 99,
      }),
  );
  await assert.rejects(() => handle.refresh(), TypeError);
  assert.deepEqual(handle.list(), baseList);

  // Use of unloaded item in foreign append.
  memory.files.set(
    path,
    baseText +
      jsonLine({
        type: "use",
        item: { kind: "tool", id: "unloaded" },
        time: now().toISOString(),
        round: 1,
      }),
  );
  await assert.rejects(() => handle.refresh(), TypeError);
  assert.deepEqual(handle.list(), baseList);

  // Extra blank line in foreign append.
  memory.files.set(path, baseText + "\n");
  await assert.rejects(() => handle.refresh(), TypeError);
  assert.deepEqual(handle.list(), baseList);

  // Invalid JSON complete line in foreign append.
  memory.files.set(path, baseText + "{not-json}\n");
  await assert.rejects(() => handle.refresh(), TypeError);
  assert.deepEqual(handle.list(), baseList);

  // Restore clean file; handle still reuses its validated prefix and records normally.
  memory.files.set(path, baseText);
  const used = await countJsonParses(() =>
    handle.record({ type: "use", item: skill }),
  );
  assert.equal(used.count, 0);
  assert.equal(used.result?.type, "use");
  assert.equal(handle.list().length, 2);
});

test("truncation, equal-length replacement, and unterminated boundary fall back to full validation", async () => {
  const memory = createMemoryFiles();
  const sessionId = "fallback-cases";
  const path = sessionPath(sessionId);
  const now = createClock();
  const itemA = { kind: "skill", id: "item-a" };
  const itemB = { kind: "skill", id: "item-b" };

  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  await handle.record({ type: "load", item: itemA, cause: "user" });
  await handle.record({ type: "use", item: itemA });
  await handle.record({ type: "round-end" });
  const threeLines = memory.files.get(path);

  // Equal-length replacement (same char/byte length: "item-a" -> "item-b")
  // turns load(item-a) into load(item-b) while use(item-a) stays, so full validation rejects it.
  const firstLine = threeLines.split("\n")[0];
  const rest = threeLines.slice(firstLine.length);
  const replacedInvalid = firstLine.replace("item-a", "item-b") + rest;
  assert.equal(replacedInvalid.length, threeLines.length);
  memory.files.set(path, replacedInvalid);
  const badReplace = await countJsonParses(() =>
    handle.refresh().catch((err) => err),
  );
  assert.ok(badReplace.result instanceof TypeError);
  assert.equal(badReplace.count, 3);
  assert.equal(handle.list().length, 3);

  // Valid equal-length replacement (timestamp digit changed on first line).
  const replacedValid = threeLines.replace("00:00:00.000Z", "00:00:00.001Z");
  assert.equal(replacedValid.length, threeLines.length);
  memory.files.set(path, replacedValid);
  const goodReplace = await countJsonParses(() => handle.refresh());
  assert.equal(goodReplace.count, 3);
  assert.equal(goodReplace.result[0].time, "2026-01-01T00:00:00.001Z");

  // Truncation (drop last line) falls back to full validation.
  const truncated = replacedValid
    .split("\n")
    .slice(0, 2)
    .map((line) => `${line}\n`)
    .join("");
  memory.files.set(path, truncated);
  const truncRun = await countJsonParses(() => handle.refresh());
  assert.equal(truncRun.count, 2);
  assert.equal(truncRun.result.length, 2);

  // Unterminated boundary (valid JSON line without trailing newline).
  const unterminatedLine = JSON.stringify({
    type: "round-end",
    time: now().toISOString(),
    round: 1,
  });
  memory.files.set(path, truncated + unterminatedLine);
  const firstUnterminated = await countJsonParses(() => handle.refresh());
  // Reused the 2-line validated prefix and parsed only the 3rd unterminated line.
  assert.equal(firstUnterminated.count, 1);
  assert.equal(firstUnterminated.result.length, 3);

  // Because the previous boundary was unterminated, next refresh must fall back to full validation.
  const afterUnterminated = await countJsonParses(() => handle.refresh());
  assert.equal(afterUnterminated.count, 3);
  assert.equal(afterUnterminated.result.length, 3);

  // Recording adds the missing newline separator and restores a complete reusable prefix.
  await handle.record({ type: "load", item: itemB, cause: "user" });
  const afterRecord = await countJsonParses(() => handle.refresh());
  assert.equal(afterRecord.count, 0);
  assert.equal(afterRecord.result.length, 4);
});

test("torn last line reuses complete prefix, defers truncation until validation, and handles truncate failure", async () => {
  let failTruncate = false;
  const memory = createMemoryFiles({
    async truncate() {
      if (failTruncate) throw new Error("disk full on truncate");
    },
  });
  const sessionId = "torn-last-line";
  const path = sessionPath(sessionId);
  const now = createClock();
  const item = { kind: "skill", id: "torn-skill" };

  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  await handle.record({ type: "load", item, cause: "user" });
  await handle.record({ type: "use", item });
  const cleanPrefix = memory.files.get(path);
  const cleanEvents = handle.list();

  // Invalid complete line + torn fragment: must fail validation without truncating.
  const badComplete = jsonLine({
    type: "round-end",
    time: now().toISOString(),
    round: 99,
  });
  const torn = '{"type":"load","item":{"kind":"sk';
  memory.files.set(path, cleanPrefix + badComplete + torn);
  const opsBeforeBad = memory.ops.filter((op) => op === "truncate").length;
  await assert.rejects(() => handle.refresh(), TypeError);
  assert.equal(
    memory.ops.filter((op) => op === "truncate").length,
    opsBeforeBad,
  );
  assert.deepEqual(handle.list(), cleanEvents);

  // Valid complete line + torn fragment, with truncate failure: must not publish state.
  const validLine = jsonLine({
    type: "round-end",
    time: now().toISOString(),
    round: 1,
  });
  memory.files.set(path, cleanPrefix + validLine + torn);
  failTruncate = true;
  await assert.rejects(() => handle.refresh(), /disk full on truncate/);
  assert.deepEqual(handle.list(), cleanEvents);

  // Retry after truncate recovers: reuses the 2-line prefix, parses only validLine + torn.
  failTruncate = false;
  const recovered = await countJsonParses(() => handle.refresh());
  assert.equal(recovered.count, 2);
  assert.equal(recovered.result.length, 3);
  assert.equal(memory.files.get(path), cleanPrefix + validLine);

  // Prefix is now clean and reusable.
  const settled = await countJsonParses(() => handle.refresh());
  assert.equal(settled.count, 0);
});

test("write failure does not publish state and retry succeeds", async () => {
  let failAppend = false;
  const memory = createMemoryFiles({
    async append() {
      if (failAppend) throw new Error("write failed");
    },
  });
  const sessionId = "write-failure-retry";
  const path = sessionPath(sessionId);
  const now = createClock();
  const skill = { kind: "skill", id: "retry-skill" };
  const foreign = { kind: "tool", id: "foreign-tool" };

  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  await handle.record({ type: "load", item: skill, cause: "user" });
  const beforeText = memory.files.get(path);
  const beforeList = handle.list();

  // Foreign append arrives just before a local record whose write fails.
  const foreignLine = jsonLine({
    type: "load",
    item: foreign,
    cause: "automatic",
    time: now().toISOString(),
    round: 1,
  });
  memory.files.set(path, beforeText + foreignLine);

  failAppend = true;
  await assert.rejects(
    () => handle.record({ type: "use", item: skill }),
    /write failed/,
  );
  // Neither the failed local write nor the unseen foreign line was published.
  assert.deepEqual(handle.list(), beforeList);
  assert.equal(memory.files.get(path), beforeText + foreignLine);

  // Retry succeeds; only the foreign line is parsed (validated prefix reused).
  failAppend = false;
  const retry = await countJsonParses(() =>
    handle.record({ type: "use", item: skill }),
  );
  assert.equal(retry.count, 1);
  assert.equal(retry.result?.type, "use");
  assert.equal(handle.list().length, 3);
  assert.equal(handle.list()[1].item.id, "foreign-tool");
  assert.equal(handle.list()[2].item.id, "retry-skill");
});

test("rejects conversation text fields and keeps event schema minimal", async () => {
  const memory = createMemoryFiles();
  const sessionId = "no-conversation-text";
  const now = createClock();
  const skill = { kind: "skill", id: "clean-skill" };

  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  await handle.record({ type: "load", item: skill, cause: "user" });

  await assert.rejects(
    () =>
      handle.record({
        type: "use",
        item: skill,
        text: "private conversation content",
      }),
    TypeError,
  );
  assert.equal(handle.list().length, 1);
  assert.deepEqual(Object.keys(handle.list()[0]).sort(), [
    "cause",
    "item",
    "round",
    "time",
    "type",
  ]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const skillA = { kind: "skill", id: "skill-a" };
const skillB = { kind: "skill", id: "skill-b" };
const toolA = { kind: "tool", id: "tool-a" };
const memoryRoot = resolve(tmpdir(), "reuse-validated-event-prefix-memory");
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
        files.set(
          path,
          Buffer.from(files.get(path)).subarray(0, length).toString("utf8"),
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

async function countParsedRecords(action) {
  const originalParse = JSON.parse;
  let count = 0;
  JSON.parse = function (...args) {
    count++;
    return originalParse.apply(this, args);
  };
  try {
    const result = await action();
    return { count, result };
  } finally {
    JSON.parse = originalParse;
  }
}

function assertConversationFreeEvent(event) {
  const allowed =
    event.type === "round-end"
      ? ["type", "time", "round"]
      : event.type === "load"
        ? ["type", "item", "cause", "time", "round"]
        : ["type", "item", "time", "round"];
  assert.deepEqual(Object.keys(event).sort(), allowed.sort());
  if ("item" in event) {
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
  }
}

test("single handle steady growth reuses validated prefix without re-parsing", async () => {
  const memory = createMemoryFiles();
  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId: "steady-single",
    files: memory.api,
    now: createClock(),
  });

  const stepCounts = [];
  for (let i = 0; i < 6; i++) {
    const item = { kind: "skill", id: `item-${i}` };
    stepCounts.push(
      (
        await countParsedRecords(() =>
          handle.record({ type: "load", item, cause: "user" }),
        )
      ).count,
    );
    stepCounts.push(
      (await countParsedRecords(() => handle.record({ type: "use", item })))
        .count,
    );
    stepCounts.push(
      (await countParsedRecords(() => handle.record({ type: "round-end" })))
        .count,
    );
  }

  // Every append on the same handle sees the exact prefix it already published.
  assert.deepEqual(
    stepCounts,
    Array.from({ length: 18 }, () => 0),
  );
  assert.equal(handle.list().length, 18);

  // Refreshing an unchanged log parses zero records.
  const unchanged = await countParsedRecords(() => handle.refresh());
  assert.equal(unchanged.count, 0);
  assert.equal(unchanged.result.length, 18);

  // On-disk format and fields stay intact and conversation-free.
  const raw = memory.files.get(sessionPath("steady-single"));
  assert.ok(raw.endsWith("\n"));
  const lines = raw.trimEnd().split("\n");
  assert.equal(lines.length, 18);
  for (const line of lines) {
    assertConversationFreeEvent(JSON.parse(line));
  }
});

test("two injected handles alternating loads, first uses, automatic reloads, and round ends parse only new records", async () => {
  const memory = createMemoryFiles();
  const sessionId = "alternating-two-handles";
  const now = createClock();

  const handleA = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const handleB = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });

  // Round 1: handleA loads skill-a (user) -> 0 parsed (empty log).
  const r1LoadA = await countParsedRecords(() =>
    handleA.record({ type: "load", item: skillA, cause: "user" }),
  );
  assert.equal(r1LoadA.count, 0);
  assert.equal(r1LoadA.result.cause, "user");

  // handleB records first use of skill-a -> parses only handleA's 1 new load.
  const r1UseA = await countParsedRecords(() =>
    handleB.record({ type: "use", item: skillA }),
  );
  assert.equal(r1UseA.count, 1);
  assert.equal(r1UseA.result.type, "use");

  // handleA records duplicate use -> parses only handleB's 1 new use, returns null.
  const r1DupUse = await countParsedRecords(() =>
    handleA.record({ type: "use", item: skillA }),
  );
  assert.equal(r1DupUse.count, 1);
  assert.equal(r1DupUse.result, null);

  // handleB records automatic reload of tool-a -> parses 0 (handleB already published up to r1UseA).
  const r1AutoB = await countParsedRecords(() =>
    handleB.record({ type: "load", item: toolA, cause: "automatic" }),
  );
  assert.equal(r1AutoB.count, 0);
  assert.equal(r1AutoB.result.cause, "automatic");

  // handleA records round-end -> parses only handleB's 1 new automatic load.
  const r1EndA = await countParsedRecords(() =>
    handleA.record({ type: "round-end" }),
  );
  assert.equal(r1EndA.count, 1);
  assert.equal(r1EndA.result.round, 1);

  // Round 2: grow further and verify handleB parses only handleA's 1 new round-end.
  const r2LoadB = await countParsedRecords(() =>
    handleB.record({ type: "load", item: skillB, cause: "user" }),
  );
  assert.equal(r2LoadB.count, 1);
  assert.equal(r2LoadB.result.round, 2);

  // handleA records first use of tool-a -> parses only handleB's 1 new load.
  const r2UseToolA = await countParsedRecords(() =>
    handleA.record({ type: "use", item: toolA }),
  );
  assert.equal(r2UseToolA.count, 1);
  assert.equal(r2UseToolA.result.round, 2);

  // handleB refreshes -> parses only handleA's 1 new use.
  const bRefresh = await countParsedRecords(() => handleB.refresh());
  assert.equal(bRefresh.count, 1);
  assert.equal(bRefresh.result.length, 6);

  // Extra fields are rejected without mutating handle state or disk.
  await assert.rejects(
    handleA.record({ type: "round-end", note: "conversation text" }),
    /Invalid session event/,
  );
  assert.equal(
    memory.files.get(sessionPath(sessionId)).trimEnd().split("\n").length,
    6,
  );

  // Fresh handle matches both handles completely.
  const fresh = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  assert.deepEqual(handleB.list(), fresh.list());
  assert.deepEqual(await handleA.refresh(), fresh.list());
  for (const event of fresh.list()) {
    assertConversationFreeEvent(event);
  }
});

test("equal-length replacement triggers full replay instead of reusing cached prefix", async () => {
  const memory = createMemoryFiles();
  const sessionId = "equal-length-replacement";
  const filePath = sessionPath(sessionId);
  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now: createClock(),
  });

  await handle.record({ type: "load", item: skillA, cause: "user" });
  await handle.record({ type: "round-end" });
  await handle.record({ type: "round-end" });

  const original = memory.files.get(filePath);
  const replaced = original.replace('"skill-a"', '"skill-b"');
  assert.equal(replaced.length, original.length);
  assert.notEqual(replaced, original);
  memory.files.set(filePath, replaced);

  const refreshed = await countParsedRecords(() => handle.refresh());
  // Full replay must parse all 3 records because the prefix changed.
  assert.equal(refreshed.count, 3);
  assert.equal(refreshed.result[0].item.id, "skill-b");
  assert.equal(handle.list()[0].item.id, "skill-b");
});

test("shortening the log triggers full replay and updates state", async () => {
  const memory = createMemoryFiles();
  const sessionId = "shortened-log";
  const filePath = sessionPath(sessionId);
  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now: createClock(),
  });

  await handle.record({ type: "load", item: skillA, cause: "user" });
  await handle.record({ type: "round-end" });
  await handle.record({ type: "round-end" });

  const lines = memory.files.get(filePath).trimEnd().split("\n");
  memory.files.set(filePath, `${lines[0]}\n`);

  const refreshed = await countParsedRecords(() => handle.refresh());
  assert.equal(refreshed.count, 1);
  assert.equal(refreshed.result.length, 1);
  assert.equal(handle.list().length, 1);

  const next = await handle.record({ type: "round-end" });
  assert.equal(next.round, 1);
});

test("missing final newline is treated as an uncertain tail and replays fully until terminated", async () => {
  const memory = createMemoryFiles();
  const sessionId = "missing-final-newline";
  const filePath = sessionPath(sessionId);
  const firstEvent = {
    type: "load",
    item: skillA,
    cause: "user",
    time: "2026-01-01T00:00:00.000Z",
    round: 1,
  };
  const secondEvent = {
    type: "round-end",
    time: "2026-01-01T00:00:01.000Z",
    round: 1,
  };
  // Seed log with no trailing newline.
  memory.files.set(
    filePath,
    `${JSON.stringify(firstEvent)}\n${JSON.stringify(secondEvent)}`,
  );

  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now: createClock(2),
  });
  assert.equal(handle.list().length, 2);

  // Because the boundary was uncertain, refresh must replay both records again.
  const firstRefresh = await countParsedRecords(() => handle.refresh());
  assert.equal(firstRefresh.count, 2);

  // Recording inserts a newline separator and produces a newline-terminated log.
  const third = await handle.record({ type: "round-end" });
  assert.equal(third.round, 2);
  const raw = memory.files.get(filePath);
  assert.ok(raw.endsWith("\n"));
  assert.equal(raw.trimEnd().split("\n").length, 3);

  // Once newline-terminated, steady-growth refresh parses zero records.
  const steadyRefresh = await countParsedRecords(() => handle.refresh());
  assert.equal(steadyRefresh.count, 0);
});

test("torn write triggers full replay, truncates only the incomplete fragment, and keeps prefix reuse working", async () => {
  const memory = createMemoryFiles();
  const sessionId = "torn-write";
  const filePath = sessionPath(sessionId);
  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now: createClock(),
  });

  await handle.record({ type: "load", item: skillA, cause: "user" });
  await handle.record({ type: "round-end" });
  const validPrefix = memory.files.get(filePath);

  // Append a torn final line.
  memory.files.set(filePath, `${validPrefix}{"type":"load","item":{"kind":`);

  const refreshed = await countParsedRecords(() => handle.refresh());
  // Full replay attempts the 2 complete records + 1 torn fragment (3 JSON.parse calls).
  assert.equal(refreshed.count, 3);
  assert.equal(memory.files.get(filePath), validPrefix);
  assert.equal(handle.list().length, 2);

  // Next refresh reuses the recovered complete prefix (0 parsed records).
  const steady = await countParsedRecords(() => handle.refresh());
  assert.equal(steady.count, 0);

  // Next append succeeds on round 2 without re-parsing.
  const next = await countParsedRecords(() =>
    handle.record({ type: "round-end" }),
  );
  assert.equal(next.count, 0);
  assert.equal(next.result.round, 2);
});

test("append that reports failure after writing does not publish cached state and reconciles on next read", async () => {
  for (const partial of [false, true]) {
    const memory = createMemoryFiles();
    const sessionId = `append-fails-after-write-${partial}`;
    const originalAppend = memory.api.append;
    let failNext = false;
    memory.api.append = async (path, text) => {
      if (failNext) {
        failNext = false;
        const written = partial ? text.slice(0, 10) : text;
        memory.files.set(path, (memory.files.get(path) ?? "") + written);
        throw new Error("reported write failure");
      }
      await originalAppend(path, text);
    };

    const handle = await openSessionEvents({
      root: memoryRoot,
      sessionId,
      files: memory.api,
      now: createClock(),
    });

    await handle.record({ type: "load", item: skillA, cause: "user" });
    assert.equal(handle.list().length, 1);

    failNext = true;
    await assert.rejects(
      handle.record({ type: "round-end" }),
      /reported write failure/,
    );
    // Cached state must not publish the failed append.
    assert.equal(handle.list().length, 1);

    // Reconcile via refresh.
    const reconciled = await countParsedRecords(() => handle.refresh());
    if (partial) {
      // Torn tail forces full replay (1 valid + 1 torn = 2 parses) and truncation.
      assert.equal(reconciled.count, 2);
      assert.equal(reconciled.result.length, 1);
    } else {
      // Full record was already written: prefix matches, so only 1 new record is parsed.
      assert.equal(reconciled.count, 1);
      assert.equal(reconciled.result.length, 2);
    }

    // Subsequent record continues cleanly from reconciled state with 0 extra parses.
    const next = await countParsedRecords(() =>
      handle.record({ type: "round-end" }),
    );
    assert.equal(next.count, 0);
    assert.equal(next.result.round, partial ? 1 : 2);
  }
});

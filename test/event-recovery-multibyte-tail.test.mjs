import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const root = resolve(join(tmpdir(), "event-recovery-multibyte-tail-synthetic"));
const sessionId = "synthetic-multibyte-tail-session";

const userSkill = { kind: "skill", id: "caf\u00e9-\u03b1" };
const autoTool = { kind: "tool", id: "\u5de5\u5177-\u4e2d" };
const recoveryBelt = { kind: "belt", id: "b\u00e9-\u7a33-\u{1f680}" };
const interruptedItem = { kind: "skill", id: "t\u00e9-\u5c3e-\u{1f9f5}" };

function sessionPath(id = sessionId) {
  return join(root, `${createHash("sha256").update(id).digest("hex")}.jsonl`);
}

function makeClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(Date.UTC(2027, 0, 1, 0, 0, tick++));
}

function createDisposableEventFiles() {
  const buffers = new Map();
  const locks = new Map();
  const truncations = [];
  const appends = [];
  let interruptAt = null;

  const files = {
    async mkdir() {},
    async read(path) {
      const data = buffers.get(path);
      return data ? data.toString("utf8") : null;
    },
    async append(path, text) {
      const encoded = Buffer.from(text, "utf8");
      const current = buffers.get(path) ?? Buffer.alloc(0);
      if (interruptAt !== null) {
        const cut = interruptAt;
        interruptAt = null;
        assert.ok(
          cut > 0 && cut < encoded.length,
          `expected interrupt offset in (0, ${encoded.length}), got ${cut}`,
        );
        buffers.set(path, Buffer.concat([current, encoded.subarray(0, cut)]));
        appends.push({ path, bytesWritten: cut, interrupted: true });
        throw new Error("synthetic interrupted append");
      }
      buffers.set(path, Buffer.concat([current, encoded]));
      appends.push({ path, bytesWritten: encoded.length, interrupted: false });
    },
    async truncate(path, byteLength) {
      assert.ok(
        Number.isSafeInteger(byteLength) && byteLength >= 0,
        "truncate byteLength must be a non-negative integer",
      );
      truncations.push({ path, byteLength });
      const current = buffers.get(path) ?? Buffer.alloc(0);
      buffers.set(path, current.subarray(0, byteLength));
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((done) => {
        release = done;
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
  };

  return {
    files,
    truncations,
    appends,
    interruptNextAppendAt(byteOffset) {
      interruptAt = byteOffset;
    },
    raw(path) {
      const data = buffers.get(path);
      return data ? Buffer.from(data) : null;
    },
    setRaw(path, data) {
      buffers.set(path, Buffer.from(data));
    },
  };
}

function findBytes(buffer, text) {
  const needle = Buffer.from(text, "utf8");
  const index = buffer.indexOf(needle);
  assert.ok(index >= 0, `expected UTF-8 bytes for ${text}`);
  return { index, length: needle.length };
}

function openStore(store, clock, id = sessionId) {
  return openSessionEvents({
    root,
    sessionId: id,
    files: store.files,
    now: clock,
  });
}

test("interrupted multibyte load append recovers byte-accurately across successive byte positions", async (t) => {
  const sampleLine = `${JSON.stringify({
    type: "load",
    item: interruptedItem,
    cause: "automatic",
    time: new Date(Date.UTC(2027, 0, 1, 0, 0, 4)).toISOString(),
    round: 2,
  })}\n`;
  const sampleBytes = Buffer.from(sampleLine, "utf8");
  const twoByte = findBytes(sampleBytes, "\u00e9");
  const threeByte = findBytes(sampleBytes, "\u5c3e");
  const fourByte = findBytes(sampleBytes, "\u{1f9f5}");

  assert.equal(twoByte.length, 2);
  assert.equal(threeByte.length, 3);
  assert.equal(fourByte.length, 4);

  const positions = [
    ["inside 2-byte UTF-8 char (+1)", twoByte.index + 1, true],
    ["at start of 3-byte UTF-8 char", threeByte.index, false],
    ["inside 3-byte UTF-8 char (+1)", threeByte.index + 1, true],
    ["inside 3-byte UTF-8 char (+2)", threeByte.index + 2, true],
    ["at start of 4-byte UTF-8 char", fourByte.index, false],
    ["inside 4-byte UTF-8 char (+1)", fourByte.index + 1, true],
    ["inside 4-byte UTF-8 char (+2)", fourByte.index + 2, true],
    ["inside 4-byte UTF-8 char (+3)", fourByte.index + 3, true],
  ];

  for (const [label, cut, splitsCodePoint] of positions) {
    await t.test(label, async () => {
      const store = createDisposableEventFiles();
      const path = sessionPath();
      const writerClock = makeClock(0);
      const writer = await openStore(store, writerClock);

      await writer.record({ type: "load", item: userSkill, cause: "user" });
      await writer.record({ type: "use", item: userSkill });
      await writer.record({ type: "load", item: autoTool, cause: "automatic" });
      const roundOneEnd = await writer.record({ type: "round-end" });
      assert.equal(roundOneEnd?.round, 1);

      const completePrefix = store.raw(path);
      const completeEvents = writer.list();
      const secondReader = await openStore(store, makeClock(100));

      store.interruptNextAppendAt(cut);
      await assert.rejects(
        writer.record({
          type: "load",
          item: interruptedItem,
          cause: "automatic",
        }),
        /synthetic interrupted append/,
      );

      const damaged = store.raw(path);
      assert.equal(damaged.length, completePrefix.length + cut);
      assert.deepEqual(
        damaged.subarray(0, completePrefix.length),
        completePrefix,
      );
      if (splitsCodePoint) {
        assert.ok(
          damaged.toString("utf8").endsWith("\uFFFD"),
          "expected trailing replacement character for split UTF-8 sequence",
        );
      }

      const recovered = await openStore(store, makeClock(10));
      assert.deepEqual(store.truncations, [
        { path, byteLength: completePrefix.length },
      ]);
      assert.deepEqual(store.raw(path), completePrefix);
      assert.deepEqual(recovered.list(), completeEvents);

      // Load causes and first-use suppression hold immediately after recovery.
      assert.equal(
        recovered.list().find((event) => event.item?.id === userSkill.id)
          ?.cause,
        "user",
      );
      assert.equal(
        recovered.list().find((event) => event.item?.id === autoTool.id)?.cause,
        "automatic",
      );
      assert.equal(
        await recovered.record({ type: "use", item: userSkill }),
        null,
      );

      // Next successful appends after recovery advance round 2 -> 3 cleanly.
      const loadedBelt = await recovered.record({
        type: "load",
        item: recoveryBelt,
        cause: "user",
      });
      assert.equal(loadedBelt?.cause, "user");
      assert.equal(loadedBelt?.round, 2);

      const toolFirstUse = await recovered.record({
        type: "use",
        item: autoTool,
      });
      assert.equal(toolFirstUse?.round, 2);
      assert.equal(
        await recovered.record({ type: "use", item: autoTool }),
        null,
      );

      const roundTwoEnd = await recovered.record({ type: "round-end" });
      assert.equal(roundTwoEnd?.round, 2);

      const beltFirstUse = await recovered.record({
        type: "use",
        item: recoveryBelt,
      });
      assert.equal(beltFirstUse?.round, 3);

      // An independent reader sees the exact recovered and extended log.
      const independent = await openStore(store, makeClock(200));
      const finalRaw = store.raw(path);
      assert.deepEqual(
        Buffer.from(finalRaw.toString("utf8"), "utf8"),
        finalRaw,
      );
      assert.deepEqual(independent.list(), recovered.list());
      assert.deepEqual(store.truncations, [
        { path, byteLength: completePrefix.length },
      ]);
      assert.deepEqual(
        independent
          .list()
          .filter((event) => event.type === "use")
          .map((event) => [event.item.kind, event.item.id, event.round]),
        [
          ["skill", userSkill.id, 1],
          ["tool", autoTool.id, 2],
          ["belt", recoveryBelt.id, 3],
        ],
      );

      // A second reader opened before the interruption catches up via refresh().
      const refreshed = await secondReader.refresh();
      assert.deepEqual(refreshed, independent.list());
      assert.deepEqual(secondReader.list(), independent.list());
      assert.equal(
        await secondReader.record({ type: "use", item: recoveryBelt }),
        null,
      );
      assert.deepEqual(store.truncations, [
        { path, byteLength: completePrefix.length },
      ]);
    });
  }
});

test("second reader refresh repairs an interrupted multibyte use append near a round end", async () => {
  const store = createDisposableEventFiles();
  const path = sessionPath("synthetic-multibyte-use-refresh");
  const writer = await openStore(
    store,
    makeClock(0),
    "synthetic-multibyte-use-refresh",
  );

  await writer.record({ type: "load", item: userSkill, cause: "user" });
  await writer.record({ type: "load", item: autoTool, cause: "automatic" });
  const roundEnd = await writer.record({ type: "round-end" });
  assert.equal(roundEnd?.round, 1);

  const completePrefix = store.raw(path);
  const completeEvents = writer.list();
  const secondReader = await openStore(
    store,
    makeClock(100),
    "synthetic-multibyte-use-refresh",
  );

  const tornUseLine = `${JSON.stringify({
    type: "use",
    item: autoTool,
    time: new Date(Date.UTC(2027, 0, 1, 0, 0, 3)).toISOString(),
    round: 2,
  })}\n`;
  const threeByte = findBytes(Buffer.from(tornUseLine, "utf8"), "\u5de5");
  store.interruptNextAppendAt(threeByte.index + 2);

  await assert.rejects(
    writer.record({ type: "use", item: autoTool }),
    /synthetic interrupted append/,
  );
  assert.ok(store.raw(path).toString("utf8").endsWith("\uFFFD"));

  const repaired = await secondReader.refresh();
  assert.deepEqual(store.truncations, [
    { path, byteLength: completePrefix.length },
  ]);
  assert.deepEqual(store.raw(path), completePrefix);
  assert.deepEqual(repaired, completeEvents);

  // The interrupted use was discarded, so the next real use succeeds and later uses are suppressed.
  const firstUse = await secondReader.record({ type: "use", item: autoTool });
  assert.equal(firstUse?.round, 2);
  assert.equal(
    await secondReader.record({ type: "use", item: autoTool }),
    null,
  );

  const autoLoad = await secondReader.record({
    type: "load",
    item: interruptedItem,
    cause: "automatic",
  });
  assert.equal(autoLoad?.cause, "automatic");
  assert.equal(autoLoad?.round, 2);
  await secondReader.record({ type: "round-end" });

  const independent = await openStore(
    store,
    makeClock(200),
    "synthetic-multibyte-use-refresh",
  );
  assert.deepEqual(independent.list(), secondReader.list());
  assert.deepEqual(
    independent
      .list()
      .filter((event) => event.type === "load")
      .map((event) => [event.item.id, event.cause, event.round]),
    [
      [userSkill.id, "user", 1],
      [autoTool.id, "automatic", 1],
      [interruptedItem.id, "automatic", 2],
    ],
  );
  assert.deepEqual(
    independent
      .list()
      .filter((event) => event.type === "use")
      .map((event) => [event.item.id, event.round]),
    [[autoTool.id, 2]],
  );
});

test("reopening with corrupt interior record and torn multibyte tail refuses without truncating", async () => {
  const store = createDisposableEventFiles();
  const id = "synthetic-multibyte-refused-open";
  const path = sessionPath(id);
  const writer = await openStore(store, makeClock(0), id);

  await writer.record({ type: "load", item: userSkill, cause: "user" });
  await writer.record({ type: "round-end" });

  const badInterior = Buffer.from(
    `${JSON.stringify({
      type: "use",
      item: interruptedItem,
      time: new Date(Date.UTC(2027, 0, 1, 0, 0, 2)).toISOString(),
      round: 2,
    })}\n`,
    "utf8",
  );
  const tornTail = Buffer.from(
    `{"type":"load","item":{"kind":"skill","id":"t\u00e9-\u{1f9f5}`,
    "utf8",
  );
  const damaged = Buffer.concat([
    store.raw(path),
    badInterior,
    tornTail.subarray(0, tornTail.length - 1),
  ]);
  store.setRaw(path, damaged);

  await assert.rejects(
    openStore(store, makeClock(10), id),
    /Invalid session event/,
  );
  assert.deepEqual(store.truncations, []);
  assert.deepEqual(store.raw(path), damaged);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

function eventFiles() {
  const files = nodeEventFiles();
  return process.platform === "win32"
    ? {
        ...files,
        // Windows cannot verify the POSIX mode bits used by the default adapter.
        async mkdir(path) {
          await mkdir(path, { recursive: true });
        },
      }
    : files;
}

function deterministicClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function stamp(tick) {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, tick)).toISOString();
}

function journalPath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function expectedFieldsFor(type) {
  if (type === "load") return ["cause", "item", "round", "time", "type"];
  if (type === "use" || type === "unload")
    return ["item", "round", "time", "type"];
  if (type === "round-end") return ["round", "time", "type"];
  throw new Error(`Unexpected event type: ${type}`);
}

async function readDiskRows(path) {
  const text = await readFile(path, "utf8");
  assert.ok(text.endsWith("\n"), "journal must end with a newline");
  const lines = text.slice(0, -1).split(/\r?\n/);
  return lines.map((line) => {
    assert.ok(line.length > 0, "journal must not contain blank lines");
    return JSON.parse(line);
  });
}

function assertExactFieldSets(rows) {
  for (const row of rows) {
    assert.deepEqual(
      Object.keys(row).sort(),
      expectedFieldsFor(row.type),
      `unexpected field set for ${row.type}`,
    );
    if ("item" in row) {
      assert.deepEqual(
        Object.keys(row.item).sort(),
        ["id", "kind"],
        "unexpected field set for item",
      );
    }
  }
}

test("session event persistence round-trips escaped and supplementary item IDs against a ledger", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "event-escaped-identities-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = eventFiles();
  const sessionId = "synthetic-escaped-identities";
  const path = journalPath(root, sessionId);
  const now = deterministicClock(0);

  // Quotes, backslashes, accented letters, and supplementary characters (surrogate pairs).
  const quotedBackslashId = 'a"b\\c\\d"e';
  const accentedEmojiId = "caf\u00e9-\u00f1-\u{1f680}";
  const combinedId = 'p\\q"r-\u00e9-\u{10348}';
  const sharedSpellingId = 'twin\\"\u00e0-\u{1f9e9}';

  const beltQuoted = { kind: "belt", id: quotedBackslashId };
  const skillAccented = { kind: "skill", id: accentedEmojiId };
  const toolCombined = { kind: "tool", id: combinedId };
  const sharedSkill = { kind: "skill", id: sharedSpellingId };
  const sharedTool = { kind: "tool", id: sharedSpellingId };

  const allItems = [
    beltQuoted,
    skillAccented,
    toolCombined,
    sharedSkill,
    sharedTool,
  ];
  assert.equal(new Set(allItems.map((i) => `${i.kind}\0${i.id}`)).size, 5);

  // Verify IDs are legal and occupy different lengths in memory (UTF-16) vs UTF-8 vs JSON.
  for (const item of allItems) {
    assert.ok(item.id.length > 0 && item.id.length <= 300);
    assert.equal(/[\s\u0000-\u001f\u007f-\u009f]/u.test(item.id), false);
  }
  assert.notEqual(
    quotedBackslashId.length,
    JSON.stringify(quotedBackslashId).length,
  );
  assert.notEqual(
    accentedEmojiId.length,
    Buffer.byteLength(accentedEmojiId, "utf8"),
  );
  assert.notEqual(
    combinedId.length,
    Buffer.byteLength(JSON.stringify(combinedId), "utf8"),
  );
  assert.notEqual(sharedSpellingId.length, [...sharedSpellingId].length);

  // Hand-written event ledger matching exact deterministic timestamps and rounds.
  const ledger = [
    { type: "load", item: beltQuoted, cause: "user", time: stamp(0), round: 1 },
    {
      type: "load",
      item: skillAccented,
      cause: "automatic",
      time: stamp(1),
      round: 1,
    },
    {
      type: "load",
      item: sharedSkill,
      cause: "user",
      time: stamp(2),
      round: 1,
    },
    {
      type: "load",
      item: sharedTool,
      cause: "automatic",
      time: stamp(3),
      round: 1,
    },
    { type: "use", item: sharedSkill, time: stamp(4), round: 1 },
    {
      type: "load",
      item: toolCombined,
      cause: "automatic",
      time: stamp(5),
      round: 1,
    },
    { type: "use", item: beltQuoted, time: stamp(6), round: 1 },
    { type: "unload", item: skillAccented, time: stamp(7), round: 1 },
    { type: "round-end", time: stamp(8), round: 1 },
    // Empty round 2
    { type: "round-end", time: stamp(9), round: 2 },
    // Round 3: same spelling in tool kind stays distinct; unload/reload keeps session-wide first-use lifetime
    { type: "use", item: sharedTool, time: stamp(10), round: 3 },
    { type: "unload", item: beltQuoted, time: stamp(11), round: 3 },
    {
      type: "load",
      item: beltQuoted,
      cause: "user",
      time: stamp(12),
      round: 3,
    },
    { type: "use", item: toolCombined, time: stamp(13), round: 3 },
    { type: "unload", item: sharedSkill, time: stamp(14), round: 3 },
    { type: "round-end", time: stamp(15), round: 3 },
    // Empty round 4
    { type: "round-end", time: stamp(16), round: 4 },
    // Round 5 confirms round numbering continues accurately after empty rounds
    {
      type: "load",
      item: skillAccented,
      cause: "user",
      time: stamp(17),
      round: 5,
    },
    { type: "use", item: skillAccented, time: stamp(18), round: 5 },
    { type: "round-end", time: stamp(19), round: 5 },
  ];

  // --- Phase 1: Round 1 initial loads and first use ---
  const writer1 = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(
    await writer1.record({ type: "load", item: beltQuoted, cause: "user" }),
    ledger[0],
  );
  assert.deepEqual(
    await writer1.record({
      type: "load",
      item: skillAccented,
      cause: "automatic",
    }),
    ledger[1],
  );
  assert.deepEqual(
    await writer1.record({ type: "load", item: sharedSkill, cause: "user" }),
    ledger[2],
  );
  assert.deepEqual(
    await writer1.record({
      type: "load",
      item: sharedTool,
      cause: "automatic",
    }),
    ledger[3],
  );
  assert.deepEqual(
    await writer1.record({ type: "use", item: sharedSkill }),
    ledger[4],
  );
  // Duplicate use in the same round returns null and consumes no clock tick or disk row.
  assert.equal(await writer1.record({ type: "use", item: sharedSkill }), null);

  // --- Boundary 1: Reopen mid-round 1 ---
  const writer2 = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(writer2.list(), ledger.slice(0, 5));
  assert.equal(await writer2.record({ type: "use", item: sharedSkill }), null);
  assert.deepEqual(
    await writer2.record({
      type: "load",
      item: toolCombined,
      cause: "automatic",
    }),
    ledger[5],
  );
  assert.deepEqual(
    await writer2.record({ type: "use", item: beltQuoted }),
    ledger[6],
  );
  assert.deepEqual(
    await writer2.record({ type: "unload", item: skillAccented }),
    ledger[7],
  );
  await assert.rejects(
    () => writer2.record({ type: "use", item: skillAccented }),
    /Cannot use an item that is not loaded/,
  );
  assert.deepEqual(await writer2.record({ type: "round-end" }), ledger[8]);

  // --- Boundary 2: Reopen after round 1, record empty round 2 ---
  const writer3 = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(writer3.list(), ledger.slice(0, 9));
  assert.deepEqual(await writer3.record({ type: "round-end" }), ledger[9]);

  // --- Boundary 3: Reopen after empty round 2, continue in round 3 ---
  const writer4 = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(writer4.list(), ledger.slice(0, 10));
  // Duplicate use across rounds remains suppressed.
  assert.equal(await writer4.record({ type: "use", item: sharedSkill }), null);
  // Same spelling under a different kind (tool vs skill) stays distinct and records first use.
  assert.deepEqual(
    await writer4.record({ type: "use", item: sharedTool }),
    ledger[10],
  );
  // Unload + reload of an already-used item does not reset first-use lifetime.
  assert.deepEqual(
    await writer4.record({ type: "unload", item: beltQuoted }),
    ledger[11],
  );
  assert.deepEqual(
    await writer4.record({ type: "load", item: beltQuoted, cause: "user" }),
    ledger[12],
  );
  assert.equal(await writer4.record({ type: "use", item: beltQuoted }), null);
  assert.deepEqual(
    await writer4.record({ type: "use", item: toolCombined }),
    ledger[13],
  );
  // Unloading sharedSkill must not affect sharedTool.
  assert.deepEqual(
    await writer4.record({ type: "unload", item: sharedSkill }),
    ledger[14],
  );
  await assert.rejects(
    () => writer4.record({ type: "use", item: sharedSkill }),
    /Cannot use an item that is not loaded/,
  );
  // sharedTool is still loaded, and its duplicate use returns null rather than throwing.
  assert.equal(await writer4.record({ type: "use", item: sharedTool }), null);
  assert.deepEqual(await writer4.record({ type: "round-end" }), ledger[15]);

  // --- Boundary 4: Reopen after round 3, record empty round 4 and round 5 ---
  const writer5 = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(writer5.list(), ledger.slice(0, 16));
  assert.deepEqual(await writer5.record({ type: "round-end" }), ledger[16]);
  assert.deepEqual(
    await writer5.record({ type: "load", item: skillAccented, cause: "user" }),
    ledger[17],
  );
  assert.deepEqual(
    await writer5.record({ type: "use", item: skillAccented }),
    ledger[18],
  );
  assert.deepEqual(await writer5.record({ type: "round-end" }), ledger[19]);

  // --- Final verification: raw disk rows and fresh reader match ledger exactly ---
  const diskRows = await readDiskRows(path);
  assertExactFieldSets(diskRows);
  assert.deepEqual(diskRows, ledger);

  const freshReader = await openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });
  assert.deepEqual(freshReader.list(), ledger);
  assert.deepEqual(await freshReader.refresh(), ledger);
  assert.equal((await freshReader.record({ type: "round-end" })).round, 6);
});

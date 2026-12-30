import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const skillTwoByte = { kind: "skill", id: "caf\u00e9-\u03b2" }; // 2-byte UTF-8 chars
const toolThreeByte = { kind: "tool", id: "\u5de5\u5177-\u4e2d" }; // 3-byte UTF-8 chars
const beltFourByte = { kind: "belt", id: "belt-\u{1f680}" }; // 4-byte UTF-8 char
const tailItem = { kind: "skill", id: "\u03b1\u4e2d\u{1f680}-tail" };

const sessionFile = (root, sessionId) =>
  join(root, `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`);

function fixedClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

async function withTempRoot(fn) {
  const raw = await mkdtemp(join(tmpdir(), "event-tail-byte-"));
  const root = await realpath(raw);
  try {
    await fn(join(root, "events"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writePrefixHistory(root, sessionId) {
  const events = await openSessionEvents({
    root,
    sessionId,
    files: nodeEventFiles(),
    now: fixedClock(0),
  });
  await events.record({ type: "load", item: skillTwoByte, cause: "user" });
  await events.record({
    type: "load",
    item: toolThreeByte,
    cause: "automatic",
  });
  await events.record({ type: "use", item: skillTwoByte });
  await events.record({ type: "load", item: beltFourByte, cause: "user" });
  await events.record({ type: "round-end" });
  return events;
}

async function recordNextRound(events) {
  const suppressedSkillUse = await events.record({
    type: "use",
    item: skillTwoByte,
  });
  const toolFirstUse = await events.record({
    type: "use",
    item: toolThreeByte,
  });
  const beltUnload = await events.record({
    type: "unload",
    item: beltFourByte,
  });
  const roundEnd = await events.record({ type: "round-end" });
  return { suppressedSkillUse, toolFirstUse, beltUnload, roundEnd };
}

function findSequenceOffset(buffer, text) {
  const needle = Buffer.from(text, "utf8");
  const offset = buffer.indexOf(needle);
  assert.ok(offset >= 0, `expected UTF-8 sequence for ${text}`);
  return offset;
}

test("tail recovery preserves multibyte UTF-8 prefix byte-for-byte across partial cuts", async (t) => {
  if (process.platform === "win32")
    return t.skip("session event root privacy cannot be verified on Windows");

  const sessionId = "tail-byte-recovery";
  const tailRecord = JSON.stringify({
    type: "load",
    item: tailItem,
    cause: "user",
    time: new Date(Date.UTC(2026, 0, 1, 0, 0, 99)).toISOString(),
    round: 2,
  });
  const tailBytes = Buffer.from(`${tailRecord}\n`, "utf8");

  const twoByteOffset = findSequenceOffset(tailBytes, "\u03b1"); // 2 bytes
  const threeByteOffset = findSequenceOffset(tailBytes, "\u4e2d"); // 3 bytes
  const fourByteOffset = findSequenceOffset(tailBytes, "\u{1f680}"); // 4 bytes

  const cuts = [
    ["first byte", 1],
    ["mid ASCII key", 10],
    ["inside 2-byte UTF-8 char", twoByteOffset + 1],
    ["inside 3-byte UTF-8 char (+1)", threeByteOffset + 1],
    ["inside 3-byte UTF-8 char (+2)", threeByteOffset + 2],
    ["inside 4-byte UTF-8 char (+1)", fourByteOffset + 1],
    ["inside 4-byte UTF-8 char (+2)", fourByteOffset + 2],
    ["inside 4-byte UTF-8 char (+3)", fourByteOffset + 3],
    ["just before closing brace", tailBytes.length - 2],
  ];

  let cleanPrefixBytes;
  let cleanPrefixEvents;
  let cleanFinalBytes;
  let cleanFinalEvents;
  let cleanNextRound;

  await withTempRoot(async (cleanRoot) => {
    const clean = await writePrefixHistory(cleanRoot, sessionId);
    const path = sessionFile(cleanRoot, sessionId);
    cleanPrefixBytes = await readFile(path);
    cleanPrefixEvents = clean.list();

    const reopened = await openSessionEvents({
      root: cleanRoot,
      sessionId,
      files: nodeEventFiles(),
      now: fixedClock(5),
    });
    cleanNextRound = await recordNextRound(reopened);

    const secondReopen = await openSessionEvents({
      root: cleanRoot,
      sessionId,
      files: nodeEventFiles(),
      now: fixedClock(20),
    });
    cleanFinalBytes = await readFile(path);
    cleanFinalEvents = secondReopen.list();
  });

  assert.equal(cleanNextRound.suppressedSkillUse, null);
  assert.equal(cleanNextRound.toolFirstUse.round, 2);
  assert.equal(cleanNextRound.beltUnload.round, 2);
  assert.equal(cleanNextRound.roundEnd.round, 2);

  for (const [label, cut] of cuts) {
    await t.test(`cut: ${label}`, async () => {
      await withTempRoot(async (root) => {
        await writePrefixHistory(root, sessionId);
        const path = sessionFile(root, sessionId);
        const before = await readFile(path);
        assert.deepEqual(before, cleanPrefixBytes);

        await appendFile(path, tailBytes.subarray(0, cut));

        const reopened = await openSessionEvents({
          root,
          sessionId,
          files: nodeEventFiles(),
          now: fixedClock(5),
        });
        assert.deepEqual(await readFile(path), cleanPrefixBytes);
        assert.deepEqual(reopened.list(), cleanPrefixEvents);

        const nextRound = await recordNextRound(reopened);
        assert.deepEqual(nextRound, cleanNextRound);

        const secondReopen = await openSessionEvents({
          root,
          sessionId,
          files: nodeEventFiles(),
          now: fixedClock(20),
        });
        const finalBytes = await readFile(path);
        assert.deepEqual(finalBytes, cleanFinalBytes);
        assert.deepEqual(secondReopen.list(), cleanFinalEvents);
        assert.equal(
          await secondReopen.record({ type: "use", item: skillTwoByte }),
          null,
        );
        assert.equal(
          await secondReopen.record({ type: "use", item: toolThreeByte }),
          null,
        );
      });
    });
  }
});

test("complete malformed interior records still report damage", async (t) => {
  if (process.platform === "win32")
    return t.skip("session event root privacy cannot be verified on Windows");

  const sessionId = "interior-damage";
  const cases = [
    ["invalid JSON interior line", "{bad}\n"],
    [
      "extra conversation field in interior line",
      `${JSON.stringify({
        type: "round-end",
        time: "2026-01-01T00:00:05.000Z",
        round: 2,
        text: "synthetic-note",
      })}\n`,
    ],
    [
      "out-of-sequence round in interior line",
      `${JSON.stringify({
        type: "round-end",
        time: "2026-01-01T00:00:05.000Z",
        round: 4,
      })}\n`,
    ],
    [
      "use of unloaded multibyte item in interior line",
      `${JSON.stringify({
        type: "use",
        item: tailItem,
        time: "2026-01-01T00:00:05.000Z",
        round: 2,
      })}\n`,
    ],
  ];

  for (const [label, malformedLine] of cases) {
    await t.test(label, async () => {
      await withTempRoot(async (root) => {
        await writePrefixHistory(root, sessionId);
        const path = sessionFile(root, sessionId);
        const tornTail = Buffer.from('{"type":"load","item":{"id":"', "utf8");
        await appendFile(path, Buffer.from(malformedLine, "utf8"));
        await appendFile(path, tornTail);
        const damagedBytes = await readFile(path);

        await assert.rejects(
          openSessionEvents({
            root,
            sessionId,
            files: nodeEventFiles(),
            now: fixedClock(10),
          }),
          /Invalid session event/,
        );
        // Refused open must leave the damaged log untouched.
        assert.deepEqual(await readFile(path), damagedBytes);
      });
    });
  }
});

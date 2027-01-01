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
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 0, 15, 9, 0, 0);

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

async function createTempRoot(t, prefix = "event-reopen-round-write-") {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createInjectedEventFiles() {
  const locks = new Map();
  const faults = new Map();
  const attempts = [];

  return {
    attempts,
    armRoundEndFault(path, mode) {
      if (mode !== "before-write" && mode !== "partial-write") {
        throw new Error(`Unsupported fault mode: ${mode}`);
      }
      faults.set(path, mode);
    },
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      const mode = faults.get(file);
      if (mode && text.includes('"type":"round-end"')) {
        faults.delete(file);
        if (mode === "before-write") {
          attempts.push({ file, mode, bytesWritten: 0 });
          throw new Error("simulated round-end publication failure");
        }
        const fragment = text.slice(0, 22);
        await appendFile(file, fragment, "utf8");
        attempts.push({
          file,
          mode,
          bytesWritten: Buffer.byteLength(fragment, "utf8"),
        });
        throw new Error("simulated partial round-end write failure");
      }
      await appendFile(file, text, "utf8");
      attempts.push({
        file,
        mode: "ok",
        bytesWritten: Buffer.byteLength(text, "utf8"),
      });
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function readDiskText(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

async function readDiskEvents(file) {
  const text = await readDiskText(file);
  if (text.length === 0) return [];
  assert.equal(text.endsWith("\n"), true, "expected trailing newline");
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function summarize(events) {
  return events.map((event) => {
    const entry = { type: event.type, round: event.round };
    if ("item" in event) {
      entry.item = { kind: event.item.kind, id: event.item.id };
    }
    if ("cause" in event) {
      entry.cause = event.cause;
    }
    return entry;
  });
}

function assertNoConversationFields(events, rawText, forbiddenMarkers = []) {
  for (const event of events) {
    const keys = Object.keys(event).sort();
    const expected =
      event.type === "round-end"
        ? ["round", "time", "type"]
        : event.type === "load"
          ? ["cause", "item", "round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(keys, expected);
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.ok(
        event.item.kind === "skill" ||
          event.item.kind === "tool" ||
          event.item.kind === "belt",
      );
      assert.equal(typeof event.item.id, "string");
    }
    if (event.type === "load") {
      assert.ok(event.cause === "user" || event.cause === "automatic");
    }
    assert.equal(typeof event.time, "string");
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
  for (const marker of forbiddenMarkers) {
    assert.equal(rawText.includes(marker), false);
  }
}

const usedSkill = Object.freeze({ kind: "skill", id: "skill:brief-check" });
const unusedTool = Object.freeze({ kind: "tool", id: "tool:docs/lookup" });
const usedBelt = Object.freeze({ kind: "belt", id: "belt:daily-review" });
const unusedSkill = Object.freeze({ kind: "skill", id: "skill:notes-tidy" });

for (const faultMode of ["before-write", "partial-write"]) {
  test(`reopen before retrying failed round-end (${faultMode}) matches uninterrupted reference replay`, async (t) => {
    const root = await createTempRoot(t);
    const files = createInjectedEventFiles();

    const targetSession = `session-interrupted-${faultMode}`;
    const referenceSession = `session-reference-${faultMode}`;
    const targetPath = sessionFilePath(root, targetSession);
    const referencePath = sessionFilePath(root, referenceSession);

    const targetHandle = await openSessionEvents({
      root,
      sessionId: targetSession,
      files,
      now: createClock(0),
    });
    const referenceHandle = await openSessionEvents({
      root,
      sessionId: referenceSession,
      files,
      now: createClock(0),
    });

    const roundOneSetup = [
      { type: "load", item: usedSkill, cause: "user" },
      { type: "load", item: unusedTool, cause: "automatic" },
      { type: "load", item: usedBelt, cause: "automatic" },
      { type: "load", item: unusedSkill, cause: "user" },
      { type: "use", item: usedSkill },
      { type: "use", item: usedBelt },
    ];

    for (const event of roundOneSetup) {
      const recordedTarget = await targetHandle.record(event);
      const recordedReference = await referenceHandle.record(event);
      assert.deepEqual(recordedTarget, recordedReference);
    }

    const committedBeforeFault = targetHandle.list();
    assert.equal(committedBeforeFault.length, 6);
    assert.deepEqual(
      summarize(committedBeforeFault),
      summarize(referenceHandle.list()),
    );

    // Fail publication of the round-end record on the target session.
    files.armRoundEndFault(targetPath, faultMode);
    await assert.rejects(
      targetHandle.record({ type: "round-end" }),
      faultMode === "before-write"
        ? /round-end publication failure/
        : /partial round-end write failure/,
    );

    // Failed round-end must not mutate the in-memory view of the original handle.
    assert.deepEqual(targetHandle.list(), committedBeforeFault);

    if (faultMode === "partial-write") {
      const tornText = await readDiskText(targetPath);
      assert.equal(tornText.endsWith("\n"), false);
      assert.ok(tornText.includes('"type":"round-end"'));
    }

    // Reopen the same session from another handle before retrying the round boundary.
    const reopenedHandle = await openSessionEvents({
      root,
      sessionId: targetSession,
      files,
      now: createClock(100),
    });
    assert.deepEqual(reopenedHandle.list(), committedBeforeFault);

    // After reopen, any partial trailing fragment has been removed.
    const diskAfterReopen = await readDiskEvents(targetPath);
    assert.deepEqual(diskAfterReopen, committedBeforeFault);

    // Conversation text fields must be rejected without side effects or echoing.
    const secretText = "synthetic-conversation-secret";
    for (const rejected of [
      { type: "round-end", message: secretText },
      { type: "load", item: usedSkill, cause: "user", prompt: secretText },
      { type: "use", item: unusedTool, text: secretText },
      {
        type: "load",
        item: { kind: "skill", id: "skill:bad", body: secretText },
        cause: "automatic",
      },
    ]) {
      await assert.rejects(reopenedHandle.record(rejected), (error) => {
        assert.equal(String(error).includes(secretText), false);
        return true;
      });
    }
    assert.deepEqual(reopenedHandle.list(), committedBeforeFault);

    // Retry the round boundary on the reopened handle and advance the reference.
    const retriedEnd = await reopenedHandle.record({ type: "round-end" });
    const referenceEnd = await referenceHandle.record({ type: "round-end" });
    assert.equal(retriedEnd.round, 1);
    assert.equal(referenceEnd.round, 1);

    // Original handle catches up via refresh() before continuing.
    await targetHandle.refresh();
    assert.deepEqual(targetHandle.list(), reopenedHandle.list());

    // Round 2: next use of existing items.
    // unusedTool was loaded in round 1 and not yet used -> records use in round 2.
    const toolUseTarget = await targetHandle.record({
      type: "use",
      item: unusedTool,
    });
    const toolUseRef = await referenceHandle.record({
      type: "use",
      item: unusedTool,
    });
    assert.equal(toolUseTarget.round, 2);
    assert.equal(toolUseRef.round, 2);

    // usedSkill was already used in round 1 -> duplicate use stays suppressed.
    assert.equal(
      await targetHandle.record({ type: "use", item: usedSkill }),
      null,
    );
    assert.equal(
      await referenceHandle.record({ type: "use", item: usedSkill }),
      null,
    );

    // Genuine unload and reload of both a previously used item and an unused item.
    const lifecycleSteps = [
      { type: "unload", item: usedSkill },
      { type: "unload", item: unusedSkill },
    ];
    for (const step of lifecycleSteps) {
      await reopenedHandle.record(step);
      await referenceHandle.record(step);
    }

    // Using an unloaded item is refused without mutating history.
    const countBeforeRefusedUse = reopenedHandle.list().length;
    await assert.rejects(
      reopenedHandle.record({ type: "use", item: usedSkill }),
      /Cannot use an item that is not loaded/,
    );
    await assert.rejects(
      reopenedHandle.record({ type: "use", item: unusedSkill }),
      /Cannot use an item that is not loaded/,
    );
    assert.equal(reopenedHandle.list().length, countBeforeRefusedUse);

    // Reload both items with flipped causes (user <-> automatic).
    const reloads = [
      { type: "load", item: usedSkill, cause: "automatic" },
      { type: "load", item: unusedSkill, cause: "automatic" },
    ];
    for (const reload of reloads) {
      await reopenedHandle.record(reload);
      await referenceHandle.record(reload);
    }

    // unusedSkill was never used before unload/reload -> first use records in round 2.
    const unusedSkillUseTarget = await reopenedHandle.record({
      type: "use",
      item: unusedSkill,
    });
    const unusedSkillUseRef = await referenceHandle.record({
      type: "use",
      item: unusedSkill,
    });
    assert.equal(unusedSkillUseTarget.round, 2);
    assert.equal(unusedSkillUseRef.round, 2);

    // usedSkill was already used earlier in this session -> remains suppressed after reload.
    assert.equal(
      await reopenedHandle.record({ type: "use", item: usedSkill }),
      null,
    );
    assert.equal(
      await referenceHandle.record({ type: "use", item: usedSkill }),
      null,
    );

    // Finish round 2 on both histories.
    assert.equal((await reopenedHandle.record({ type: "round-end" })).round, 2);
    assert.equal(
      (await referenceHandle.record({ type: "round-end" })).round,
      2,
    );

    // Catch up both handles on the target session and compare replay with reference.
    await targetHandle.refresh();
    const freshTarget = await openSessionEvents({
      root,
      sessionId: targetSession,
      files,
      now: createClock(200),
    });

    const targetDisk = await readDiskEvents(targetPath);
    const referenceDisk = await readDiskEvents(referencePath);
    const targetRaw = await readDiskText(targetPath);
    const referenceRaw = await readDiskText(referencePath);

    assert.deepEqual(targetHandle.list(), targetDisk);
    assert.deepEqual(reopenedHandle.list(), targetDisk);
    assert.deepEqual(freshTarget.list(), targetDisk);
    assert.deepEqual(summarize(targetDisk), summarize(referenceDisk));

    assertNoConversationFields(targetDisk, targetRaw, [
      secretText,
      targetSession,
    ]);
    assertNoConversationFields(referenceDisk, referenceRaw, [
      secretText,
      referenceSession,
    ]);

    assert.deepEqual(summarize(targetDisk), [
      { type: "load", round: 1, item: usedSkill, cause: "user" },
      { type: "load", round: 1, item: unusedTool, cause: "automatic" },
      { type: "load", round: 1, item: usedBelt, cause: "automatic" },
      { type: "load", round: 1, item: unusedSkill, cause: "user" },
      { type: "use", round: 1, item: usedSkill },
      { type: "use", round: 1, item: usedBelt },
      { type: "round-end", round: 1 },
      { type: "use", round: 2, item: unusedTool },
      { type: "unload", round: 2, item: usedSkill },
      { type: "unload", round: 2, item: unusedSkill },
      { type: "load", round: 2, item: usedSkill, cause: "automatic" },
      { type: "load", round: 2, item: unusedSkill, cause: "automatic" },
      { type: "use", round: 2, item: unusedSkill },
      { type: "round-end", round: 2 },
    ]);

    // A separate session lifetime loading the same item IDs must not inherit suppression.
    const freshSessionId = `session-independent-${faultMode}`;
    const freshSession = await openSessionEvents({
      root,
      sessionId: freshSessionId,
      files,
      now: createClock(300),
    });
    await freshSession.record({
      type: "load",
      item: usedSkill,
      cause: "user",
    });
    const freshSkillUse = await freshSession.record({
      type: "use",
      item: usedSkill,
    });
    assert.equal(freshSkillUse.round, 1);
    assert.equal(freshSkillUse.type, "use");
    assert.deepEqual(freshSkillUse.item, usedSkill);
    assert.equal(
      await freshSession.record({ type: "use", item: usedSkill }),
      null,
    );

    const freshDisk = await readDiskEvents(
      sessionFilePath(root, freshSessionId),
    );
    const freshRaw = await readDiskText(sessionFilePath(root, freshSessionId));
    assertNoConversationFields(freshDisk, freshRaw, [
      secretText,
      freshSessionId,
    ]);
  });
}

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

const files = nodeEventFiles();
const item = { kind: "skill", id: "café-工具-🚀" };
const secondItem = { kind: "tool", id: "fixture-tool" };
const sessionId = "round-prefix-recovery";
const conversationText = "synthetic private conversation must not persist";

const sessionFile = (root) =>
  join(root, `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`);

async function withRoots(fn) {
  const raw = await mkdtemp(join(tmpdir(), "event-round-prefix-recovery-"));
  const root = await realpath(raw);
  try {
    await fn(join(root, "clean"), join(root, "interrupted"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function fixedClock() {
  return () => new Date("2026-12-30T12:00:00.000Z");
}

function interruptNextAppend(match) {
  let interrupted = false;
  return {
    files: {
      ...files,
      async append(path, text) {
        if (!interrupted && match(text)) {
          interrupted = true;
          await files.append(
            path,
            Buffer.from(text, "utf8").subarray(0, 19).toString("utf8"),
          );
          throw new Error("synthetic interrupted append");
        }
        await files.append(path, text);
      },
    },
    wasInterrupted: () => interrupted,
  };
}

async function open(root, eventFiles = files) {
  return openSessionEvents({
    root,
    sessionId,
    files: eventFiles,
    now: fixedClock(),
  });
}

async function runRoundEndScenario(root, interrupt) {
  const eventFiles = interrupt?.files ?? files;
  const events = await open(root, eventFiles);
  await events.record({ type: "load", item, cause: "automatic" });
  await events.record({ type: "use", item });
  await events.record({ type: "unload", item });
  await events.record({ type: "load", item, cause: "user" });
  await events.record({ type: "load", item: secondItem, cause: "user" });
  const path = sessionFile(root);
  const completePrefix = await readFile(path);
  if (interrupt) {
    await assert.rejects(
      events.record({ type: "round-end" }),
      /synthetic interrupted append/,
    );
    assert.equal(interrupt.wasInterrupted(), true);
  } else {
    await events.record({ type: "round-end" });
  }
  const reopened = await open(root);
  if (interrupt) assert.deepEqual(await readFile(path), completePrefix);
  if (interrupt) await reopened.record({ type: "round-end" });
  assert.equal(await reopened.record({ type: "use", item }), null);
  await reopened.record({ type: "use", item: secondItem });
  return { bytes: await readFile(path), history: reopened.list() };
}

async function runFirstUseScenario(root, interrupt) {
  const eventFiles = interrupt?.files ?? files;
  const events = await open(root, eventFiles);
  await events.record({ type: "load", item, cause: "automatic" });
  await events.record({ type: "round-end" });
  const path = sessionFile(root);
  const completeBoundary = await readFile(path);
  let cleanUse;
  if (interrupt) {
    await assert.rejects(
      events.record({ type: "use", item }),
      /synthetic interrupted append/,
    );
    assert.equal(interrupt.wasInterrupted(), true);
  } else {
    cleanUse = await events.record({ type: "use", item });
  }
  const reopened = await open(root);
  if (interrupt) assert.deepEqual(await readFile(path), completeBoundary);
  const beforeRejectedText = await readFile(path);
  await assert.rejects(
    reopened.record({ type: "use", item, text: conversationText }),
    /Invalid session event/,
  );
  assert.deepEqual(await readFile(path), beforeRejectedText);
  const use = interrupt
    ? await reopened.record({ type: "use", item })
    : cleanUse;
  assert.equal(use?.round, 2);
  await reopened.record({ type: "unload", item });
  const reload = await reopened.record({ type: "load", item, cause: "user" });
  assert.equal(reload?.cause, "user");
  assert.equal(await reopened.record({ type: "use", item }), null);
  await reopened.record({ type: "round-end" });
  return { bytes: await readFile(path), history: reopened.list() };
}

test("recovery after an incomplete round-end append keeps the next round aligned", async (t) => {
  if (process.platform === "win32")
    return t.skip("session event root privacy cannot be verified on Windows");
  await withRoots(async (cleanRoot, interruptedRoot) => {
    const clean = await runRoundEndScenario(cleanRoot);
    const interrupt = interruptNextAppend((text) =>
      text.includes('"type":"round-end"'),
    );
    const interrupted = await runRoundEndScenario(interruptedRoot, interrupt);
    assert.deepEqual(interrupted, clean);
  });
});

test("recovery after first use just beyond a completed boundary records it once per lifetime", async (t) => {
  if (process.platform === "win32")
    return t.skip("session event root privacy cannot be verified on Windows");
  await withRoots(async (cleanRoot, interruptedRoot) => {
    const clean = await runFirstUseScenario(cleanRoot);
    const interrupt = interruptNextAppend((text) =>
      text.includes('"type":"use"'),
    );
    const interrupted = await runFirstUseScenario(interruptedRoot, interrupt);
    assert.deepEqual(interrupted, clean);
    assert.equal(
      JSON.stringify(interrupted.history).includes(conversationText),
      false,
    );
    for (const event of interrupted.history) {
      assert.deepEqual(
        Object.keys(event).sort(),
        event.type === "load"
          ? ["cause", "item", "round", "time", "type"]
          : event.type === "round-end"
            ? ["round", "time", "type"]
            : ["item", "round", "time", "type"],
      );
    }
  });
});

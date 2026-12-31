import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-clock-order-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function controlledClock(times) {
  let index = 0;
  return () => {
    assert.ok(
      index < times.length,
      "the session store requested an unexpected timestamp",
    );
    return new Date(times[index++]);
  };
}

function opener(root, sessionId, times) {
  return openSessionEvents({
    root,
    sessionId,
    files: eventFilesForPlatform(),
    now: controlledClock(times),
  });
}

function eventFilesForPlatform() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  // POSIX mode bits cannot verify private directories on Windows.
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

test("rounds and first use follow append order through clock changes and reopen", async (t) => {
  const root = await temporaryRoot(t);
  const sessionId = "synthetic-clock-order-session";
  const alpha = { kind: "skill", id: "alpha" };
  const beta = { kind: "tool", id: "beta" };
  const repeatedTime = "2026-06-01T12:00:00.000Z";
  const backwardTime = "2020-01-01T00:00:00.000Z";
  const forwardTime = "2040-12-31T23:59:59.000Z";

  const first = await opener(root, sessionId, [
    repeatedTime,
    repeatedTime,
    backwardTime,
    forwardTime,
  ]);
  await first.record({ type: "load", item: alpha, cause: "automatic" });
  await first.record({ type: "load", item: beta, cause: "user" });
  await first.record({ type: "use", item: alpha });
  await first.record({ type: "round-end" });

  const reopened = await opener(root, sessionId, [
    repeatedTime,
    backwardTime,
    forwardTime,
    repeatedTime,
    backwardTime,
  ]);
  await reopened.record({ type: "use", item: beta });
  await reopened.record({ type: "unload", item: alpha });
  await reopened.record({ type: "load", item: alpha, cause: "user" });
  assert.equal(await reopened.record({ type: "use", item: alpha }), null);
  await reopened.record({ type: "round-end" });
  await reopened.record({ type: "unload", item: beta });

  const independent = await opener(root, "synthetic-identical-time-session", [
    repeatedTime,
    repeatedTime,
    repeatedTime,
  ]);
  await independent.record({ type: "load", item: alpha, cause: "user" });
  await independent.record({ type: "use", item: alpha });
  await independent.record({ type: "round-end" });

  const replayed = await opener(root, sessionId, []);
  const expected = [
    {
      type: "load",
      item: alpha,
      cause: "automatic",
      time: repeatedTime,
      round: 1,
    },
    { type: "load", item: beta, cause: "user", time: repeatedTime, round: 1 },
    { type: "use", item: alpha, time: backwardTime, round: 1 },
    { type: "round-end", time: forwardTime, round: 1 },
    { type: "use", item: beta, time: repeatedTime, round: 2 },
    { type: "unload", item: alpha, time: backwardTime, round: 2 },
    { type: "load", item: alpha, cause: "user", time: forwardTime, round: 2 },
    { type: "round-end", time: repeatedTime, round: 2 },
    { type: "unload", item: beta, time: backwardTime, round: 3 },
  ];
  assert.deepEqual(reopened.list(), expected);
  assert.deepEqual(replayed.list(), expected);

  const separateReplay = await opener(
    root,
    "synthetic-identical-time-session",
    [],
  );
  assert.deepEqual(separateReplay.list(), [
    { type: "load", item: alpha, cause: "user", time: repeatedTime, round: 1 },
    { type: "use", item: alpha, time: repeatedTime, round: 1 },
    { type: "round-end", time: repeatedTime, round: 1 },
  ]);

  const storedLines = (
    await readFile(
      join(
        root,
        `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
      ),
      "utf8",
    )
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(storedLines, expected);
});

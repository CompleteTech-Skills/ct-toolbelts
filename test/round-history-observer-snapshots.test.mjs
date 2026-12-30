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
    await mkdtemp(join(tmpdir(), "round-history-observers-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function eventFilesForPlatform() {
  const files = nodeEventFiles();
  if (process.platform !== "win32") return files;
  return {
    ...files,
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
  };
}

function opener(root, sessionId) {
  return openSessionEvents({
    root,
    sessionId,
    files: eventFilesForPlatform(),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

test("independent history snapshots stay stable while another handle records rounds", async (t) => {
  const root = await temporaryRoot(t);
  const sessionId = "synthetic-round-observer-session";
  const belt = { kind: "belt", id: "daily" };
  const skill = { kind: "skill", id: "writer" };
  const writer = await opener(root, sessionId);

  await writer.record({ type: "load", item: belt, cause: "automatic" });
  await writer.record({ type: "load", item: skill, cause: "user" });
  await writer.record({ type: "use", item: skill });
  assert.equal(await writer.record({ type: "use", item: skill }), null);

  const firstReader = await opener(root, sessionId);
  const secondReader = await opener(root, sessionId);
  const firstSnapshot = firstReader.list();
  const secondSnapshot = secondReader.list();
  assert.deepEqual(firstSnapshot, secondSnapshot);

  await writer.record({ type: "unload", item: belt });
  await writer.record({ type: "round-end" });
  await writer.record({ type: "load", item: belt, cause: "automatic" });
  await writer.record({ type: "use", item: belt });

  const expected = [
    {
      type: "load",
      item: belt,
      cause: "automatic",
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    {
      type: "load",
      item: skill,
      cause: "user",
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    {
      type: "use",
      item: skill,
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    {
      type: "unload",
      item: belt,
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    { type: "round-end", time: "2026-12-30T12:00:00.000Z", round: 1 },
    {
      type: "load",
      item: belt,
      cause: "automatic",
      time: "2026-12-30T12:00:00.000Z",
      round: 2,
    },
    {
      type: "use",
      item: belt,
      time: "2026-12-30T12:00:00.000Z",
      round: 2,
    },
  ];
  const firstCompleted = (await opener(root, sessionId)).list();
  const secondCompleted = (await opener(root, sessionId)).list();
  assert.deepEqual(firstCompleted, expected);
  assert.deepEqual(secondCompleted, expected);
  assert.deepEqual(firstSnapshot, expected.slice(0, 3));
  assert.deepEqual(secondSnapshot, expected.slice(0, 3));
  assert.notEqual(firstSnapshot, secondSnapshot);
  assert.notEqual(firstSnapshot[0], secondSnapshot[0]);

  const replayed = (await opener(root, sessionId)).list();
  assert.deepEqual(replayed, expected);
  const eventPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const serialized = (await readFile(eventPath, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(serialized, expected);
  for (const event of serialized) {
    assert.deepEqual(
      Object.keys(event).sort(),
      (event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"]
      ).sort(),
    );
  }
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const sessionId = "round-seek-byte-repair-synthetic";
const item = { kind: "skill", id: "café-工具-🚀" };
const otherItem = { kind: "tool", id: "résumé-🧰" };
const repairedItem = { kind: "skill", id: "réparé-🪶" };
const time = () => new Date("2026-12-30T12:00:00.000Z");

function sessionPath(root) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function roundSlices(history) {
  const rounds = [[]];
  for (const event of history) {
    rounds.at(-1).push(event);
    if (event.type === "round-end") rounds.push([]);
  }
  return rounds;
}

test("round seeks retain first uses after a writer repairs a torn multibyte record", async (t) => {
  if (process.platform === "win32")
    return t.skip("session event root privacy cannot be verified on Windows");

  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-round-seek-byte-repair-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = nodeEventFiles();
  const openStore = () =>
    openSessionEvents({ root, sessionId, files, now: time });

  const writer = await openStore();
  await writer.record({ type: "load", item, cause: "user" });
  await writer.record({ type: "use", item });
  await writer.record({ type: "round-end" });
  await writer.record({ type: "round-end" });
  await writer.record({ type: "load", item: otherItem, cause: "automatic" });
  await writer.record({ type: "use", item: otherItem });
  await writer.record({ type: "round-end" });

  const reader = await openStore();
  const path = sessionPath(root);
  const completePrefix = await readFile(path);
  const torn = Buffer.from(
    JSON.stringify({
      type: "load",
      item: { kind: "skill", id: "未完了-🪡" },
      cause: "automatic",
      time: time().toISOString(),
      round: 4,
    }) + "\n",
  );
  const multibyteOffset = torn.indexOf(Buffer.from("🪡")) + 2;
  await appendFile(path, torn.subarray(0, multibyteOffset));

  const repairedWriter = await openStore();
  assert.deepEqual(await readFile(path), completePrefix);
  await repairedWriter.record({ type: "load", item, cause: "automatic" });
  await repairedWriter.record({ type: "unload", item });
  await repairedWriter.record({ type: "load", item, cause: "automatic" });
  await repairedWriter.record({
    type: "load",
    item: repairedItem,
    cause: "automatic",
  });
  const repairedFirstUse = await repairedWriter.record({
    type: "use",
    item: repairedItem,
  });
  assert.equal(repairedFirstUse?.round, 4);
  await repairedWriter.record({ type: "round-end" });
  assert.equal(
    await repairedWriter.record({ type: "use", item: repairedItem }),
    null,
  );

  const freshReplay = (await openStore()).list();
  const slices = roundSlices(freshReplay);
  assert.equal(slices.length, 5);
  assert.deepEqual(
    slices[1].filter((event) => event.type !== "round-end"),
    [],
  );
  assert.ok(
    slices[3].some(
      (event) => event.type === "load" && event.cause === "automatic",
    ),
  );

  const refreshed = await reader.refresh();
  const seek = createEventLogRoundSeek(refreshed);
  for (let round = 1; round <= slices.length; round++) {
    const expectedEvents = slices[round - 1];
    assert.deepEqual(
      seek.getRound(round),
      {
        status:
          expectedEvents.at(-1)?.type === "round-end"
            ? "completed"
            : "unfinished",
        events: expectedEvents,
      },
      `round ${round}`,
    );
    assert.deepEqual(
      seek.getRound(round).events.filter((event) => event.type === "use"),
      expectedEvents.filter((event) => event.type === "use"),
      `first uses in round ${round}`,
    );
  }
  assert.deepEqual(seek.getRound(slices.length + 1), { status: "missing" });

  const useEvents = refreshed.filter((event) => event.type === "use");
  assert.equal(useEvents.length, 3);
  assert.deepEqual(
    useEvents.map((event) => [event.item.kind, event.item.id, event.round]),
    [
      ["skill", item.id, 1],
      ["tool", otherItem.id, 3],
      ["skill", repairedItem.id, 4],
    ],
  );
  for (let refresh = 0; refresh < 3; refresh++) {
    assert.deepEqual(await reader.refresh(), freshReplay);
    assert.equal(
      reader.list().filter((event) => event.type === "use").length,
      3,
    );
  }
});

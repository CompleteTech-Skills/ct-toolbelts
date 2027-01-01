import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const sessionId = "event-complete-record-bytes";
const validItem = { kind: "skill", id: "release-\uFFFD-marker" };
const nextItem = { kind: "tool", id: "recovered-first-use" };
const clock = () => new Date("2026-12-31T12:00:00.000Z");

function sessionPath(root) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function withRoot(fn) {
  const raw = await mkdtemp(join(tmpdir(), "event-complete-record-bytes-"));
  const root = await realpath(raw);
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function open(root) {
  return openSessionEvents({
    root,
    sessionId,
    files: nodeEventFiles(),
    now: clock,
  });
}

test("valid replacement characters survive recovery and retain round first uses", async (t) => {
  if (process.platform === "win32")
    return t.skip("session event root privacy cannot be verified on Windows");

  await withRoot(async (root) => {
    const events = await open(root);
    await events.record({ type: "load", item: validItem, cause: "user" });
    await events.record({ type: "use", item: validItem });
    await events.record({ type: "round-end" });
    const path = sessionPath(root);
    const prefix = await readFile(path);
    await appendFile(
      path,
      Buffer.from(
        `${JSON.stringify({
          type: "load",
          item: nextItem,
          cause: "automatic",
          time: clock().toISOString(),
          round: 2,
        }).slice(0, -8)}`,
      ),
    );
    const recovered = await open(root);
    assert.deepEqual(await readFile(path), prefix);
    assert.equal(recovered.list()[0].item.id, validItem.id);
    assert.equal(recovered.list()[2].round, 1);

    await recovered.record({
      type: "load",
      item: nextItem,
      cause: "automatic",
    });
    const firstUse = await recovered.record({ type: "use", item: nextItem });
    assert.equal(firstUse?.round, 2);
    assert.equal(await recovered.record({ type: "use", item: nextItem }), null);
    await recovered.record({ type: "round-end" });

    const replayed = await open(root);
    assert.deepEqual(
      replayed
        .list()
        .filter((event) => event.type === "use")
        .map((event) => [event.item.id, event.round]),
      [
        [validItem.id, 1],
        [nextItem.id, 2],
      ],
    );
  });
});

test("damaged bytes in a completed item ID reject repair without changing the file", async (t) => {
  if (process.platform === "win32")
    return t.skip("session event root privacy cannot be verified on Windows");

  await withRoot(async (root) => {
    const validRecord = Buffer.from(
      `${JSON.stringify({
        type: "load",
        item: { kind: "skill", id: "damaged-id" },
        cause: "user",
        time: clock().toISOString(),
        round: 1,
      })}\n`,
    );
    const idOffset = validRecord.indexOf(Buffer.from("damaged-id"));
    assert.ok(idOffset >= 0);
    validRecord[idOffset + 2] = 0xff;
    const bytes = Buffer.concat([
      validRecord,
      Buffer.from('{"type":"load","item":{"kind":"tool"'),
    ]);
    const path = sessionPath(root);
    await writeFile(path, bytes);

    await assert.rejects(open(root), /Invalid session event/);
    assert.deepEqual(await readFile(path), bytes);
  });
});

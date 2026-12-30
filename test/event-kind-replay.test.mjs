import test from "node:test";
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
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const sharedId = "shared-item";
const skill = { kind: "skill", id: sharedId };
const tool = { kind: "tool", id: sharedId };
const belt = { kind: "belt", id: sharedId };
const fixedTime = "2026-01-01T00:00:00.000Z";
const fixedNow = () => new Date(fixedTime);

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function tempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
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

async function removeTempRoot(root) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error.code !== "ENOTEMPTY" || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function readPersistedEvents(root, sessionId) {
  const raw = await readFile(sessionFilePath(root, sessionId), "utf8");
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function assertDocumentedSchema(events) {
  const validKinds = new Set(["skill", "tool", "belt"]);
  const validCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(validCauses.has(event.cause), true);
    } else if (event.type === "use" || event.type === "unload") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`unexpected event type: ${String(event.type)}`);
    }

    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(event.item.kind), true);
      assert.equal(event.item.id, sharedId);
    }

    assert.equal(event.time, fixedTime);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
}

test("event identity stays separated by kind across restart with identical timestamps", async () => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "event-kind-replay-")),
  );
  const root = join(temp, "events");
  const sessionId = "synthetic-replay-session";
  const files = tempEventFiles();

  try {
    const first = await openSessionEvents({
      root,
      sessionId,
      files,
      now: fixedNow,
    });

    assert.deepEqual(
      await first.record({ type: "load", item: skill, cause: "user" }),
      {
        type: "load",
        item: skill,
        cause: "user",
        time: fixedTime,
        round: 1,
      },
    );
    assert.deepEqual(
      await first.record({ type: "load", item: tool, cause: "automatic" }),
      {
        type: "load",
        item: tool,
        cause: "automatic",
        time: fixedTime,
        round: 1,
      },
    );
    assert.deepEqual(
      await first.record({ type: "load", item: belt, cause: "user" }),
      {
        type: "load",
        item: belt,
        cause: "user",
        time: fixedTime,
        round: 1,
      },
    );

    assert.deepEqual(await first.record({ type: "use", item: skill }), {
      type: "use",
      item: skill,
      time: fixedTime,
      round: 1,
    });
    assert.equal(await first.record({ type: "use", item: skill }), null);

    assert.deepEqual(await first.record({ type: "round-end" }), {
      type: "round-end",
      time: fixedTime,
      round: 1,
    });

    const reopened = await openSessionEvents({
      root,
      sessionId,
      files,
      now: fixedNow,
    });

    assert.equal(await reopened.record({ type: "use", item: skill }), null);

    assert.deepEqual(await reopened.record({ type: "use", item: tool }), {
      type: "use",
      item: tool,
      time: fixedTime,
      round: 2,
    });
    assert.deepEqual(await reopened.record({ type: "use", item: belt }), {
      type: "use",
      item: belt,
      time: fixedTime,
      round: 2,
    });

    assert.deepEqual(await reopened.record({ type: "unload", item: skill }), {
      type: "unload",
      item: skill,
      time: fixedTime,
      round: 2,
    });

    await assert.rejects(
      reopened.record({ type: "use", item: skill }),
      /not loaded/,
    );
    assert.equal(await reopened.record({ type: "use", item: tool }), null);
    assert.equal(await reopened.record({ type: "use", item: belt }), null);

    assert.deepEqual(await reopened.record({ type: "round-end" }), {
      type: "round-end",
      time: fixedTime,
      round: 2,
    });

    const third = await openSessionEvents({
      root,
      sessionId,
      files,
      now: fixedNow,
    });

    assert.deepEqual(
      await third.record({ type: "load", item: skill, cause: "automatic" }),
      {
        type: "load",
        item: skill,
        cause: "automatic",
        time: fixedTime,
        round: 3,
      },
    );
    assert.equal(await third.record({ type: "use", item: skill }), null);

    const persisted = await readPersistedEvents(root, sessionId);
    assertDocumentedSchema(persisted);
    assert.deepEqual(third.list(), persisted);
    assert.deepEqual(
      persisted.map((event) => [
        event.type,
        event.item?.kind ?? null,
        event.cause ?? null,
        event.round,
      ]),
      [
        ["load", "skill", "user", 1],
        ["load", "tool", "automatic", 1],
        ["load", "belt", "user", 1],
        ["use", "skill", null, 1],
        ["round-end", null, null, 1],
        ["use", "tool", null, 2],
        ["use", "belt", null, 2],
        ["unload", "skill", null, 2],
        ["round-end", null, null, 2],
        ["load", "skill", "automatic", 3],
      ],
    );
  } finally {
    await removeTempRoot(temp);
  }
});

test("unloading one kind leaves other kinds usable across restart without extra fields", async () => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "event-kind-unload-")),
  );
  const root = join(temp, "events");
  const sessionId = "synthetic-unload-session";
  const files = tempEventFiles();

  try {
    const first = await openSessionEvents({
      root,
      sessionId,
      files,
      now: fixedNow,
    });

    await first.record({ type: "load", item: skill, cause: "automatic" });
    await first.record({ type: "load", item: tool, cause: "user" });
    await first.record({ type: "load", item: belt, cause: "automatic" });
    await first.record({ type: "unload", item: tool });
    await first.record({ type: "round-end" });

    const reopened = await openSessionEvents({
      root,
      sessionId,
      files,
      now: fixedNow,
    });

    await assert.rejects(
      reopened.record({ type: "use", item: tool }),
      /not loaded/,
    );
    assert.deepEqual(await reopened.record({ type: "use", item: skill }), {
      type: "use",
      item: skill,
      time: fixedTime,
      round: 2,
    });
    assert.deepEqual(await reopened.record({ type: "use", item: belt }), {
      type: "use",
      item: belt,
      time: fixedTime,
      round: 2,
    });

    const persisted = await readPersistedEvents(root, sessionId);
    assertDocumentedSchema(persisted);
    assert.deepEqual(reopened.list(), persisted);
    assert.deepEqual(
      persisted.map((event) => [
        event.type,
        event.item?.kind ?? null,
        event.cause ?? null,
        event.round,
      ]),
      [
        ["load", "skill", "automatic", 1],
        ["load", "tool", "user", 1],
        ["load", "belt", "automatic", 1],
        ["unload", "tool", null, 1],
        ["round-end", null, null, 1],
        ["use", "skill", null, 2],
        ["use", "belt", null, 2],
      ],
    );
  } finally {
    await removeTempRoot(temp);
  }
});

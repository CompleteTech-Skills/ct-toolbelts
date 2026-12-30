import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const item = { kind: "skill", id: "writer" };
const other = { kind: "tool", id: "search" };
const memoryRoot = resolve(tmpdir(), "session-events-memory");
const sessionPath = (id) =>
  join(memoryRoot, `${createHash("sha256").update(id).digest("hex")}.jsonl`);

function memoryFiles({ append } = {}) {
  const files = new Map();
  return {
    files,
    api: {
      async mkdir() {},
      async read(path) {
        return files.get(path) ?? null;
      },
      async append(path, text) {
        if (append) await append(path, text);
        files.set(path, (files.get(path) ?? "") + text);
      },
    },
  };
}

function opener(files, sessionId = "session-a") {
  let tick = 0;
  return openSessionEvents({
    root: memoryRoot,
    sessionId,
    files,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
}

test("rounds start at one and advance after round-end", async () => {
  const { api } = memoryFiles();
  const events = await opener(api);
  assert.equal(
    (await events.record({ type: "load", item, cause: "user" })).round,
    1,
  );
  assert.equal((await events.record({ type: "round-end" })).round, 1);
  assert.equal((await events.record({ type: "use", item })).round, 2);
  assert.equal(events.list()[2].round, 2);
});

test("use is recorded once, including after reopening", async () => {
  const { api } = memoryFiles();
  const first = await opener(api);
  await first.record({ type: "load", item, cause: "user" });
  assert.equal((await first.record({ type: "use", item })).type, "use");
  assert.equal(await first.record({ type: "use", item }), null);
  const reopened = await opener(api);
  assert.equal(await reopened.record({ type: "use", item }), null);
  assert.equal(reopened.list().length, 2);
});

test("automatic load cause is stored apart from the item", async () => {
  const { api, files } = memoryFiles();
  const events = await opener(api);
  await events.record({
    type: "load",
    item: { kind: "belt", id: "daily" },
    cause: "automatic",
  });
  assert.deepEqual(JSON.parse([...files.values()][0]), {
    type: "load",
    item: { kind: "belt", id: "daily" },
    cause: "automatic",
    time: "2026-01-01T00:00:00.000Z",
    round: 1,
  });
});

test("extra fields and unsafe identifiers are refused without echoing values", async () => {
  const { api } = memoryFiles();
  const events = await opener(api);
  for (const event of [
    { type: "round-end", secret: "private" },
    { type: "load", item, cause: "automatic", secret: "private" },
    { type: "wat" },
    { type: "use", item: { kind: "skill", id: "private value" } },
    { type: "use", item: { kind: "skill", id: "" } },
    { type: "use", item: { kind: "skill", id: "x".repeat(301) } },
  ]) {
    await assert.rejects(events.record(event), (error) => {
      assert.equal(String(error).includes("private"), false);
      assert.equal(String(error).includes("x".repeat(20)), false);
      return true;
    });
  }
  assert.equal(events.list().length, 0);
});

test("sessions use separate SHA-256 JSONL paths", async () => {
  const { api, files } = memoryFiles();
  const a = await opener(api, "alpha");
  const b = await opener(api, "beta");
  await a.record({ type: "round-end" });
  await b.record({ type: "round-end" });
  assert.equal(files.size, 2);
  assert.ok([...files.keys()].includes(sessionPath("alpha")));
  assert.equal(a.list().length, 1);
  assert.equal(b.list().length, 1);
});

test("native temporary paths locate persisted sessions and damaged histories", async () => {
  const { api, files } = memoryFiles();
  const path = sessionPath("session-a");
  const saved = {
    type: "round-end",
    time: "2026-01-01T00:00:00.000Z",
    round: 1,
  };
  files.set(path, `${JSON.stringify(saved)}\r\n`);
  const events = await opener(api);
  assert.equal(events.list().length, 1);
  await events.record({ type: "round-end" });
  assert.equal(files.size, 1);
  assert.equal((await opener(api)).list()[1].round, 2);
  files.set(path, "{bad}\r\n");
  await assert.rejects(opener(api), /Invalid session event/);
});

test("opening ignores one incomplete final line and appends on a new line", async () => {
  const { api, files } = memoryFiles();
  const initial = {
    type: "round-end",
    time: "2026-01-01T00:00:00.000Z",
    round: 1,
  };
  const file = sessionPath("session-a");
  files.set(file, `${JSON.stringify(initial)}\n{"type":"load"`);
  const events = await opener(api);
  assert.equal(events.list().length, 1);
  await events.record({ type: "round-end" });
  assert.match(files.get(file), /\n\{"type":"round-end"/);
  assert.equal(events.list()[1].round, 2);
});

test("damage before the last line throws", async () => {
  const { api, files } = memoryFiles();
  const file = sessionPath("session-a");
  files.set(file, "{bad}\n");
  await assert.rejects(opener(api));
});

test("use of an unloaded item throws and failed append leaves state unchanged", async () => {
  let fail = true;
  const { api } = memoryFiles({
    append: async () => {
      if (fail) throw new Error("write failed");
    },
  });
  const events = await opener(api);
  await assert.rejects(events.record({ type: "use", item }));
  assert.deepEqual(events.list(), []);
  fail = false;
  await events.record({ type: "load", item, cause: "user" });
  fail = true;
  await assert.rejects(events.record({ type: "use", item }));
  assert.equal(events.list().length, 1);
  fail = false;
  assert.equal((await events.record({ type: "use", item })).type, "use");
});

test("parallel records append and appear in call order", async () => {
  const { api, files } = memoryFiles({
    append: () => new Promise((resolve) => setTimeout(resolve, 2)),
  });
  const events = await opener(api);
  const results = await Promise.all([
    events.record({ type: "load", item, cause: "user" }),
    events.record({ type: "load", item: other, cause: "automatic" }),
    events.record({ type: "round-end" }),
  ]);
  assert.deepEqual(
    results.map((event) => event.round),
    [1, 1, 1],
  );
  assert.deepEqual(
    events.list().map((event) => event.type),
    ["load", "load", "round-end"],
  );
  assert.equal([...files.values()][0].trim().split("\n").length, 3);
});

test("node file adapter creates private directories and files; relative roots are refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "session-events-"));
  try {
    await assert.rejects(
      openSessionEvents({
        root: "relative",
        sessionId: "x",
        files: nodeEventFiles(),
        now: () => new Date(),
      }),
    );
    const events = await openSessionEvents({
      root: join(root, "events"),
      sessionId: "x",
      files: nodeEventFiles(),
      now: () => new Date(),
    });
    await events.record({ type: "round-end" });
    const directory = await stat(join(root, "events"));
    const path = join(
      root,
      "events",
      createHash("sha256").update("x").digest("hex") + ".jsonl",
    );
    const file = await stat(path);
    assert.equal(directory.isDirectory(), true);
    assert.equal(file.isFile(), true);
    if (process.platform !== "win32") {
      assert.equal(directory.mode & 0o777, 0o700);
      assert.equal(file.mode & 0o777, 0o600);
    }
    assert.match(await readFile(path, "utf8"), /round-end/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

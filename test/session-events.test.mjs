import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  open,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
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
  const locks = new Map();
  return {
    files,
    api: {
      async mkdir() {},
      async read(path) {
        return files.get(path) ?? null;
      },
      async truncate(path, length) {
        files.set(
          path,
          Buffer.from(files.get(path)).subarray(0, length).toString(),
        );
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
          release = resolve;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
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
  assert.equal((await opener(api)).list()[1].round, 2);
  assert.equal(files.get(file).includes('{"type":"load"'), false);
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

test("failed append does not expose another handle's replayed events", async () => {
  const { api } = memoryFiles();
  const first = await opener(api);
  const second = await opener(api);
  await first.record({ type: "round-end" });
  const append = api.append;
  api.append = async () => {
    throw new Error("write failed");
  };
  await assert.rejects(second.record({ type: "round-end" }), /write failed/);
  assert.deepEqual(second.list(), []);
  api.append = append;
  assert.equal((await second.record({ type: "round-end" })).round, 2);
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
  if (process.platform === "win32") {
    await assert.rejects(
      openSessionEvents({
        root: join(tmpdir(), "events"),
        sessionId: "x",
        files: nodeEventFiles(),
        now: () => new Date(),
      }),
      /privacy cannot be verified/,
    );
    return;
  }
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
    assert.equal(directory.mode & 0o777, 0o700);
    assert.equal(file.mode & 0o777, 0o600);
    assert.match(await readFile(path, "utf8"), /round-end/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("record snapshots inputs before queued work starts", async () => {
  const { api } = memoryFiles();
  const events = await opener(api);
  const ref = { kind: "skill", id: "writer" };
  const input = { type: "load", item: ref, cause: "user" };
  const pending = events.record(input);
  ref.id = "other";
  input.cause = "automatic";
  assert.equal((await pending).item.id, "writer");
  assert.equal(events.list()[0].cause, "user");
});

test("restored events and nested items cannot change", async () => {
  const { api } = memoryFiles();
  const first = await opener(api);
  await first.record({ type: "load", item, cause: "user" });
  await first.record({ type: "round-end" });
  const reopened = await opener(api);
  assert.throws(() => {
    reopened.list()[1].round = 100;
  }, TypeError);
  assert.throws(() => {
    reopened.list()[0].item.id = "changed";
  }, TypeError);
  assert.equal(reopened.list()[1].round, 1);
});

test("separate handles replay persisted state and coordinate overlapping writes", async () => {
  let release;
  let block = false;
  const { api } = memoryFiles({
    append: async () => {
      if (block)
        await new Promise((resolve) => {
          release = resolve;
        });
    },
  });
  const a = await opener(api);
  const b = await opener(api);
  await a.record({ type: "round-end" });
  assert.equal((await b.record({ type: "round-end" })).round, 2);
  block = true;
  const pending = a.record({ type: "round-end" });
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  const next = b.record({ type: "round-end" });
  block = false;
  release();
  await pending;
  assert.equal((await next).round, 4);
  assert.deepEqual(
    (await opener(api)).list().map((event) => event.round),
    [1, 2, 3, 4],
  );
});

test("failed writes reconcile both complete and partial bytes before retry", async () => {
  for (const partial of [false, true]) {
    const { api, files } = memoryFiles();
    const original = api.append;
    let fail = true;
    api.append = async (path, text) => {
      if (fail) {
        fail = false;
        files.set(
          path,
          (files.get(path) ?? "") + (partial ? text.slice(0, 12) : text),
        );
        throw new Error("write failed");
      }
      await original(path, text);
    };
    const events = await opener(api);
    await assert.rejects(events.record({ type: "round-end" }), /write failed/);
    assert.equal(events.list().length, 0);
    assert.equal(
      (await events.record({ type: "round-end" })).round,
      partial ? 1 : 2,
    );
    assert.deepEqual(
      (await opener(api)).list().map((e) => e.round),
      partial ? [1] : [1, 2],
    );
  }
});

test("node adapter locks across instances and restricts an existing file before append", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-lock-"));
  try {
    let modeAtWrite;
    const a = nodeEventFiles(async (...args) => {
      const handle = await open(...args);
      return new Proxy(handle, {
        get(target, key) {
          if (key === "appendFile")
            return async (...writeArgs) => {
              modeAtWrite = (await target.stat()).mode & 0o777;
              return target.appendFile(...writeArgs);
            };
          const value = target[key];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    const b = nodeEventFiles();
    const path = join(root, "events.jsonl");
    await writeFile(path, "old", { mode: 0o644 });
    await chmod(path, 0o644);
    const modulePath = new URL(
      "../packages/core/src/session-events.ts",
      import.meta.url,
    ).href;
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        `
      import { nodeEventFiles } from ${JSON.stringify(modulePath)};
      await nodeEventFiles().withLock(process.argv[1], async () => {
        console.log("locked");
        await new Promise((resolve) => setInterval(resolve, 10000));
      });
    `,
        path,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.stdout.once("data", resolve);
    });
    let acquired = false;
    const waiting = b.withLock(path, async () => {
      acquired = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(acquired, false);
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    await waiting;
    assert.equal(acquired, true);
    await b.withLock(path, async () => {});
    await a.append(path, "new");
    if (process.platform !== "win32") assert.equal(modeAtWrite, 0o600);
    if (process.platform !== "win32")
      assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(await readFile(path, "utf8"), "oldnew");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Windows roots fail closed when private ACLs cannot be verified", async () => {
  const files = nodeEventFiles(open, "win32");
  await assert.rejects(
    files.mkdir(join(tmpdir(), "events")),
    /privacy cannot be verified/,
  );
});

test("existing shared roots are rejected without changing their permissions", async () => {
  if (process.platform === "win32") return;
  const root = await mkdtemp(join(tmpdir(), "events-shared-"));
  try {
    await chmod(root, 0o755);
    await writeFile(join(root, "unrelated"), "data");
    await assert.rejects(
      openSessionEvents({
        root,
        sessionId: "x",
        files: nodeEventFiles(),
        now: () => new Date(),
      }),
      /root must be private/,
    );
    assert.equal((await stat(root)).mode & 0o777, 0o755);
    assert.equal(await readFile(join(root, "unrelated"), "utf8"), "data");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("node adapters queue overlapping operations within one process", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-queue-"));
  try {
    const path = join(root, "session");
    let release;
    let entered;
    const ready = new Promise((resolve) => {
      entered = resolve;
    });
    const first = nodeEventFiles().withLock(path, async () => {
      entered();
      await new Promise((resolve) => {
        release = resolve;
      });
    });
    await ready;
    let ran = false;
    const second = nodeEventFiles().withLock(path, async () => {
      ran = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ran, false);
    release();
    await Promise.all([first, second]);
    assert.equal(ran, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("stale lock recovery serializes competing child processes", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-stale-lock-"));
  try {
    const path = join(root, "session");
    await import("node:fs/promises").then(({ symlink }) =>
      symlink("999999999:stale", `${path}.lock`),
    );
    const modulePath = new URL(
      "../packages/core/src/session-events.ts",
      import.meta.url,
    ).href;
    const script = `
      import { appendFile } from "node:fs/promises";
      import { nodeEventFiles } from ${JSON.stringify(modulePath)};
      await nodeEventFiles().withLock(process.argv[1], async () => {
        await appendFile(process.argv[2], "x");
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    `;
    const marker = join(root, "marker");
    const run = () =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            "--experimental-strip-types",
            "--input-type=module",
            "-e",
            script,
            path,
            marker,
          ],
          { stdio: "ignore" },
        );
        child.once("error", reject);
        child.once("exit", (code) =>
          code === 0 ? resolve() : reject(new Error(`child exited ${code}`)),
        );
      });
    await Promise.all([run(), run()]);
    assert.equal(await readFile(marker, "utf8"), "xx");
    await nodeEventFiles().withLock(path, async () => {});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lock release tolerates a missing lock and preserves a replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-release-lock-"));
  try {
    const path = join(root, "session");
    const files = nodeEventFiles();
    await files.withLock(path, async () => {
      await import("node:fs/promises").then(({ unlink }) =>
        unlink(`${path}.lock`),
      );
    });
    await files.withLock(path, async () => {});
    let replace;
    await files.withLock(path, async () => {
      await import("node:fs/promises").then(async ({ unlink, symlink }) => {
        await unlink(`${path}.lock`);
        replace = `${process.pid}:replacement`;
        await symlink(replace, `${path}.lock`);
      });
    });
    assert.equal(
      await import("node:fs/promises").then(({ readlink }) =>
        readlink(`${path}.lock`),
      ),
      replace,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

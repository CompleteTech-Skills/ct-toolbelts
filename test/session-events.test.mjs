import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  link,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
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

async function removeTempRoot(root, remove = rm) {
  for (let attempt = 0; ; attempt++) {
    try {
      await remove(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error.code !== "ENOTEMPTY" || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

test("temporary session roots retry transient ENOTEMPTY during cleanup", async () => {
  const attempts = [];
  await removeTempRoot("/synthetic/session-root", async (path, options) => {
    attempts.push([path, options]);
    if (attempts.length === 1) {
      const error = new Error("directory changed during cleanup");
      error.code = "ENOTEMPTY";
      throw error;
    }
  });
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], [
    "/synthetic/session-root",
    { recursive: true, force: true },
  ]);
});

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
  const root = await mkdtemp(join(tmpdir(), "session-events-"));
  try {
    await assert.rejects(
      openSessionEvents({
        root: "relative",
        sessionId: "x",
        files: nodeEventFiles(),
        now: () => new Date(),
      }),
      /root must be absolute/,
    );
    const opening = openSessionEvents({
      root: join(root, "events"),
      sessionId: "x",
      files: nodeEventFiles(),
      now: () => new Date(),
    });
    if (process.platform === "win32") {
      await assert.rejects(opening, /privacy cannot be verified/);
      assert.deepEqual(await readdir(root), []);
      return;
    }
    const events = await opening;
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
    await removeTempRoot(root);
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
    if (process.platform !== "win32") await chmod(path, 0o644);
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
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let acquired = false;
    let waiting;
    try {
      await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) =>
          reject(
            new Error(`lock holder exited ${code} before acquiring the lock`),
          ),
        );
        child.stdout.once("data", resolve);
      });
      waiting = b.withLock(path, async () => {
        acquired = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(acquired, false);
    } finally {
      if (child.kill("SIGKILL"))
        await new Promise((resolve) => child.once("exit", resolve));
    }
    await waiting;
    assert.equal(acquired, true);
    await b.withLock(path, async () => {});
    await a.append(path, "new");
    if (process.platform !== "win32") assert.equal(modeAtWrite, 0o600);
    if (process.platform !== "win32")
      assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(await readFile(path, "utf8"), "oldnew");
  } finally {
    await removeTempRoot(root);
  }
});

test("stale lock recovery keeps the lock path gated until recovery finishes", async (t) => {
  if (process.platform === "win32")
    return t.skip("symlink locks are unavailable");
  const root = await mkdtemp(join(tmpdir(), "events-stale-lock-"));
  try {
    const path = join(root, "session");
    await symlink("0:dead", `${path}.lock`);
    let renamed;
    const paused = new Promise((resolve) => {
      renamed = resolve;
    });
    let resumeRename;
    const hold = new Promise((resolve) => {
      resumeRename = resolve;
    });
    const files = nodeEventFiles(open, process.platform, async (from, to) => {
      await import("node:fs/promises").then(({ rename }) => rename(from, to));
      if (from === `${path}.lock`) {
        renamed();
        await hold;
      }
    });
    let firstEntered = false;
    let secondEntered = false;
    const first = files.withLock(path, async () => {
      firstEntered = true;
    });
    await paused;
    const second = files.withLock(path, async () => {
      secondEntered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(secondEntered, false);
    resumeRename();
    await Promise.all([first, second]);
    assert.equal(firstEntered, true);
    assert.equal(secondEntered, true);
    assert.deepEqual(await readdir(root), []);
  } finally {
    await removeTempRoot(root);
  }
});

for (const platform of new Set([process.platform, "win32"])) {
  test(`stale recovery gates fail closed without moving the lock (${platform})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "events-stale-gate-"));
    try {
      const path = join(root, "session");
      const recovery = `${path}.lock.recovery`;
      await seedLock(recovery, "0:stale", platform);
      let renames = 0;
      let entered = false;
      const files = nodeEventFiles(open, platform, async (...args) => {
        renames++;
        return import("node:fs/promises").then(({ rename }) => rename(...args));
      });
      const attempt = () =>
        files.withLock(path, async () => {
          entered = true;
        });
      await assert.rejects(attempt(), /stale session recovery lock/i);
      await assert.rejects(attempt(), /stale session recovery lock/i);
      assert.equal(entered, false);
      assert.equal(renames, 0);
      assert.equal(
        platform === "win32"
          ? await readFile(recovery, "utf8")
          : await readlink(recovery),
        "0:stale",
      );
    } finally {
      await removeTempRoot(root);
    }
  });
}

test("a recovery owner that has already released its gate is not a stale gate", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "events-gate-"));
  t.after(() => removeTempRoot(root));
  const path = join(root, "session");
  const gate = `${path}.lock.recovery`;
  await seedLock(gate, "0:departed", "win32");
  let released = false;
  const files = nodeEventFiles(open, "win32", rename, {
    async readFile(file, encoding) {
      const value = await readFile(file, encoding);
      if (file === gate && !released) {
        // The other process releases and exits between our read and PID check.
        await unlink(gate);
        released = true;
      }
      return value;
    },
  });
  assert.equal(await files.withLock(path, async () => "entered"), "entered");
  assert.equal(released, true);
  assert.deepEqual(await readdir(root), []);
});

test("Windows sharing errors during stale recovery retry only the affected file operation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "events-retry-"));
  t.after(() => removeTempRoot(root));
  const path = join(root, "session");
  const lock = `${path}.lock`;
  const gate = `${lock}.recovery`;
  await seedLock(lock, "0:dead", "win32");
  const failed = new Set();
  function interrupt(operation, code) {
    if (failed.has(operation)) return;
    failed.add(operation);
    throw Object.assign(new Error(operation), { code });
  }
  const files = nodeEventFiles(
    open,
    "win32",
    async (from, to) => {
      assert.equal(from, lock);
      assert.ok(await readFile(gate, "utf8"));
      interrupt("move stale lock", "EPERM");
      await rename(from, to);
    },
    {
      async link(from, to) {
        if (to === gate) interrupt("publish gate", "EACCES");
        await link(from, to);
      },
      async readFile(file, encoding) {
        if (file === lock) interrupt("read owner", "EBUSY");
        return readFile(file, encoding);
      },
      async unlink(file) {
        if (file === gate) interrupt("release gate", "EPERM");
        if (file === lock) interrupt("release lock", "EACCES");
        await unlink(file);
      },
    },
  );
  let calls = 0;
  await files.withLock(path, async () => {
    calls++;
    assert.match(await readFile(lock, "utf8"), new RegExp(`^${process.pid}:`));
  });
  assert.equal(calls, 1);
  assert.equal(failed.size, 5);
  assert.deepEqual(await readdir(root), []);
});

test("a Windows release retry leaves a replacement owner alone", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "events-release-"));
  t.after(() => removeTempRoot(root));
  const path = join(root, "session");
  const lock = `${path}.lock`;
  const replacement = `${process.pid}:replacement`;
  let attempts = 0;
  const files = nodeEventFiles(open, "win32", rename, {
    async unlink(file) {
      if (file === lock && ++attempts === 1) {
        await unlink(lock);
        await seedLock(lock, replacement, "win32");
        throw Object.assign(new Error("file in use"), { code: "EBUSY" });
      }
      await unlink(file);
    },
  });
  await files.withLock(path, async () => {});
  assert.equal(attempts, 1);
  assert.equal(await readFile(lock, "utf8"), replacement);
});

test("Windows locks publish complete owner records without privileged symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-win-lock-"));
  try {
    const path = join(root, "session");
    const files = nodeEventFiles(open, "win32");
    const lock = `${path}.lock`;
    const checkOwner = async () => {
      assert.ok((await stat(lock)).isFile());
      const [pid, token] = (await readFile(lock, "utf8")).split(":");
      assert.equal(pid, String(process.pid));
      assert.ok(token);
    };
    await files.withLock(path, checkOwner);
    await writeFile(lock, "0:stale");
    await files.withLock(path, checkOwner);
    assert.deepEqual(await readdir(root), []);
  } finally {
    await removeTempRoot(root);
  }
});

test("macOS locks publish complete owner records as regular files", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-macos-lock-"));
  try {
    const path = join(root, "session");
    const files = nodeEventFiles(open, "darwin");
    const lock = `${path}.lock`;
    await files.withLock(path, async () => {
      assert.ok((await stat(lock)).isFile());
      const [pid, token] = (await readFile(lock, "utf8")).split(":");
      assert.equal(pid, String(process.pid));
      assert.ok(token);
    });
    assert.deepEqual(await readdir(root), []);
  } finally {
    await removeTempRoot(root);
  }
});

test("macOS lock recovery reads and removes a stale legacy symlink", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-macos-legacy-lock-"));
  try {
    const path = join(root, "session");
    const lock = `${path}.lock`;
    await symlink("0:old-owner", lock);
    const files = nodeEventFiles(open, "darwin");
    await files.withLock(path, async () => {
      assert.ok((await stat(lock)).isFile());
      assert.equal(
        (await readFile(lock, "utf8")).split(":")[0],
        String(process.pid),
      );
    });
    assert.deepEqual(await readdir(root), []);
  } finally {
    await removeTempRoot(root);
  }
});

test("a failed Windows owner write leaves no partial lock or temporary file", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-win-write-"));
  try {
    const files = nodeEventFiles(async (...args) => {
      const handle = await open(...args);
      return {
        async writeFile() {
          await handle.writeFile("partial");
          throw new Error("owner write failed");
        },
        close: () => handle.close(),
      };
    }, "win32");
    await assert.rejects(
      files.withLock(join(root, "session"), async () => {
        assert.fail("entered without a complete owner");
      }),
      /owner write failed/,
    );
    assert.deepEqual(await readdir(root), []);
  } finally {
    await removeTempRoot(root);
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
  const root = await mkdtemp(join(tmpdir(), "events-shared-"));
  try {
    if (process.platform !== "win32") await chmod(root, 0o755);
    const mode = (await stat(root)).mode;
    await writeFile(join(root, "unrelated"), "data");
    await assert.rejects(
      openSessionEvents({
        root,
        sessionId: "x",
        files: nodeEventFiles(),
        now: () => new Date(),
      }),
      process.platform === "win32"
        ? /privacy cannot be verified/
        : /root must be private/,
    );
    assert.equal((await stat(root)).mode, mode);
    assert.equal(await readFile(join(root, "unrelated"), "utf8"), "data");
  } finally {
    await removeTempRoot(root);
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
    await removeTempRoot(root);
  }
});

async function seedLock(path, owner, platform = process.platform) {
  if (platform === "win32") await writeFile(path, owner, { flag: "wx" });
  else await symlink(owner, path);
}

test("stale lock recovery serializes competing child processes", async (t) => {
  // Windows cannot reliably create the symlink used by the POSIX simulation.
  const platforms =
    process.platform === "win32"
      ? ["win32"]
      : new Set([process.platform, "darwin", "win32"]);
  for (const platform of platforms) {
    // Await each platform case so Node 22 keeps failures under this parent.
    await t.test(`serializes competing processes (${platform})`, async () => {
      const root = await mkdtemp(join(tmpdir(), "events-stale-lock-"));
      try {
        const path = join(root, "session");
        await seedLock(`${path}.lock`, "0:stale", platform);
        const modulePath = new URL(
          "../packages/core/src/session-events.ts",
          import.meta.url,
        ).href;
        const script = `
      import { appendFile, readFile, unlink, writeFile } from "node:fs/promises";
      import { nodeEventFiles } from ${JSON.stringify(modulePath)};
      const ready = process.argv[2] + ".ready";
      await appendFile(ready, "x");
      while ((await readFile(ready, "utf8")).length < 4) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await nodeEventFiles(undefined, process.argv[3]).withLock(process.argv[1], async () => {
        const active = process.argv[2] + ".active";
        await writeFile(active, "busy", { flag: "wx" });
        await appendFile(process.argv[2], "x");
        await new Promise((resolve) => setTimeout(resolve, 20));
        await unlink(active);
      });
    `;
        const marker = join(root, "marker");
        const run = () =>
          promisify(execFile)(
            process.execPath,
            [
              "--experimental-strip-types",
              "--input-type=module",
              "-e",
              script,
              path,
              marker,
              platform,
            ],
            { timeout: 30_000 },
          );
        // Keep child output for failure details and finish all writers before cleanup.
        const results = await Promise.allSettled([run(), run(), run(), run()]);
        const failures = results.flatMap((result, index) =>
          result.status !== "rejected"
            ? []
            : [
                `lock contender ${index + 1} failed on ${platform}: ${
                  result.reason instanceof Error
                    ? [
                        result.reason.message,
                        result.reason.code,
                        result.reason.signal,
                        result.reason.stderr?.trim(),
                      ]
                        .filter(Boolean)
                        .join(": ")
                    : String(result.reason)
                }`,
              ],
        );
        assert.deepEqual(failures, [], `lock contenders failed on ${platform}`);
        assert.equal(
          await readFile(marker, "utf8"),
          "xxxx",
          `all contenders must finish on ${platform}`,
        );
        await unlink(`${marker}.ready`);
        await nodeEventFiles(open, platform).withLock(path, async () => {});
        assert.deepEqual(await readdir(root), ["marker"]);
      } finally {
        await removeTempRoot(root);
      }
    });
  }
});

test("lock release tolerates a missing lock and preserves a replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "events-release-lock-"));
  try {
    const path = join(root, "session");
    const files = nodeEventFiles();
    const lock = `${path}.lock`;
    await files.withLock(path, () => unlink(lock));
    await files.withLock(path, async () => {});
    const replacement = `${process.pid}:replacement`;
    await files.withLock(path, async () => {
      await unlink(lock);
      await seedLock(lock, replacement);
    });
    const owner =
      process.platform === "win32"
        ? await readFile(lock, "utf8")
        : await readlink(lock);
    assert.equal(owner, replacement);
  } finally {
    await removeTempRoot(root);
  }
});

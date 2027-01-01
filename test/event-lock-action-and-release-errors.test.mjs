import assert from "node:assert/strict";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { nodeEventFiles } from "../packages/core/src/session-events.ts";

function errno(code) {
  return Object.assign(new Error(code), { code });
}

function releaseAttempts(count) {
  return Array(count).fill(["read", "unlink"]).flat();
}

async function fixture(t, platform, removeLock, readLock = readFile) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "event-release-")));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const path = join(root, "events.jsonl");
  const lock = `${path}.lock`;
  const calls = [];
  const files = nodeEventFiles(undefined, platform, undefined, {
    async readFile(file, encoding) {
      if (file !== lock) return readFile(file, encoding);
      calls.push("read");
      return readLock(file, encoding);
    },
    async unlink(file) {
      if (file !== lock) return unlink(file);
      calls.push("unlink");
      return removeLock(file);
    },
  });
  return { root, path, lock, files, calls };
}

for (const code of ["EPERM", "EBUSY", "EACCES"]) {
  test(`Windows retries ${code} twice without repeating the action`, async (t) => {
    let attempts = 0;
    const { root, path, files, calls } = await fixture(
      t,
      "win32",
      async (file) => {
        if (++attempts <= 2) throw errno(code);
        await unlink(file);
      },
    );
    const action = t.mock.fn(async () => "recorded");
    assert.equal(await files.withLock(path, action), "recorded");
    assert.equal(action.mock.callCount(), 1);
    assert.deepEqual(calls, releaseAttempts(3));
    assert.deepEqual(await readdir(root), []);
  });
}

for (const actionFails of [true, false]) {
  const source = actionFails ? "action" : "release";
  test(
    `persistent Windows deletion failure preserves the ${source} error and frees the queue`,
    { timeout: 5000 },
    async (t) => {
      const actionError = new Error("append failed");
      const releaseError = errno("EPERM");
      const expected = actionFails ? actionError : releaseError;
      const { root, path, lock, files, calls } = await fixture(
        t,
        "win32",
        async () => {
          throw releaseError;
        },
      );
      const action = t.mock.fn(async () => {
        if (actionFails) throw actionError;
        return "recorded";
      });
      const next = t.mock.fn(async () => {});
      const first = files.withLock(path, action);
      const queued = nodeEventFiles(undefined, "win32").withLock(path, next);
      try {
        await assert.rejects(first, (error) => error === expected);
        assert.equal(action.mock.callCount(), 1);
        assert.equal(next.mock.callCount(), 0);
        // The first attempt and all 20 retries must check ownership.
        assert.deepEqual(calls, releaseAttempts(21));
      } finally {
        // Simulate recovery of the lock that could not be deleted.
        await unlink(lock);
        await queued;
      }
      assert.equal(next.mock.callCount(), 1);
      assert.deepEqual(await readdir(root), []);
    },
  );
}

test("Windows leaves a replacement owner alone after a failed action", async (t) => {
  const replacement = `${process.pid}:replacement`;
  const actionError = new Error("append failed");
  let busy = false;
  const { path, lock, files, calls } = await fixture(
    t,
    "win32",
    async () => {
      busy = true;
      throw errno("EBUSY");
    },
    async (file, encoding) => {
      // Another owner took the lock between the failed unlink and the retry.
      if (busy) {
        await unlink(file);
        await writeFile(file, replacement, { flag: "wx" });
      }
      return readFile(file, encoding);
    },
  );
  const action = t.mock.fn(async () => {
    throw actionError;
  });
  await assert.rejects(
    files.withLock(path, action),
    (error) => error === actionError,
  );
  assert.equal(action.mock.callCount(), 1);
  assert.deepEqual(calls, ["read", "unlink", "read"]);
  assert.equal(await readFile(lock, "utf8"), replacement);
});

test("macOS immediately reports a denied release after a successful action", async (t) => {
  const denied = errno("EPERM");
  const { root, path, lock, files, calls } = await fixture(
    t,
    "darwin",
    async () => {
      throw denied;
    },
  );
  const action = t.mock.fn(async () => "recorded");
  await assert.rejects(
    files.withLock(path, action),
    (error) => error === denied,
  );
  assert.equal(action.mock.callCount(), 1);
  assert.deepEqual(calls, ["read", "unlink"]);
  assert.deepEqual(await readdir(root), [basename(lock)]);
});

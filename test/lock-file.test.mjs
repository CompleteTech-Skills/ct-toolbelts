import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openLockFile } from "../packages/core/src/lock-file.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";

function errno(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function fakeHandle() {
  return {
    closed: false,
    async close() {
      this.closed = true;
    },
  };
}

test("win32 retries EPERM twice and then acquires the lock", async () => {
  const handle = fakeHandle();
  let calls = 0;
  const waits = [];
  const result = await openLockFile("cache.json.lock", {
    platform: "win32",
    delay: async (ms) => {
      waits.push(ms);
    },
    open: async (path, flags, mode) => {
      assert.equal(path, "cache.json.lock");
      assert.equal(flags, "wx");
      assert.equal(mode, 0o600);
      calls += 1;
      if (calls <= 2) throw errno("EPERM");
      return handle;
    },
  });
  assert.equal(result, handle);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 10]);
});

test("win32 retries EBUSY and EACCES transiently", async () => {
  for (const code of ["EBUSY", "EACCES"]) {
    const handle = fakeHandle();
    let calls = 0;
    const result = await openLockFile("cache.json.lock", {
      platform: "win32",
      delay: async () => undefined,
      open: async () => {
        calls += 1;
        if (calls <= 2) throw errno(code);
        return handle;
      },
    });
    assert.equal(result, handle);
    assert.equal(calls, 3);
  }
});

test("win32 lasting EPERM ends with that error within a second", async () => {
  const persistent = errno("EPERM", "permission denied");
  let calls = 0;
  const start = Date.now();
  await assert.rejects(
    openLockFile("cache.json.lock", {
      platform: "win32",
      open: async () => {
        calls += 1;
        throw persistent;
      },
    }),
    (error) => error === persistent,
  );
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 1000, `expected < 1000ms, got ${elapsed}ms`);
  assert.ok(calls > 1 && calls < 50, `unexpected attempt count: ${calls}`);
});

test("linux and macOS treat EPERM, EBUSY, and EACCES as immediate errors", async () => {
  for (const platform of ["linux", "darwin"]) {
    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
      const original = errno(code);
      let calls = 0;
      await assert.rejects(
        openLockFile("cache.json.lock", {
          platform,
          delay: async () => {
            assert.fail("should not delay on non-win32");
          },
          open: async () => {
            calls += 1;
            throw original;
          },
        }),
        (error) => error === original,
      );
      assert.equal(calls, 1);
    }
  }
});

test("win32 does not retry unrelated errors like ENOENT", async () => {
  const original = errno("ENOENT");
  let calls = 0;
  await assert.rejects(
    openLockFile("cache.json.lock", {
      platform: "win32",
      delay: async () => {
        assert.fail("should not delay on ENOENT");
      },
      open: async () => {
        calls += 1;
        throw original;
      },
    }),
    (error) => error === original,
  );
  assert.equal(calls, 1);
});

test("onExist runs only for EEXIST, not for transient win32 errors", async () => {
  const handle = fakeHandle();
  let calls = 0;
  let existCalls = 0;
  const result = await openLockFile("cache.json.lock", {
    platform: "win32",
    delay: async () => undefined,
    onExist: async () => {
      existCalls += 1;
    },
    open: async () => {
      calls += 1;
      if (calls === 1) throw errno("EPERM");
      if (calls === 2) throw errno("EEXIST");
      return handle;
    },
  });
  assert.equal(result, handle);
  assert.equal(calls, 3);
  assert.equal(existCalls, 1);
});

test("maxAttempts 0 throws EEXIST immediately while still retrying win32 EPERM", async () => {
  const existing = errno("EEXIST");
  let existCalls = 0;
  await assert.rejects(
    openLockFile("lock.recovery", {
      platform: "win32",
      maxAttempts: 0,
      delay: async () => {
        assert.fail("should not wait on EEXIST with maxAttempts 0");
      },
      open: async () => {
        existCalls += 1;
        throw existing;
      },
    }),
    (error) => error === existing,
  );
  assert.equal(existCalls, 1);

  const handle = fakeHandle();
  let transientCalls = 0;
  const result = await openLockFile("lock.recovery", {
    platform: "win32",
    maxAttempts: 0,
    delay: async () => undefined,
    open: async () => {
      transientCalls += 1;
      if (transientCalls === 1) throw errno("EPERM");
      return handle;
    },
  });
  assert.equal(result, handle);
  assert.equal(transientCalls, 2);
});

test("nodeCacheFile.withLock retries transient win32 EPERM and closes handle", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-lock-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const handle = fakeHandle();
  let calls = 0;
  let ran = false;
  const cacheFile = nodeCacheFile(join(dir, "cache.json"), {
    platform: "win32",
    delay: async () => undefined,
    open: async () => {
      calls += 1;
      if (calls <= 2) throw errno("EPERM");
      return handle;
    },
  });
  const value = await cacheFile.withLock(async () => {
    ran = true;
    assert.equal(handle.closed, true);
    return 42;
  });
  assert.equal(value, 42);
  assert.equal(ran, true);
  assert.equal(calls, 3);
});

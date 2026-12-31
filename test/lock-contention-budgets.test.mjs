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

test("win32 uses separate EEXIST and transient budgets (transient first)", async () => {
  const handle = fakeHandle();
  const sequence = ["EPERM", "EEXIST", "EBUSY", "EEXIST", "EACCES"];
  const waits = [];
  let existCalls = 0;
  let calls = 0;

  const result = await openLockFile("cache.json.lock", {
    platform: "win32",
    mode: 0o640,
    delayMs: 15,
    maxAttempts: 2,
    maxTransientAttempts: 3,
    delay: async (ms) => {
      waits.push(ms);
    },
    onExist: async () => {
      existCalls += 1;
    },
    open: async (path, flags, mode) => {
      assert.equal(path, "cache.json.lock");
      assert.equal(flags, "wx");
      assert.equal(mode, 0o640);
      const code = sequence[calls];
      calls += 1;
      if (code) throw errno(code);
      return handle;
    },
  });

  assert.equal(result, handle);
  assert.equal(calls, 6);
  assert.equal(existCalls, 2);
  assert.deepEqual(waits, [15, 15, 15, 15, 15]);
});

test("win32 uses separate EEXIST and transient budgets (EEXIST first)", async () => {
  const handle = fakeHandle();
  const sequence = ["EEXIST", "EPERM", "EEXIST", "EBUSY", "EEXIST"];
  const waits = [];
  let existCalls = 0;
  let calls = 0;

  const result = await openLockFile("cache.json.lock", {
    platform: "win32",
    maxAttempts: 3,
    maxTransientAttempts: 2,
    delayMs: 7,
    delay: async (ms) => {
      waits.push(ms);
    },
    onExist: async () => {
      existCalls += 1;
    },
    open: async (path, flags, mode) => {
      assert.equal(path, "cache.json.lock");
      assert.equal(flags, "wx");
      assert.equal(mode, 0o600);
      const code = sequence[calls];
      calls += 1;
      if (code) throw errno(code);
      return handle;
    },
  });

  assert.equal(result, handle);
  assert.equal(calls, 6);
  assert.equal(existCalls, 3);
  assert.deepEqual(waits, [7, 7, 7, 7, 7]);
});

test("win32 throws original EEXIST when EEXIST budget runs out first", async () => {
  const finalExist = errno("EEXIST", "still locked");
  const sequence = [
    errno("EPERM"),
    errno("EEXIST"),
    errno("EBUSY"),
    finalExist,
  ];
  const waits = [];
  let existCalls = 0;
  let calls = 0;

  await assert.rejects(
    openLockFile("cache.json.lock", {
      platform: "win32",
      maxAttempts: 1,
      maxTransientAttempts: 5,
      delayMs: 12,
      delay: async (ms) => {
        waits.push(ms);
      },
      onExist: async () => {
        existCalls += 1;
      },
      open: async () => {
        const error = sequence[calls];
        calls += 1;
        throw error;
      },
    }),
    (error) => error === finalExist,
  );

  assert.equal(calls, 4);
  assert.equal(existCalls, 1);
  assert.deepEqual(waits, [12, 12, 12]);
});

test("win32 throws original transient error when transient budget runs out first", async () => {
  const finalTransient = errno("EACCES", "access denied");
  const sequence = [
    errno("EEXIST"),
    errno("EPERM"),
    errno("EEXIST"),
    finalTransient,
  ];
  const waits = [];
  let existCalls = 0;
  let calls = 0;

  await assert.rejects(
    openLockFile("cache.json.lock", {
      platform: "win32",
      maxAttempts: 5,
      maxTransientAttempts: 1,
      delayMs: 9,
      delay: async (ms) => {
        waits.push(ms);
      },
      onExist: async () => {
        existCalls += 1;
      },
      open: async () => {
        const error = sequence[calls];
        calls += 1;
        throw error;
      },
    }),
    (error) => error === finalTransient,
  );

  assert.equal(calls, 4);
  assert.equal(existCalls, 2);
  assert.deepEqual(waits, [9, 9, 9]);
});

test("zero maxAttempts allows transient retries then throws EEXIST immediately", async () => {
  const existing = errno("EEXIST", "already held");
  const sequence = [errno("EPERM"), errno("EBUSY"), existing];
  const waits = [];
  let existCalls = 0;
  let calls = 0;

  await assert.rejects(
    openLockFile("cache.json.lock", {
      platform: "win32",
      maxAttempts: 0,
      maxTransientAttempts: 2,
      delayMs: 5,
      delay: async (ms) => {
        waits.push(ms);
      },
      onExist: async () => {
        existCalls += 1;
      },
      open: async () => {
        const error = sequence[calls];
        calls += 1;
        throw error;
      },
    }),
    (error) => error === existing,
  );

  assert.equal(calls, 3);
  assert.equal(existCalls, 0);
  assert.deepEqual(waits, [5, 5]);
});

test("zero maxTransientAttempts allows EEXIST retries then throws transient immediately", async () => {
  const transient = errno("EPERM", "deleting");
  const sequence = [errno("EEXIST"), errno("EEXIST"), transient];
  const waits = [];
  let existCalls = 0;
  let calls = 0;

  await assert.rejects(
    openLockFile("cache.json.lock", {
      platform: "win32",
      maxAttempts: 2,
      maxTransientAttempts: 0,
      delayMs: 6,
      delay: async (ms) => {
        waits.push(ms);
      },
      onExist: async () => {
        existCalls += 1;
      },
      open: async () => {
        const error = sequence[calls];
        calls += 1;
        throw error;
      },
    }),
    (error) => error === transient,
  );

  assert.equal(calls, 3);
  assert.equal(existCalls, 2);
  assert.deepEqual(waits, [6, 6]);
});

test("zero allowances throw immediately on first EEXIST or transient error", async () => {
  for (const code of ["EEXIST", "EPERM", "EBUSY", "EACCES"]) {
    const original = errno(code);
    let calls = 0;
    let existCalls = 0;
    await assert.rejects(
      openLockFile("cache.json.lock", {
        platform: "win32",
        maxAttempts: 0,
        maxTransientAttempts: 0,
        delay: async () => {
          assert.fail("should not delay when both allowances are zero");
        },
        onExist: async () => {
          existCalls += 1;
        },
        open: async () => {
          calls += 1;
          throw original;
        },
      }),
      (error) => error === original,
    );
    assert.equal(calls, 1);
    assert.equal(existCalls, 0);
  }
});

test("onExist rejection propagates without delaying or retrying", async () => {
  const hookError = new Error("onExist failed");
  const sequence = [errno("EPERM"), errno("EEXIST")];
  let calls = 0;
  let existCalls = 0;

  await assert.rejects(
    openLockFile("cache.json.lock", {
      platform: "win32",
      maxAttempts: 3,
      maxTransientAttempts: 3,
      delay: async () => {
        if (existCalls > 0)
          assert.fail("should not delay after onExist throws");
      },
      onExist: async () => {
        existCalls += 1;
        throw hookError;
      },
      open: async () => {
        const error = sequence[calls];
        calls += 1;
        throw error;
      },
    }),
    (error) => error === hookError,
  );

  assert.equal(calls, 2);
  assert.equal(existCalls, 1);
});

test("non-Windows platforms fail immediately on EPERM, EBUSY, and EACCES", async () => {
  for (const platform of ["linux", "darwin"]) {
    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
      const original = errno(code);
      let calls = 0;
      let existCalls = 0;
      await assert.rejects(
        openLockFile("cache.json.lock", {
          platform,
          maxAttempts: 5,
          maxTransientAttempts: 5,
          delay: async () => {
            assert.fail(`should not delay for ${code} on ${platform}`);
          },
          onExist: async () => {
            existCalls += 1;
          },
          open: async () => {
            calls += 1;
            throw original;
          },
        }),
        (error) => error === original,
      );
      assert.equal(calls, 1);
      assert.equal(existCalls, 0);
    }
  }
});

test("nodeCacheFile.withLock separates win32 budgets with fake open and clock", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-lock-budget-")));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const handle = fakeHandle();
  const sequence = ["EPERM", "EEXIST", "EBUSY", "EEXIST"];
  const waits = [];
  let calls = 0;
  let ran = false;

  const cacheFile = nodeCacheFile(join(dir, "cache.json"), {
    platform: "win32",
    maxAttempts: 2,
    maxTransientAttempts: 2,
    delayMs: 11,
    delay: async (ms) => {
      waits.push(ms);
    },
    open: async (path, flags, mode) => {
      assert.equal(path, join(dir, "cache.json.lock"));
      assert.equal(flags, "wx");
      assert.equal(mode, 0o600);
      const code = sequence[calls];
      calls += 1;
      if (code) throw errno(code);
      return handle;
    },
  });

  const value = await cacheFile.withLock(async () => {
    ran = true;
    assert.equal(handle.closed, true);
    return "ok";
  });

  assert.equal(value, "ok");
  assert.equal(ran, true);
  assert.equal(calls, 5);
  assert.deepEqual(waits, [11, 11, 11, 11]);
});

test("nodeCacheFile.withLock rejects with original EEXIST when exhausted after transient errors", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-lock-budget-")));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const finalExist = errno("EEXIST", "lock held");
  const sequence = [
    errno("EPERM"),
    errno("EBUSY"),
    errno("EEXIST"),
    finalExist,
  ];
  const waits = [];
  let calls = 0;
  let ran = false;

  const cacheFile = nodeCacheFile(join(dir, "cache.json"), {
    platform: "win32",
    maxAttempts: 1,
    maxTransientAttempts: 3,
    delayMs: 8,
    delay: async (ms) => {
      waits.push(ms);
    },
    open: async () => {
      const error = sequence[calls];
      calls += 1;
      throw error;
    },
  });

  await assert.rejects(
    cacheFile.withLock(async () => {
      ran = true;
    }),
    (error) => error === finalExist,
  );

  assert.equal(ran, false);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [8, 8, 8]);
});

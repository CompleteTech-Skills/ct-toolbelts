import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

function errno(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function fakeHandle(closeError) {
  return {
    closed: false,
    async close() {
      this.closed = true;
      if (closeError !== undefined) throw closeError;
    },
  };
}

async function sandbox(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-lock-rm-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("win32 retries delayed lock removal across EPERM, EBUSY, and EACCES", async (t) => {
  const dir = await sandbox(t);
  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    const cachePath = join(dir, `${code}.json`);
    const lockPath = `${cachePath}.lock`;
    const handle = fakeHandle();
    const waits = [];
    let removeCalls = 0;
    let operationCalls = 0;

    const cacheFile = nodeCacheFile(cachePath, {
      platform: "win32",
      delayMs: 7,
      delay: async (ms) => {
        waits.push(ms);
      },
      open: async () => handle,
      remove: async (target, options) => {
        assert.equal(target, lockPath);
        assert.deepEqual(options, { force: true });
        removeCalls += 1;
        if (removeCalls <= 2) throw errno(code);
      },
    });

    const result = await cacheFile.withLock(async () => {
      operationCalls += 1;
      assert.equal(handle.closed, true);
      return `ok-${code}`;
    });

    assert.equal(result, `ok-${code}`);
    assert.equal(operationCalls, 1);
    assert.equal(removeCalls, 3);
    assert.deepEqual(waits, [7, 7]);
  }
});

test("win32 succeeds when lock removal clears on the last allowed retry", async (t) => {
  const dir = await sandbox(t);
  const cachePath = join(dir, "last-retry.json");
  const maxTransientAttempts = 3;
  const waits = [];
  let removeCalls = 0;
  let operationCalls = 0;

  const cacheFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts,
    delayMs: 5,
    delay: async (ms) => {
      waits.push(ms);
    },
    open: async () => fakeHandle(),
    remove: async () => {
      removeCalls += 1;
      if (removeCalls <= maxTransientAttempts) throw errno("EBUSY");
    },
  });

  const result = await cacheFile.withLock(async () => {
    operationCalls += 1;
    return "last-retry-ok";
  });

  assert.equal(result, "last-retry-ok");
  assert.equal(operationCalls, 1);
  assert.equal(removeCalls, maxTransientAttempts + 1);
  assert.deepEqual(waits, [5, 5, 5]);
});

test("win32 surfaces the release failure after exhausting retries on successful work", async (t) => {
  const dir = await sandbox(t);
  const cachePath = join(dir, "exhausted.json");
  const maxTransientAttempts = 3;
  const finalError = errno("EPERM", "still locked");
  const waits = [];
  let removeCalls = 0;
  let operationCalls = 0;

  const cacheFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts,
    delayMs: 4,
    delay: async (ms) => {
      waits.push(ms);
    },
    open: async () => fakeHandle(),
    remove: async () => {
      removeCalls += 1;
      if (removeCalls === maxTransientAttempts + 1) throw finalError;
      throw errno("EPERM", `attempt-${removeCalls}`);
    },
  });

  await assert.rejects(
    cacheFile.withLock(async () => {
      operationCalls += 1;
      return "completed";
    }),
    (error) => error === finalError,
  );

  assert.equal(operationCalls, 1);
  assert.equal(removeCalls, maxTransientAttempts + 1);
  assert.deepEqual(waits, [4, 4, 4]);
});

test("linux and macOS surface lock removal errors immediately without retrying", async (t) => {
  const dir = await sandbox(t);
  for (const platform of ["linux", "darwin"]) {
    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
      const cachePath = join(dir, `${platform}-${code}.json`);
      const original = errno(code, `${platform} ${code}`);
      let removeCalls = 0;
      let operationCalls = 0;

      const cacheFile = nodeCacheFile(cachePath, {
        platform,
        delay: async () => {
          assert.fail(`unexpected delay on ${platform}`);
        },
        open: async () => fakeHandle(),
        remove: async () => {
          removeCalls += 1;
          throw original;
        },
      });

      await assert.rejects(
        cacheFile.withLock(async () => {
          operationCalls += 1;
          return "done";
        }),
        (error) => error === original,
      );

      assert.equal(operationCalls, 1);
      assert.equal(removeCalls, 1);
    }
  }
});

test("win32 does not retry non-transient lock removal errors", async (t) => {
  const dir = await sandbox(t);
  const cachePath = join(dir, "non-transient.json");
  const original = errno("EIO", "disk error");
  let removeCalls = 0;
  let operationCalls = 0;

  const cacheFile = nodeCacheFile(cachePath, {
    platform: "win32",
    delay: async () => {
      assert.fail("unexpected delay on non-transient error");
    },
    open: async () => fakeHandle(),
    remove: async () => {
      removeCalls += 1;
      throw original;
    },
  });

  await assert.rejects(
    cacheFile.withLock(async () => {
      operationCalls += 1;
      return "done";
    }),
    (error) => error === original,
  );

  assert.equal(operationCalls, 1);
  assert.equal(removeCalls, 1);
});

test("operation failure is preserved when lock removal also fails", async (t) => {
  const dir = await sandbox(t);
  for (const platform of ["win32", "linux", "darwin"]) {
    const cachePath = join(dir, `op-and-rm-${platform}.json`);
    const operationError = new Error(`operation failed on ${platform}`);
    const cleanupError = errno("EPERM", `cleanup failed on ${platform}`);
    const waits = [];
    let removeCalls = 0;
    let operationCalls = 0;

    const cacheFile = nodeCacheFile(cachePath, {
      platform,
      maxTransientAttempts: 2,
      delayMs: 3,
      delay: async (ms) => {
        waits.push(ms);
      },
      open: async () => fakeHandle(),
      remove: async () => {
        removeCalls += 1;
        throw cleanupError;
      },
    });

    await assert.rejects(
      cacheFile.withLock(async () => {
        operationCalls += 1;
        throw operationError;
      }),
      (error) => error === operationError,
    );

    assert.equal(operationCalls, 1);
    if (platform === "win32") {
      assert.equal(removeCalls, 3);
      assert.deepEqual(waits, [3, 3]);
    } else {
      assert.equal(removeCalls, 1);
      assert.deepEqual(waits, []);
    }
  }
});

test("handle close failure is preserved when lock removal also fails", async (t) => {
  const dir = await sandbox(t);
  for (const platform of ["win32", "linux", "darwin"]) {
    const cachePath = join(dir, `close-and-rm-${platform}.json`);
    const closeError = errno("EIO", `close failed on ${platform}`);
    const cleanupError = errno("EBUSY", `cleanup failed on ${platform}`);
    const waits = [];
    let removeCalls = 0;
    let operationCalls = 0;

    const cacheFile = nodeCacheFile(cachePath, {
      platform,
      maxTransientAttempts: 2,
      delayMs: 2,
      delay: async (ms) => {
        waits.push(ms);
      },
      open: async () => fakeHandle(closeError),
      remove: async () => {
        removeCalls += 1;
        throw cleanupError;
      },
    });

    await assert.rejects(
      cacheFile.withLock(async () => {
        operationCalls += 1;
        return "should-not-run";
      }),
      (error) => error === closeError,
    );

    assert.equal(operationCalls, 0);
    if (platform === "win32") {
      assert.equal(removeCalls, 3);
      assert.deepEqual(waits, [2, 2]);
    } else {
      assert.equal(removeCalls, 1);
      assert.deepEqual(waits, []);
    }
  }
});

test("failed lock acquisition never runs the operation or removes another writer's lock", async (t) => {
  const dir = await sandbox(t);
  const cachePath = join(dir, "other-writer.json");
  const lockPath = `${cachePath}.lock`;
  await writeFile(lockPath, "other-writer", "utf8");

  const existError = errno("EEXIST", "lock held");
  let removeCalls = 0;
  let operationCalls = 0;

  const heldLock = nodeCacheFile(cachePath, {
    platform: "win32",
    maxAttempts: 0,
    delay: async () => {
      assert.fail("should not delay when maxAttempts is 0");
    },
    open: async () => {
      throw existError;
    },
    remove: async () => {
      removeCalls += 1;
    },
  });

  await assert.rejects(
    heldLock.withLock(async () => {
      operationCalls += 1;
    }),
    (error) => error === existError,
  );

  assert.equal(operationCalls, 0);
  assert.equal(removeCalls, 0);
  assert.equal(await readFile(lockPath, "utf8"), "other-writer");

  const permError = errno("EPERM", "cannot open");
  const deniedLock = nodeCacheFile(cachePath, {
    platform: "linux",
    delay: async () => {
      assert.fail("should not delay on linux EPERM");
    },
    open: async () => {
      throw permError;
    },
    remove: async () => {
      removeCalls += 1;
    },
  });

  await assert.rejects(
    deniedLock.withLock(async () => {
      operationCalls += 1;
    }),
    (error) => error === permError,
  );

  assert.equal(operationCalls, 0);
  assert.equal(removeCalls, 0);
  assert.equal(await readFile(lockPath, "utf8"), "other-writer");
});

test("shared daily-budget handoff holds across 50 rounds with transient win32 lock removal delays", async (t) => {
  const root = await sandbox(t);
  const memoryPolicy = { saveToDisk: false, keepMs: 0 };
  const answer = (n) => ({ ok: true, results: [n] });

  for (let round = 0; round < 50; round += 1) {
    const path = join(root, `round-${round}`, "cache.json");
    let now = Date.UTC(2026, 0, 1, 12);
    let removeAttempts = 0;

    const create = () =>
      createSearchCache({
        file: nodeCacheFile(path, {
          platform: "win32",
          delayMs: 1,
          delay: async () => undefined,
          remove: async (target, options) => {
            removeAttempts += 1;
            if (removeAttempts % 3 === 1) throw errno("EPERM");
            if (removeAttempts % 3 === 2) throw errno("EBUSY");
            await rm(target, options);
          },
        }),
        now: () => now,
      });

    const a = create();
    const b = create();
    await a.clear();
    await b.clear();

    let asks = 0;
    const search = (cache, text) =>
      cache.search(
        "s",
        { text },
        { ...memoryPolicy, dailyLimit: 2 },
        async () => answer(++asks),
      );

    for (const [i, cache] of [a, b, a, b].entries()) {
      const response = await search(cache, String(i));
      assert.equal(response.ok, i < 2, `round ${round} request ${i}`);
    }
    assert.equal(asks, 2, `round ${round} day 1 asks`);

    now = Date.UTC(2026, 0, 2);
    const responses = await Promise.all(
      [a, b, a, b, a, b].map((cache, i) => search(cache, String(i))),
    );
    assert.equal(
      responses.filter((response) => response.ok).length,
      2,
      `round ${round} day 2 ok count`,
    );
    assert.equal(asks, 4, `round ${round} day 2 asks`);
    assert.equal(
      (await search(create(), "restart")).kind,
      "limit-reached",
      `round ${round} restart blocked`,
    );
    assert.ok(removeAttempts > 0, `round ${round} exercised remove`);
  }
});

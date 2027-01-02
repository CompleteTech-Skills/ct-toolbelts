import assert from "node:assert/strict";
import test from "node:test";
import {
  openLockFile,
  retryWindowsFileOperation,
} from "../packages/core/src/lock-file.ts";

function errno(code) {
  return Object.assign(new Error(code), { code });
}

// A finite script makes unexpected extra retries fail the test without hanging.
function fakeFile(errors, overrides = {}) {
  const result = { async close() {} };
  const calls = { attempts: 0, waits: [], onExist: 0 };
  async function attempt() {
    const error = errors[calls.attempts++];
    if (error) throw error;
    return result;
  }
  const options = {
    platform: "win32",
    open: attempt,
    async delay(ms) {
      calls.waits.push(ms);
    },
    async onExist() {
      calls.onExist++;
    },
    ...overrides,
  };
  return {
    options,
    result,
    calls,
    openLockFile: () => openLockFile("cache.json.lock", options),
    retryWindowsFileOperation: () =>
      retryWindowsFileOperation(attempt, options),
  };
}

const invalidCounts = [
  NaN,
  Infinity,
  -Infinity,
  -1,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
  "2",
  null,
];
const invalidDelays = [
  NaN,
  Infinity,
  -Infinity,
  -1,
  0,
  1.5,
  2_147_483_648,
  "10",
  null,
];

for (const name of ["openLockFile", "retryWindowsFileOperation"]) {
  const invalid = {
    maxTransientAttempts: invalidCounts,
    delayMs: invalidDelays,
  };
  if (name === "openLockFile") invalid.maxAttempts = invalidCounts;

  for (const [field, values] of Object.entries(invalid)) {
    test(`${name} rejects invalid ${field} before any work`, async () => {
      for (const value of values) {
        const file = fakeFile([], { [field]: value });
        await assert.rejects(
          file[name](),
          { name: "RangeError", message: new RegExp(field) },
          `${field} = ${value}`,
        );
        assert.deepEqual(file.calls, { attempts: 0, waits: [], onExist: 0 });
      }
    });
  }

  test(`${name} allows the timer boundaries and succeeds on the last retry`, async () => {
    for (const delayMs of [1, 2_147_483_647]) {
      const file = fakeFile([errno("EPERM"), errno("EPERM")], {
        maxTransientAttempts: 2,
        delayMs,
      });
      assert.equal(await file[name](), file.result);
      assert.deepEqual(file.calls, {
        attempts: 3,
        waits: [delayMs, delayMs],
        onExist: 0,
      });
    }
  });

  test(`${name} preserves the last EPERM after the default 200 ms of waits`, async () => {
    const errors = Array.from({ length: 21 }, () => errno("EPERM"));
    const file = fakeFile(errors);
    await assert.rejects(file[name](), (error) => error === errors[20]);
    assert.deepEqual(file.calls, {
      attempts: 21,
      waits: Array(20).fill(10),
      onExist: 0,
    });
  });

  test(`${name} keeps its settings when options change during a wait`, async () => {
    const last = errno("EACCES");
    const file = fakeFile([errno("EBUSY"), errno("EPERM"), last], {
      maxTransientAttempts: 2,
      delayMs: 7,
      async delay(ms) {
        file.calls.waits.push(ms);
        file.options.maxTransientAttempts = Infinity;
        file.options.delayMs = NaN;
        file.options.platform = "linux";
      },
    });
    await assert.rejects(file[name](), (error) => error === last);
    await assert.rejects(file[name](), RangeError);
    assert.deepEqual(file.calls, { attempts: 3, waits: [7, 7], onExist: 0 });
  });

  test(`${name} makes one attempt with zero retries`, async () => {
    const original = errno("EPERM");
    const file = fakeFile([original], { maxTransientAttempts: 0 });
    await assert.rejects(file[name](), (error) => error === original);
    assert.deepEqual(file.calls, { attempts: 1, waits: [], onExist: 0 });
  });

  test(`${name} immediately propagates Windows sharing errors on Linux and macOS`, async () => {
    for (const platform of ["linux", "darwin"]) {
      for (const code of ["EPERM", "EACCES", "EBUSY"]) {
        const original = errno(code);
        const file = fakeFile([original], { platform });
        await assert.rejects(file[name](), (error) => error === original);
        assert.deepEqual(file.calls, { attempts: 1, waits: [], onExist: 0 });
      }
    }
  });
}

test("openLockFile keeps the original contention budget separate from Windows retries", async () => {
  const last = errno("EEXIST");
  const file = fakeFile([errno("EPERM"), errno("EEXIST"), last], {
    maxAttempts: 1,
    maxTransientAttempts: 1,
    async delay(ms) {
      file.calls.waits.push(ms);
      file.options.maxAttempts = NaN;
    },
  });
  await assert.rejects(file.openLockFile(), (error) => error === last);
  assert.deepEqual(file.calls, { attempts: 3, waits: [10, 10], onExist: 1 });
});

test("openLockFile with zero EEXIST retries still retries Windows errors", async () => {
  const held = errno("EEXIST");
  const file = fakeFile([errno("EBUSY"), held], { maxAttempts: 0 });
  await assert.rejects(file.openLockFile(), (error) => error === held);
  assert.deepEqual(file.calls, { attempts: 2, waits: [10], onExist: 0 });
});

test("openLockFile defaults to 500 contention retries", async () => {
  const held = errno("EEXIST");
  const file = fakeFile(Array(501).fill(held));
  await assert.rejects(file.openLockFile(), (error) => error === held);
  assert.deepEqual(file.calls, {
    attempts: 501,
    waits: Array(500).fill(10),
    onExist: 500,
  });
});

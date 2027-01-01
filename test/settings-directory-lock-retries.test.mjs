import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nodeSettingsFiles,
  SettingsFileError,
} from "../packages/core/src/settings-file.ts";

function codedError(code) {
  return Object.assign(new Error(code), { code });
}

async function makeTempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "ct-settings-lock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("lock directory acquisition and release retry Windows transient errors", async (t) => {
  for (const code of ["EPERM", "EBUSY", "EACCES"]) {
    await t.test(code, async (t) => {
      const dir = await makeTempDir(t);
      let mkdirCalls = 0;
      let rmdirCalls = 0;
      let delays = 0;
      const files = nodeSettingsFiles({
        platform: "win32",
        delay: async () => {
          delays++;
        },
        makeLockDirectory: async (path) => {
          mkdirCalls++;
          if (mkdirCalls === 1) throw codedError(code);
          await mkdir(path);
        },
        removeLockDirectory: async (path) => {
          rmdirCalls++;
          if (rmdirCalls === 1) throw codedError(code);
          await rmdir(path);
        },
      });
      let actions = 0;
      await files.withLock(join(dir, "settings.json"), async () => {
        actions++;
      });
      assert.equal(actions, 1);
      assert.equal(mkdirCalls, 2);
      assert.equal(rmdirCalls, 2);
      assert.equal(delays, 2);
    });
  }
});

test("permanent Windows cleanup errors exhaust the short retry budget after success", async (t) => {
  const dir = await makeTempDir(t);
  let calls = 0;
  let delays = 0;
  const files = nodeSettingsFiles({
    platform: "win32",
    maxTransientAttempts: 2,
    delay: async () => {
      delays++;
    },
    removeLockDirectory: async () => {
      calls++;
      throw codedError("EPERM");
    },
  });
  let actions = 0;
  await assert.rejects(
    files.withLock(join(dir, "settings.json"), async () => {
      actions++;
    }),
    { code: "EPERM" },
  );
  assert.equal(actions, 1);
  assert.equal(calls, 3);
  assert.equal(delays, 2);
});

test("permanent acquisition errors exhaust retries and other platforms fail immediately", async (t) => {
  const dir = await makeTempDir(t);
  for (const platform of ["win32", "linux"]) {
    let calls = 0;
    let delays = 0;
    const files = nodeSettingsFiles({
      platform,
      maxTransientAttempts: 2,
      delay: async () => {
        delays++;
      },
      makeLockDirectory: async () => {
        calls++;
        throw codedError("EPERM");
      },
    });
    await assert.rejects(
      files.withLock(join(dir, `${platform}.json`), async () => {}),
      {
        code: "EPERM",
      },
    );
    assert.equal(calls, platform === "win32" ? 3 : 1);
    assert.equal(delays, platform === "win32" ? 2 : 0);
  }
});

test("cleanup failure preserves the action error and EEXIST remains a locked error", async (t) => {
  const dir = await makeTempDir(t);
  const actionError = new Error("action failed");
  const files = nodeSettingsFiles({
    platform: "win32",
    removeLockDirectory: async () => {
      throw codedError("EACCES");
    },
    delay: async () => {},
    maxTransientAttempts: 1,
  });
  await assert.rejects(
    files.withLock(join(dir, "action.json"), async () => {
      throw actionError;
    }),
    (error) => error === actionError,
  );

  const existing = nodeSettingsFiles({
    makeLockDirectory: async () => {
      throw codedError("EEXIST");
    },
  });
  await assert.rejects(
    existing.withLock(join(dir, "locked.json"), async () => {}),
    (error) =>
      error instanceof SettingsFileError &&
      error.message === `Settings file is locked: ${join(dir, "locked.json")}`,
  );
});

test("queued callers proceed after transient release failure and another path progresses independently", async (t) => {
  const dir = await makeTempDir(t);
  let releaseFirst;
  let enteredFirst;
  const firstEntered = new Promise((resolve) => {
    enteredFirst = resolve;
  });
  const holdFirst = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const rmdirAttempts = new Map();
  const files = nodeSettingsFiles({
    platform: "win32",
    delay: async () => {},
    makeLockDirectory: mkdir,
    removeLockDirectory: async (path) => {
      const attempt = (rmdirAttempts.get(path) ?? 0) + 1;
      rmdirAttempts.set(path, attempt);
      if (path.endsWith("shared.json.lock") && attempt === 1) {
        throw codedError("EBUSY");
      }
      await rmdir(path);
    },
  });
  const sharedPath = join(dir, "shared.json");
  let firstActions = 0;
  let secondActions = 0;
  const first = files.withLock(sharedPath, async () => {
    firstActions++;
    enteredFirst();
    await holdFirst;
  });
  await firstEntered;
  const second = files.withLock(sharedPath, async () => {
    secondActions++;
  });
  let independentActions = 0;
  await files.withLock(join(dir, "independent.json"), async () => {
    independentActions++;
  });
  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(firstActions, 1);
  assert.equal(secondActions, 1);
  assert.equal(independentActions, 1);
  assert.equal(rmdirAttempts.get(`${sharedPath}.lock`), 3);
});

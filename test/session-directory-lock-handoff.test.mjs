import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withSession } from "../packages/server/src/session-state.ts";

function errno(code, message = code) {
  return Object.assign(new Error(message), { code });
}

function lockPath(root, sessionId) {
  const id = createHash("sha256").update(sessionId).digest("hex");
  return join(root, `${id}.lock`);
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-session-lock-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("win32 retries transient EPERM, EACCES, and EBUSY during mkdir until success", async (t) => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) {
    await t.test(code, async (t) => {
      const root = await makeTempRoot(t);
      const lock = lockPath(root, "shared");
      const waits = [];
      let mkdirCalls = 0;
      let renameCalls = 0;
      let statCalls = 0;
      let rmCalls = 0;
      let callbackCalls = 0;

      const result = await withSession(
        root,
        "shared",
        async (session) => {
          callbackCalls += 1;
          assert.ok(session.state);
          return "acquired";
        },
        {
          platform: "win32",
          delay: async (ms) => {
            waits.push(ms);
          },
          mkdir: async (path, options) => {
            mkdirCalls += 1;
            if (mkdirCalls <= 2) throw errno(code, `transient ${code}`);
            return mkdir(path, options);
          },
          stat: async (path) => {
            statCalls += 1;
            throw errno("ENOENT", `disappearing ${path}`);
          },
          rename: async (source, destination) => {
            renameCalls += 1;
            return rename(source, destination);
          },
          rm: async (path, options) => {
            rmCalls += 1;
            return rm(path, options);
          },
        },
      );

      assert.equal(result, "acquired");
      assert.equal(mkdirCalls, 3);
      assert.equal(statCalls, 0);
      assert.equal(renameCalls, 1);
      assert.equal(callbackCalls, 1);
      assert.equal(rmCalls, 1);
      assert.deepEqual(waits, [10, 10]);
      await assert.rejects(stat(lock), { code: "ENOENT" });
    });
  }
});

test("win32 persistent denial returns original error within one second", async (t) => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) {
    await t.test(code, async (t) => {
      const root = await makeTempRoot(t);
      const original = errno(code, `persistent ${code}`);
      const waits = [];
      let mkdirCalls = 0;
      let rmCalls = 0;
      let callbackCalls = 0;

      await assert.rejects(
        withSession(
          root,
          "denied",
          async () => {
            callbackCalls += 1;
            return "unreachable";
          },
          {
            platform: "win32",
            delay: async (ms) => {
              waits.push(ms);
            },
            mkdir: async () => {
              mkdirCalls += 1;
              throw original;
            },
            stat: async () => {
              throw errno("ENOENT");
            },
            rm: async () => {
              rmCalls += 1;
            },
          },
        ),
        (error) => error === original,
      );

      const totalWait = waits.reduce((sum, ms) => sum + ms, 0);
      assert.ok(
        totalWait < 1000,
        `expected fake total wait < 1000ms, got ${totalWait}ms`,
      );
      assert.ok(mkdirCalls > 1, `expected retries on win32 ${code}`);
      assert.equal(callbackCalls, 0);
      assert.equal(rmCalls, 0);
    });
  }
});

test("linux and darwin missing permissions fail immediately without extra wait", async (t) => {
  for (const platform of ["linux", "darwin"]) {
    for (const code of ["EPERM", "EACCES", "EBUSY"]) {
      await t.test(`${platform} ${code}`, async (t) => {
        const root = await makeTempRoot(t);
        const original = errno(code, `denied on ${platform}`);
        const waits = [];
        let mkdirCalls = 0;
        let rmCalls = 0;
        let callbackCalls = 0;

        await assert.rejects(
          withSession(
            root,
            "denied",
            async () => {
              callbackCalls += 1;
              return "unreachable";
            },
            {
              platform,
              delay: async (ms) => {
                waits.push(ms);
              },
              mkdir: async () => {
                mkdirCalls += 1;
                throw original;
              },
              stat: async () => {
                throw errno("ENOENT");
              },
              rm: async () => {
                rmCalls += 1;
              },
            },
          ),
          (error) => error === original,
        );

        assert.equal(mkdirCalls, 1);
        assert.deepEqual(waits, []);
        assert.equal(callbackCalls, 0);
        assert.equal(rmCalls, 0);
      });
    }
  }
});

test("ordinary EEXIST contention waits for live owner and preserves stale diagnostics", async (t) => {
  const root = await makeTempRoot(t);
  const lock = lockPath(root, "contended");
  await mkdir(lock);
  await writeFile(
    join(lock, "owner.json"),
    JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      heartbeatAt: Date.now(),
    }),
  );

  const waits = [];
  let mkdirCalls = 0;
  let competitorRmCalls = 0;
  let callbackCalls = 0;

  const value = await withSession(
    root,
    "contended",
    async () => {
      callbackCalls += 1;
      return "after-competitor";
    },
    {
      platform: "win32",
      delay: async (ms) => {
        waits.push(ms);
        if (waits.length === 2) {
          await rm(lock, { recursive: true, force: true });
        }
      },
      mkdir: async (path, options) => {
        mkdirCalls += 1;
        return mkdir(path, options);
      },
      rm: async (path, options) => {
        if (waits.length < 2) competitorRmCalls += 1;
        return rm(path, options);
      },
    },
  );

  assert.equal(value, "after-competitor");
  assert.equal(mkdirCalls, 3);
  assert.equal(competitorRmCalls, 0);
  assert.equal(callbackCalls, 1);
  assert.deepEqual(waits, [10, 10]);

  const staleLock = lockPath(root, "stale");
  await mkdir(staleLock);
  await writeFile(
    join(staleLock, "owner.json"),
    JSON.stringify({
      pid: process.pid,
      startedAt: "2026-12-30T00:00:00.000Z",
      heartbeatAt: Date.now() - 60_000,
    }),
  );
  await assert.rejects(
    withSession(root, "stale", async () => "unreachable", {
      platform: "win32",
      delay: async () => {
        assert.fail("stale lock should reject before waiting");
      },
    }),
    /heartbeat expired/,
  );
});

test("transient win32 mkdir retry never removes competitor lock when EEXIST follows", async (t) => {
  const root = await makeTempRoot(t);
  const lock = lockPath(root, "raced");
  await mkdir(lock);
  await writeFile(
    join(lock, "owner.json"),
    JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      heartbeatAt: Date.now(),
    }),
  );

  const waits = [];
  let mkdirCalls = 0;
  let rmDuringRetry = 0;
  let callbackCalls = 0;

  const value = await withSession(
    root,
    "raced",
    async () => {
      callbackCalls += 1;
      return "won-after-release";
    },
    {
      platform: "win32",
      delay: async (ms) => {
        waits.push(ms);
        if (waits.length === 2) {
          await rm(lock, { recursive: true, force: true });
        }
      },
      mkdir: async (path, options) => {
        mkdirCalls += 1;
        if (mkdirCalls === 1) throw errno("EBUSY", "still deleting");
        return mkdir(path, options);
      },
      rm: async (path, options) => {
        if (callbackCalls === 0) rmDuringRetry += 1;
        return rm(path, options);
      },
    },
  );

  assert.equal(value, "won-after-release");
  assert.equal(rmDuringRetry, 0);
  assert.equal(callbackCalls, 1);
  assert.deepEqual(waits, [10, 10]);
});

test("owner publication failure cleans up created lock without running callback", async (t) => {
  const root = await makeTempRoot(t);
  const lock = lockPath(root, "owner-fail");
  const publishError = errno("EIO", "disk write failed");
  let rmCalls = 0;
  let callbackCalls = 0;

  await assert.rejects(
    withSession(
      root,
      "owner-fail",
      async () => {
        callbackCalls += 1;
        return "unreachable";
      },
      {
        platform: "win32",
        delay: async () => undefined,
        rename: async () => {
          throw publishError;
        },
        rm: async (path, options) => {
          rmCalls += 1;
          if (rmCalls === 1) throw errno("EPERM", "release delayed");
          return rm(path, options);
        },
      },
    ),
    (error) => error === publishError,
  );

  assert.equal(callbackCalls, 0);
  assert.equal(rmCalls, 2);
  await assert.rejects(stat(lock), { code: "ENOENT" });
});

test("transient win32 release failure retries and hands off to the next waiter", async (t) => {
  const root = await makeTempRoot(t);
  const lock = lockPath(root, "handoff");
  const waits = [];
  let releaseCalls = 0;
  let firstCalls = 0;

  const first = await withSession(
    root,
    "handoff",
    async () => {
      firstCalls += 1;
      return "first";
    },
    {
      platform: "win32",
      delay: async (ms) => {
        waits.push(ms);
      },
      rm: async (path, options) => {
        releaseCalls += 1;
        if (releaseCalls === 1) throw errno("EPERM", "handle still closing");
        if (releaseCalls === 2) throw errno("EBUSY", "busy deleting");
        return rm(path, options);
      },
    },
  );

  assert.equal(first, "first");
  assert.equal(firstCalls, 1);
  assert.equal(releaseCalls, 3);
  assert.deepEqual(waits, [10, 10]);
  await assert.rejects(stat(lock), { code: "ENOENT" });

  let secondCalls = 0;
  const second = await withSession(
    root,
    "handoff",
    async () => {
      secondCalls += 1;
      return "second";
    },
    {
      platform: "win32",
      delay: async () => undefined,
    },
  );

  assert.equal(second, "second");
  assert.equal(secondCalls, 1);
});

test("persistent win32 release failure reports cause without repeating callback", async (t) => {
  const root = await makeTempRoot(t);
  const lock = lockPath(root, "release-fail");
  const persistent = errno("EACCES", "cannot remove lock");
  const waits = [];
  let rmCalls = 0;
  let callbackCalls = 0;

  await assert.rejects(
    withSession(
      root,
      "release-fail",
      async () => {
        callbackCalls += 1;
        return "done";
      },
      {
        platform: "win32",
        delay: async (ms) => {
          waits.push(ms);
        },
        rm: async () => {
          rmCalls += 1;
          throw persistent;
        },
      },
    ),
    (error) => {
      assert.match(error.message, /could not release session lock/);
      assert.equal(error.cause, persistent);
      return true;
    },
  );

  assert.equal(callbackCalls, 1);
  assert.ok(rmCalls > 1, "expected bounded retries on win32 release");
  const totalWait = waits.reduce((sum, ms) => sum + ms, 0);
  assert.ok(
    totalWait < 1000,
    `expected fake total wait < 1000ms, got ${totalWait}ms`,
  );
  await rm(lock, { recursive: true, force: true });
});

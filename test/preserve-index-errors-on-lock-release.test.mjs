import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nodeIndexFile } from "../packages/core/src/local-index.ts";

function errno(code) {
  return Object.assign(new Error(code), { code });
}

async function lockedIndex(t, failures, options = {}) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), "index-release-")),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));
  const filename = join(folder, "index.json");
  const lock = `${filename}.lock`;
  const targets = [];
  const waits = [];
  let operations = 0;
  const file = nodeIndexFile(filename, {
    platform: "win32",
    ...options,
    async delay(ms) {
      waits.push(ms);
    },
    async remove(target, options) {
      const failure = failures[targets.length];
      targets.push(target);
      if (failure) throw failure;
      await rm(target, options);
    },
  });

  return {
    run(operation) {
      return file.withLock(async () => {
        operations++;
        return operation(file);
      });
    },
    async checkRecovery(delayCount) {
      assert.equal(operations, 1);
      assert.deepEqual(waits, Array(delayCount).fill(10));
      assert.deepEqual(targets, Array(delayCount + 1).fill(lock));

      // After persistent failures, simulate removal of the abandoned lock.
      if (targets.length === failures.length) await rm(lock);
      const next = nodeIndexFile(filename);
      assert.equal(await next.withLock(async () => "acquired"), "acquired");
    },
  };
}

test("persistent Windows EPERM preserves the operation's own EPERM without replaying it", async (t) => {
  const index = await lockedIndex(t, Array(21).fill(errno("EPERM")));
  const original = errno("EPERM");
  await assert.rejects(
    index.run(async () => {
      throw original;
    }),
    (error) => error === original,
  );
  await index.checkRecovery(20);
});

test("mixed Windows cleanup errors share one retry budget and preserve a falsy rejection", async (t) => {
  const index = await lockedIndex(
    t,
    [errno("EBUSY"), errno("EPERM"), errno("EACCES")],
    {
      maxTransientAttempts: 2,
    },
  );
  await assert.rejects(
    index.run(() => Promise.reject(undefined)),
    (error) => error === undefined,
  );
  await index.checkRecovery(2);
});

test("successful work exposes the final Windows cleanup error", async (t) => {
  const last = errno("EBUSY");
  const index = await lockedIndex(t, [errno("EPERM"), errno("EACCES"), last], {
    maxTransientAttempts: 2,
  });
  await assert.rejects(
    index.run((file) =>
      file.replace(JSON.stringify({ version: 1, records: [] })),
    ),
    (error) => error === last,
  );
  await index.checkRecovery(2);
});

test("cleanup on the last Windows attempt leaves the original rejection intact", async (t) => {
  const index = await lockedIndex(t, [errno("EACCES"), errno("EBUSY")], {
    maxTransientAttempts: 2,
  });
  const original = new Error("read failed");
  await assert.rejects(
    index.run(async () => {
      throw original;
    }),
    (error) => error === original,
  );
  await index.checkRecovery(2);
});

test("cleanup on the last Windows attempt returns the operation result", async (t) => {
  const index = await lockedIndex(t, [errno("EPERM"), errno("EBUSY")], {
    maxTransientAttempts: 2,
  });
  const result = { committed: true };
  assert.equal(await index.run(async () => result), result);
  await index.checkRecovery(2);
});

test("non-Windows cleanup fails immediately and preserves the operation error", async (t) => {
  const index = await lockedIndex(t, [errno("EPERM")], { platform: "linux" });
  const original = new Error("merge failed");
  await assert.rejects(
    index.run(async () => {
      throw original;
    }),
    (error) => error === original,
  );
  await index.checkRecovery(0);
});

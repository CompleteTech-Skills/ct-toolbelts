import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const WINDOWS_TRANSIENT_CODES = ["EPERM", "EBUSY", "EACCES"];

function errno(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (id, name = id) => ({
  id,
  name,
  kind: marked("skill"),
  sources: marked(["listing"]),
  private: false,
  mayBeSaved: true,
});

async function withTempFolder(run) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-lock-release-retry-")),
  );
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("win32 retries two transient failures for EPERM, EBUSY, and EACCES, leaves update readable, and lets a second writer proceed", async () => {
  for (const code of WINDOWS_TRANSIENT_CODES) {
    await withTempFolder(async (folder) => {
      const filename = path.join(folder, "index.json");
      const lockPath = `${filename}.lock`;
      let removeCalls = 0;
      const waits = [];
      let txCalls = 0;

      const firstFile = nodeIndexFile(filename, {
        platform: "win32",
        delay: async (ms) => {
          waits.push(ms);
        },
        remove: async (target, options) => {
          assert.equal(target, lockPath);
          assert.deepEqual(options, { force: true });
          removeCalls += 1;
          if (removeCalls <= 2) throw errno(code);
          await rm(target, options);
        },
      });

      const baseRead = firstFile.read.bind(firstFile);
      const trackedFirstFile = {
        ...firstFile,
        withLock: (operation) =>
          firstFile.withLock(async () => {
            txCalls += 1;
            return await operation();
          }),
        read: baseRead,
      };

      const firstIndex = await openLocalIndex(trackedFirstFile);
      await firstIndex.add("scope-a", [entry("alpha", "Alpha")]);

      assert.equal(txCalls, 1, `${code}: transaction must not replay`);
      assert.equal(removeCalls, 3, `${code}: expected 3 remove attempts`);
      assert.deepEqual(waits, [10, 10], `${code}: expected two 10ms delays`);

      const reopened = await openLocalIndex(nodeIndexFile(filename));
      assert.deepEqual(
        reopened.all().map((item) => item.id),
        ["alpha"],
      );

      await reopened.add("scope-b", [entry("beta", "Beta")]);
      const finalIndex = await openLocalIndex(nodeIndexFile(filename));
      assert.deepEqual(
        finalIndex.all().map((item) => item.id),
        ["alpha", "beta"],
      );
    });
  }
});

test("win32 stops after the default short budget on permanent failure and preserves error identity", async () => {
  await withTempFolder(async (folder) => {
    const filename = path.join(folder, "index.json");
    const persistent = errno("EPERM", "still locked");
    let removeCalls = 0;
    const waits = [];
    let txCalls = 0;

    const indexFile = nodeIndexFile(filename, {
      platform: "win32",
      delay: async (ms) => {
        waits.push(ms);
      },
      remove: async () => {
        removeCalls += 1;
        throw persistent;
      },
    });

    await assert.rejects(
      indexFile.withLock(async () => {
        txCalls += 1;
        return "committed";
      }),
      (error) => error === persistent,
    );

    assert.equal(txCalls, 1);
    assert.equal(removeCalls, 21);
    assert.equal(waits.length, 20);
    assert.ok(waits.every((ms) => ms === 10));
  });
});

test("non-Windows platforms fail immediately on EPERM, EBUSY, and EACCES without retrying or delaying", async () => {
  for (const platform of ["linux", "darwin"]) {
    for (const code of WINDOWS_TRANSIENT_CODES) {
      await withTempFolder(async (folder) => {
        const filename = path.join(folder, "index.json");
        const original = errno(code, `${platform} ${code}`);
        let removeCalls = 0;
        let txCalls = 0;

        const indexFile = nodeIndexFile(filename, {
          platform,
          delay: async () => {
            assert.fail(`unexpected delay on ${platform} for ${code}`);
          },
          remove: async () => {
            removeCalls += 1;
            throw original;
          },
        });

        await assert.rejects(
          indexFile.withLock(async () => {
            txCalls += 1;
          }),
          (error) => error === original,
        );

        assert.equal(txCalls, 1);
        assert.equal(removeCalls, 1);
      });
    }
  }
});

test("win32 does not retry unrelated removal errors like ENOENT", async () => {
  await withTempFolder(async (folder) => {
    const filename = path.join(folder, "index.json");
    const original = errno("ENOENT", "missing");
    let removeCalls = 0;

    const indexFile = nodeIndexFile(filename, {
      platform: "win32",
      delay: async () => {
        assert.fail("should not delay on ENOENT");
      },
      remove: async () => {
        removeCalls += 1;
        throw original;
      },
    });

    await assert.rejects(
      indexFile.withLock(async () => "ok"),
      (error) => error === original,
    );

    assert.equal(removeCalls, 1);
  });
});

test("win32 retries lock cleanup after a rejected operation and preserves the original error", async () => {
  await withTempFolder(async (folder) => {
    const filename = path.join(folder, "index.json");
    const lockPath = `${filename}.lock`;
    const opError = new Error("transaction failed");
    let removeCalls = 0;
    const waits = [];
    let txCalls = 0;

    const indexFile = nodeIndexFile(filename, {
      platform: "win32",
      delay: async (ms) => {
        waits.push(ms);
      },
      remove: async (target, options) => {
        assert.equal(target, lockPath);
        assert.deepEqual(options, { force: true });
        removeCalls += 1;
        if (removeCalls <= 2) throw errno("EBUSY");
        await rm(target, options);
      },
    });

    await assert.rejects(
      indexFile.withLock(async () => {
        txCalls += 1;
        throw opError;
      }),
      (error) => error === opError,
    );

    assert.equal(txCalls, 1);
    assert.equal(removeCalls, 3);
    assert.deepEqual(waits, [10, 10]);

    const secondWriterRan = await nodeIndexFile(filename).withLock(
      async () => true,
    );
    assert.equal(secondWriterRan, true);
  });
});

test("failed lock acquisition does not call remove or delete another writer's lock", async () => {
  await withTempFolder(async (folder) => {
    const filename = path.join(folder, "index.json");
    const lockPath = `${filename}.lock`;
    await writeFile(lockPath, "other-writer", "utf8");
    let removeCalls = 0;
    let txCalls = 0;

    const indexFile = nodeIndexFile(filename, {
      platform: "win32",
      delay: async () => undefined,
      remove: async () => {
        removeCalls += 1;
      },
    });

    await assert.rejects(
      indexFile.withLock(async () => {
        txCalls += 1;
      }),
      (error) => error?.code === "EEXIST",
    );

    assert.equal(txCalls, 0);
    assert.equal(removeCalls, 0);
    assert.equal(await readFile(lockPath, "utf8"), "other-writer");
  });
});

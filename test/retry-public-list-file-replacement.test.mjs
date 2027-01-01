import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { writeBeltList } from "../packages/core/src/write-belt-list.ts";

const INITIAL_BELT = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "license: CC-BY-4.0",
  "items:",
  "  - kind: skill",
  "    name: site-review",
  "    repo: github.com/example-org/skills",
  "    path: skills/site-review",
  '    commit: "0123456789abcdef0123456789abcdef01234567"',
  "",
].join("\n");

const UPDATED_BELT = INITIAL_BELT.replace("1.0.0", "2.0.0");

function errnoError(code, message) {
  const err = new Error(message ?? `${code}: simulated failure`);
  err.code = code;
  return err;
}

async function withTempDir(fn) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "retry-belt-list-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function buildTwoVersions(dir) {
  const beltPath = path.join(dir, "alpha.yaml");
  const indexPath = path.join(dir, "index.json");
  await writeFile(beltPath, INITIAL_BELT, "utf8");
  const initial = buildBeltList(await readBeltFolder(dir));
  assert.equal(initial.ok, true);
  await writeBeltList(indexPath, initial.text);

  const updated = buildBeltList([{ name: "alpha.yaml", text: UPDATED_BELT }]);
  assert.equal(updated.ok, true);
  assert.notEqual(updated.text, initial.text);

  return { indexPath, initialText: initial.text, updatedText: updated.text };
}

function makeTrackingFs(events, overrides = {}) {
  const state = {
    stagedPath: undefined,
    openCount: 0,
    renameCount: 0,
    unlinkCount: 0,
  };
  const fs = {
    async open(filePath, flags, mode) {
      state.openCount += 1;
      events.push("open");
      if (overrides.open) return overrides.open(filePath, flags, mode, state);
      state.stagedPath = filePath;
      const handle = await open(filePath, flags, mode);
      return {
        async writeFile(data, encoding) {
          events.push("writeFile");
          if (overrides.writeFile)
            return overrides.writeFile(handle, data, encoding, state);
          await handle.writeFile(data, encoding);
        },
        async sync() {
          events.push("sync");
          if (overrides.sync) return overrides.sync(handle, state);
          await handle.sync();
        },
        async close() {
          events.push("close");
          if (overrides.close) return overrides.close(handle, state);
          await handle.close();
        },
      };
    },
    async rename(oldPath, newPath) {
      state.renameCount += 1;
      events.push("rename");
      if (overrides.rename) return overrides.rename(oldPath, newPath, state);
      await rename(oldPath, newPath);
    },
    async unlink(filePath) {
      state.unlinkCount += 1;
      events.push("unlink");
      if (overrides.unlink) return overrides.unlink(filePath, state);
      await unlink(filePath);
    },
  };
  return { fs, state };
}

test("writer stays callable with its existing two-argument signature", async () => {
  await withTempDir(async (dir) => {
    const indexPath = path.join(dir, "index.json");
    const content = '{"version":1,"belts":[]}\n';
    await writeBeltList(indexPath, content);
    assert.deepEqual(await readFile(indexPath), Buffer.from(content, "utf8"));
    assert.deepEqual(await readdir(dir), ["index.json"]);
  });
});

test("reader holding destination causes transient retries while prior list remains readable until complete replacement", async () => {
  await withTempDir(async (dir) => {
    const { indexPath, initialText, updatedText } = await buildTwoVersions(dir);
    const readerHandle = await open(indexPath, "r");
    let readerHeld = true;
    const events = [];
    const delays = [];
    const observations = [];
    const transientCodes = ["EPERM", "EBUSY", "EACCES"];

    const { fs, state } = makeTrackingFs(events, {
      async rename(oldPath, newPath, current) {
        const snapshot = await readFile(indexPath);
        observations.push(snapshot.toString("utf8"));
        if (readerHeld) {
          throw errnoError(transientCodes[current.renameCount - 1]);
        }
        await rename(oldPath, newPath);
      },
    });

    try {
      await writeBeltList(indexPath, updatedText, fs, {
        platform: "win32",
        delayMs: 7,
        async delay(ms) {
          delays.push(ms);
          if (delays.length === transientCodes.length) {
            // Confirm reader still sees the exact prior list bytes before release.
            const heldBytes = await readerHandle.readFile();
            assert.deepEqual(heldBytes, Buffer.from(initialText, "utf8"));
            await readerHandle.close();
            readerHeld = false;
          }
        },
      });
    } finally {
      if (readerHeld) {
        await readerHandle.close().catch(() => undefined);
      }
    }

    assert.equal(state.openCount, 1);
    assert.equal(state.renameCount, 4);
    assert.equal(state.unlinkCount, 0);
    assert.deepEqual(delays, [7, 7, 7]);
    assert.deepEqual(events, [
      "open",
      "writeFile",
      "sync",
      "close",
      "rename",
      "rename",
      "rename",
      "rename",
    ]);
    assert.deepEqual(observations, [
      initialText,
      initialText,
      initialText,
      initialText,
    ]);
    assert.deepEqual(
      await readFile(indexPath),
      Buffer.from(updatedText, "utf8"),
    );
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
  });
});

test("replacement succeeds on the final attempt within the default Windows retry bound", async () => {
  await withTempDir(async (dir) => {
    const { indexPath, initialText, updatedText } = await buildTwoVersions(dir);
    const events = [];
    const delays = [];

    const { fs, state } = makeTrackingFs(events, {
      async rename(oldPath, newPath, current) {
        assert.equal(await readFile(indexPath, "utf8"), initialText);
        if (current.renameCount <= 20) {
          throw errnoError("EBUSY", `locked attempt ${current.renameCount}`);
        }
        await rename(oldPath, newPath);
      },
    });

    await writeBeltList(indexPath, updatedText, fs, {
      platform: "win32",
      async delay(ms) {
        delays.push(ms);
      },
    });

    assert.equal(state.openCount, 1);
    assert.equal(state.renameCount, 21);
    assert.equal(state.unlinkCount, 0);
    assert.equal(delays.length, 20);
    assert.ok(delays.every((ms) => ms === 10));
    assert.deepEqual(events.slice(0, 4), [
      "open",
      "writeFile",
      "sync",
      "close",
    ]);
    assert.deepEqual(
      await readFile(indexPath),
      Buffer.from(updatedText, "utf8"),
    );
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
  });
});

test("rename exhaustion preserves prior list, removes staging file, and rejects with original error", async () => {
  await withTempDir(async (dir) => {
    const { indexPath, initialText, updatedText } = await buildTwoVersions(dir);
    const events = [];
    const delays = [];

    const { fs, state } = makeTrackingFs(events, {
      async rename() {
        throw errnoError("EPERM", "destination still locked");
      },
      async unlink(filePath, current) {
        assert.equal(filePath, current.stagedPath);
        await unlink(filePath);
      },
    });

    await assert.rejects(
      () =>
        writeBeltList(indexPath, updatedText, fs, {
          platform: "win32",
          maxTransientAttempts: 3,
          delayMs: 5,
          async delay(ms) {
            delays.push(ms);
          },
        }),
      (err) =>
        err.code === "EPERM" && /destination still locked/.test(err.message),
    );

    assert.equal(state.openCount, 1);
    assert.equal(state.renameCount, 4);
    assert.equal(state.unlinkCount, 1);
    assert.deepEqual(delays, [5, 5, 5]);
    assert.deepEqual(
      await readFile(indexPath),
      Buffer.from(initialText, "utf8"),
    );
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
  });
});

test("cleanup unlink gets an independent retry budget after rename exhaustion", async () => {
  await withTempDir(async (dir) => {
    const { indexPath, initialText, updatedText } = await buildTwoVersions(dir);
    const events = [];
    const delays = [];

    const { fs, state } = makeTrackingFs(events, {
      async rename() {
        throw errnoError("EBUSY", "primary rename failure");
      },
      async unlink(filePath, current) {
        assert.equal(filePath, current.stagedPath);
        if (current.unlinkCount <= 2) {
          throw errnoError("EACCES", `cleanup locked ${current.unlinkCount}`);
        }
        await unlink(filePath);
      },
    });

    await assert.rejects(
      () =>
        writeBeltList(indexPath, updatedText, fs, {
          platform: "win32",
          maxTransientAttempts: 2,
          delayMs: 3,
          async delay(ms) {
            delays.push(ms);
          },
        }),
      (err) =>
        err.code === "EBUSY" && /primary rename failure/.test(err.message),
    );

    assert.equal(state.renameCount, 3);
    assert.equal(state.unlinkCount, 3);
    assert.deepEqual(delays, [3, 3, 3, 3]);
    assert.deepEqual(
      await readFile(indexPath),
      Buffer.from(initialText, "utf8"),
    );
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
  });
});

test("primary failure is preserved when cleanup unlink also exhausts retries", async () => {
  await withTempDir(async (dir) => {
    const { indexPath, initialText, updatedText } = await buildTwoVersions(dir);
    const events = [];
    const delays = [];

    const { fs, state } = makeTrackingFs(events, {
      async writeFile(handle, data, encoding) {
        await handle.writeFile(data.slice(0, 10), encoding);
        throw new Error("primary write failure");
      },
      async unlink() {
        throw errnoError("EPERM", "cleanup failure");
      },
    });

    await assert.rejects(
      () =>
        writeBeltList(indexPath, updatedText, fs, {
          platform: "win32",
          maxTransientAttempts: 2,
          delayMs: 4,
          async delay(ms) {
            delays.push(ms);
          },
        }),
      /primary write failure/,
    );

    assert.equal(state.renameCount, 0);
    assert.equal(state.unlinkCount, 3);
    assert.deepEqual(delays, [4, 4]);
    assert.deepEqual(
      await readFile(indexPath),
      Buffer.from(initialText, "utf8"),
    );
  });
});

test("failed open never retries or removes a temporary file it did not create", async () => {
  await withTempDir(async (dir) => {
    const indexPath = path.join(dir, "index.json");
    const foreignTemp = path.join(dir, ".index.json.foreign.tmp");
    await writeFile(foreignTemp, "do not remove", "utf8");

    const events = [];
    const delays = [];

    const { fs, state } = makeTrackingFs(events, {
      async open() {
        throw errnoError("EEXIST", "staging collision");
      },
      async unlink() {
        throw new Error("unlink must not be called");
      },
    });

    await assert.rejects(
      () =>
        writeBeltList(indexPath, "{}\n", fs, {
          platform: "win32",
          maxTransientAttempts: 3,
          delayMs: 5,
          async delay(ms) {
            delays.push(ms);
          },
        }),
      (err) => err.code === "EEXIST",
    );

    assert.equal(state.openCount, 1);
    assert.equal(state.renameCount, 0);
    assert.equal(state.unlinkCount, 0);
    assert.deepEqual(delays, []);
    assert.equal(await readFile(foreignTemp, "utf8"), "do not remove");
  });
});

for (const platform of ["linux", "darwin"]) {
  test(`transient errors fail immediately without retry on ${platform}`, async () => {
    await withTempDir(async (dir) => {
      const { indexPath, initialText, updatedText } =
        await buildTwoVersions(dir);
      const events = [];
      const delays = [];

      const { fs, state } = makeTrackingFs(events, {
        async rename() {
          throw errnoError("EBUSY", `rename busy on ${platform}`);
        },
        async unlink(filePath) {
          await unlink(filePath);
          throw errnoError("EPERM", `unlink perm on ${platform}`);
        },
      });

      await assert.rejects(
        () =>
          writeBeltList(indexPath, updatedText, fs, {
            platform,
            maxTransientAttempts: 5,
            delayMs: 10,
            async delay(ms) {
              delays.push(ms);
            },
          }),
        (err) => err.code === "EBUSY" && err.message.includes(platform),
      );

      assert.equal(state.openCount, 1);
      assert.equal(state.renameCount, 1);
      assert.equal(state.unlinkCount, 1);
      assert.deepEqual(delays, []);
      assert.deepEqual(
        await readFile(indexPath),
        Buffer.from(initialText, "utf8"),
      );
      assert.deepEqual((await readdir(dir)).sort(), [
        "alpha.yaml",
        "index.json",
      ]);
    });
  });
}

test("non-transient errors fail immediately on win32 without retrying", async () => {
  await withTempDir(async (dir) => {
    const { indexPath, initialText, updatedText } = await buildTwoVersions(dir);
    const events = [];
    const delays = [];

    const { fs, state } = makeTrackingFs(events, {
      async rename() {
        throw errnoError("ENOSPC", "disk full");
      },
    });

    await assert.rejects(
      () =>
        writeBeltList(indexPath, updatedText, fs, {
          platform: "win32",
          maxTransientAttempts: 5,
          delayMs: 10,
          async delay(ms) {
            delays.push(ms);
          },
        }),
      (err) => err.code === "ENOSPC" && /disk full/.test(err.message),
    );

    assert.equal(state.renameCount, 1);
    assert.equal(state.unlinkCount, 1);
    assert.deepEqual(delays, []);
    assert.deepEqual(
      await readFile(indexPath),
      Buffer.from(initialText, "utf8"),
    );
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
  });
});

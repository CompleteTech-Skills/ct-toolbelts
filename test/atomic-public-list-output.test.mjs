import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { writeBeltList } from "../packages/core/src/write-belt-list.ts";

const SAMPLE_BELT = [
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

const UPDATED_BELT = SAMPLE_BELT.replace("1.0.0", "1.1.0");

async function withTempDir(fn) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "atomic-belt-list-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("first write stages in the same directory, closes before rename, and leaves a valid belt folder", async () => {
  await withTempDir(async (dir) => {
    const beltPath = path.join(dir, "alpha.yaml");
    const indexPath = path.join(dir, "index.json");
    await writeFile(beltPath, SAMPLE_BELT, "utf8");

    const built = buildBeltList(await readBeltFolder(dir));
    assert.equal(built.ok, true);

    const events = [];
    const { open, rename, unlink } = await import("node:fs/promises");

    await writeBeltList(indexPath, built.text, {
      async open(filePath, flags, mode) {
        assert.equal(path.dirname(filePath), dir);
        assert.notEqual(filePath, indexPath);
        assert.equal(flags, "wx");
        events.push("open");
        const handle = await open(filePath, flags, mode);
        return {
          async writeFile(data, encoding) {
            events.push("writeFile");
            await handle.writeFile(data, encoding);
          },
          async sync() {
            events.push("sync");
            await handle.sync();
          },
          async close() {
            events.push("close");
            await handle.close();
          },
        };
      },
      async rename(oldPath, newPath) {
        events.push("rename");
        assert.equal(path.dirname(oldPath), dir);
        assert.equal(newPath, indexPath);
        await rename(oldPath, newPath);
      },
      unlink,
    });

    assert.deepEqual(events, ["open", "writeFile", "sync", "close", "rename"]);
    assert.equal(await readFile(indexPath, "utf8"), built.text);
    const entries = (await readdir(dir)).sort();
    assert.deepEqual(entries, ["alpha.yaml", "index.json"]);

    const reread = await readBeltFolder(dir);
    assert.deepEqual(
      reread.map((f) => f.name),
      ["alpha.yaml"],
    );
  });
});

test("write failure leaves existing current list untouched and removes its temp file", async () => {
  await withTempDir(async (dir) => {
    const beltPath = path.join(dir, "alpha.yaml");
    const indexPath = path.join(dir, "index.json");
    await writeFile(beltPath, SAMPLE_BELT, "utf8");

    const current = buildBeltList(await readBeltFolder(dir));
    assert.equal(current.ok, true);
    await writeFile(indexPath, current.text, "utf8");

    const updated = buildBeltList([{ name: "alpha.yaml", text: UPDATED_BELT }]);
    assert.equal(updated.ok, true);

    const { open, rename, unlink } = await import("node:fs/promises");
    let stagedPath;
    const events = [];

    await assert.rejects(
      () =>
        writeBeltList(indexPath, updated.text, {
          async open(filePath, flags, mode) {
            stagedPath = filePath;
            const handle = await open(filePath, flags, mode);
            return {
              async writeFile(data, encoding) {
                events.push("writeFile");
                await handle.writeFile(data.slice(0, 12), encoding);
                throw new Error("simulated write failure");
              },
              async sync() {
                events.push("sync");
                await handle.sync();
              },
              async close() {
                events.push("close");
                await handle.close();
              },
            };
          },
          async rename(oldPath, newPath) {
            events.push("rename");
            await rename(oldPath, newPath);
          },
          async unlink(filePath) {
            events.push("unlink");
            assert.equal(filePath, stagedPath);
            await unlink(filePath);
          },
        }),
      /simulated write failure/,
    );

    assert.deepEqual(events, ["writeFile", "close", "unlink"]);
    assert.equal(await readFile(indexPath, "utf8"), current.text);
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
    assert.deepEqual(
      (await readBeltFolder(dir)).map((f) => f.name),
      ["alpha.yaml"],
    );
  });
});

test("rename failure leaves existing current list untouched and removes its temp file", async () => {
  await withTempDir(async (dir) => {
    const beltPath = path.join(dir, "alpha.yaml");
    const indexPath = path.join(dir, "index.json");
    await writeFile(beltPath, SAMPLE_BELT, "utf8");

    const current = buildBeltList(await readBeltFolder(dir));
    assert.equal(current.ok, true);
    await writeFile(indexPath, current.text, "utf8");

    const updated = buildBeltList([{ name: "alpha.yaml", text: UPDATED_BELT }]);
    assert.equal(updated.ok, true);

    const { open, unlink } = await import("node:fs/promises");
    let stagedPath;
    const events = [];

    await assert.rejects(
      () =>
        writeBeltList(indexPath, updated.text, {
          async open(filePath, flags, mode) {
            stagedPath = filePath;
            const handle = await open(filePath, flags, mode);
            return {
              async writeFile(data, encoding) {
                events.push("writeFile");
                await handle.writeFile(data, encoding);
              },
              async sync() {
                events.push("sync");
                await handle.sync();
              },
              async close() {
                events.push("close");
                await handle.close();
              },
            };
          },
          async rename() {
            events.push("rename");
            throw new Error("simulated rename failure");
          },
          async unlink(filePath) {
            events.push("unlink");
            assert.equal(filePath, stagedPath);
            await unlink(filePath);
          },
        }),
      /simulated rename failure/,
    );

    assert.deepEqual(events, [
      "writeFile",
      "sync",
      "close",
      "rename",
      "unlink",
    ]);
    assert.equal(await readFile(indexPath, "utf8"), current.text);
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
    assert.deepEqual(
      (await readBeltFolder(dir)).map((f) => f.name),
      ["alpha.yaml"],
    );
  });
});

test("open failure does not unlink a file it did not create", async () => {
  await withTempDir(async (dir) => {
    const indexPath = path.join(dir, "index.json");
    let unlinkCalled = false;

    await assert.rejects(
      () =>
        writeBeltList(indexPath, "{}\n", {
          async open() {
            const err = new Error("already exists");
            err.code = "EEXIST";
            throw err;
          },
          async rename() {
            throw new Error("should not rename");
          },
          async unlink() {
            unlinkCalled = true;
          },
        }),
      /already exists/,
    );

    assert.equal(unlinkCalled, false);
  });
});

test("close failure skips rename and cleans up its temp file", async () => {
  await withTempDir(async (dir) => {
    const indexPath = path.join(dir, "index.json");
    const { open, unlink } = await import("node:fs/promises");
    let renameCalled = false;
    let closeCalls = 0;

    await assert.rejects(
      () =>
        writeBeltList(indexPath, "{}\n", {
          async open(filePath, flags, mode) {
            const handle = await open(filePath, flags, mode);
            return {
              async writeFile(data, encoding) {
                await handle.writeFile(data, encoding);
              },
              async sync() {
                await handle.sync();
              },
              async close() {
                closeCalls += 1;
                await handle.close();
                throw new Error("simulated close failure");
              },
            };
          },
          async rename() {
            renameCalled = true;
          },
          unlink,
        }),
      /simulated close failure/,
    );

    assert.equal(closeCalls, 1);
    assert.equal(renameCalled, false);
    assert.deepEqual(await readdir(dir), []);
  });
});

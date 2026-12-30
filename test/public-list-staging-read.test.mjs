import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  open,
  readFile,
  realpath,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { writeBeltList } from "../packages/core/src/write-belt-list.ts";

const BELT_V1 = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "items:",
  "  - kind: skill",
  "    name: site-review",
  "    repo: github.com/example-org/skills",
  "    path: skills/site-review",
  '    commit: "0123456789abcdef0123456789abcdef01234567"',
  "",
].join("\n");

const BELT_V2 = BELT_V1.replace("1.0.0", "2.0.0");

async function withTempDir(fn) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-staging-read-"),
  );
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function startPausedWrite(indexPath, text, failRename = false) {
  const atRename = deferred();
  const continueRename = deferred();
  let stagedPath;
  const write = writeBeltList(indexPath, text, {
    async open(filePath, flags, mode) {
      stagedPath = filePath;
      const handle = await open(filePath, flags, mode);
      return {
        writeFile: (data, encoding) => handle.writeFile(data, encoding),
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
    async rename(oldPath, newPath) {
      atRename.resolve();
      await continueRename.promise;
      if (failRename) throw new Error("simulated publication failure");
      await rename(oldPath, newPath);
    },
    unlink,
  });
  await atRename.promise;
  return {
    write,
    stagedPath,
    resume: () => continueRename.resolve(),
  };
}

test("reader rebuilds from YAML while the real index writer is staged", async () => {
  await withTempDir(async (dir) => {
    const beltPath = path.join(dir, "alpha.yaml");
    const indexPath = path.join(dir, "index.json");
    await writeFile(beltPath, BELT_V1, "utf8");
    const initial = buildBeltList(await readBeltFolder(dir));
    assert.equal(initial.ok, true);
    await writeFile(indexPath, initial.text, "utf8");

    const updated = buildBeltList([{ name: "alpha.yaml", text: BELT_V2 }]);
    assert.equal(updated.ok, true);
    const paused = await startPausedWrite(indexPath, updated.text);
    assert.match(
      path.basename(paused.stagedPath),
      /^\.index\.json\.\d+\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/,
    );

    const filesDuringWrite = await readBeltFolder(dir);
    assert.deepEqual(filesDuringWrite, [{ name: "alpha.yaml", text: BELT_V1 }]);
    const rebuiltDuringWrite = buildBeltList(filesDuringWrite);
    assert.equal(rebuiltDuringWrite.ok, true);
    assert.equal(
      isListCurrent(await readFile(indexPath, "utf8"), rebuiltDuringWrite.text),
      true,
    );

    paused.resume();
    await paused.write;
    const filesAfterWrite = await readBeltFolder(dir);
    assert.deepEqual(filesAfterWrite, [{ name: "alpha.yaml", text: BELT_V1 }]);
    assert.equal(
      isListCurrent(await readFile(indexPath, "utf8"), rebuiltDuringWrite.text),
      false,
    );
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
  });
});

test("reader rebuilds during failed publication and the committed list remains current", async () => {
  await withTempDir(async (dir) => {
    const beltPath = path.join(dir, "alpha.yaml");
    const indexPath = path.join(dir, "index.json");
    await writeFile(beltPath, BELT_V1, "utf8");
    const initial = buildBeltList(await readBeltFolder(dir));
    assert.equal(initial.ok, true);
    await writeFile(indexPath, initial.text, "utf8");
    const updated = buildBeltList([{ name: "alpha.yaml", text: BELT_V2 }]);
    assert.equal(updated.ok, true);

    const paused = await startPausedWrite(indexPath, updated.text, true);
    const filesDuringWrite = await readBeltFolder(dir);
    assert.deepEqual(filesDuringWrite, [{ name: "alpha.yaml", text: BELT_V1 }]);
    const rebuiltDuringWrite = buildBeltList(filesDuringWrite);
    assert.equal(rebuiltDuringWrite.ok, true);
    assert.equal(
      isListCurrent(await readFile(indexPath, "utf8"), rebuiltDuringWrite.text),
      true,
    );

    paused.resume();
    await assert.rejects(paused.write, /simulated publication failure/);
    assert.equal(await readFile(indexPath, "utf8"), initial.text);
    const filesAfterFailure = await readBeltFolder(dir);
    assert.deepEqual(filesAfterFailure, [
      { name: "alpha.yaml", text: BELT_V1 },
    ]);
    const rebuiltAfterFailure = buildBeltList(filesAfterFailure);
    assert.equal(rebuiltAfterFailure.ok, true);
    assert.equal(
      isListCurrent(
        await readFile(indexPath, "utf8"),
        rebuiltAfterFailure.text,
      ),
      true,
    );
    assert.deepEqual((await readdir(dir)).sort(), ["alpha.yaml", "index.json"]);
  });
});

test("reader rejects unrelated temp names and ignores disappearance of an exact stage file", async () => {
  await withTempDir(async (dir) => {
    await writeFile(
      path.join(dir, ".index.json.not-a-writer-stage.tmp"),
      "{}\n",
    );
    await assert.rejects(() => readBeltFolder(dir), /Unexpected file/);
    await rm(path.join(dir, ".index.json.not-a-writer-stage.tmp"));

    const stageName = `.index.json.${process.pid}.123e4567-e89b-42d3-a456-426614174000.tmp`;
    assert.deepEqual(
      await readBeltFolder(dir, {
        async readdir() {
          return [stageName];
        },
        async lstat() {
          const error = new Error("stage disappeared");
          error.code = "ENOENT";
          throw error;
        },
        async readFile() {
          throw new Error("stage should not be read");
        },
      }),
      [],
    );
  });
});

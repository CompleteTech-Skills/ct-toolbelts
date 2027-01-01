import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runIndexIncrementalWriteProfile } from "../packages/core/src/index-incremental-write-profile.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

function memoryFile() {
  let stored;
  return {
    writes: [],
    async read() {
      return stored;
    },
    async replace(text) {
      this.writes.push(text);
      stored = text;
    },
  };
}

function smallRun() {
  return {
    pagedFile: memoryFile(),
    batchFile: memoryFile(),
    entryCount: 3,
    pageSize: 2,
    refreshCount: 1,
  };
}

test("counts UTF-8 bytes through a partial last page, one version change and its exact replay", async () => {
  const options = smallRun();
  const { pagedFile, batchFile } = options;
  let locks = 0;
  pagedFile.withLock = async function (operation) {
    assert.equal(this, pagedFile);
    locks++;
    return operation();
  };
  const profile = await runIndexIncrementalWriteProfile(options);
  assert.equal(locks, 4);
  // The first two Café records take 527 UTF-8 bytes (525 UTF-16 units).
  assert.equal(pagedFile.writes[0].length, 525);
  assert.deepEqual(
    pagedFile.writes.map((s) => Buffer.byteLength(s)),
    [527, 778, 783, 783],
  );
  assert.deepEqual(batchFile.writes, [pagedFile.writes[1]]);
  assert.equal(pagedFile.writes[2], pagedFile.writes[3]);
  assert.deepEqual(profile.pages, [
    { entries: 2, replacements: 1, bytesWritten: 527, retainedBytes: 527 },
    { entries: 3, replacements: 2, bytesWritten: 1305, retainedBytes: 778 },
  ]);
  assert.deepEqual(profile.paged, {
    replacements: 2,
    bytesWritten: 1305,
    retainedBytes: 778,
    searchHits: 3,
  });
  assert.deepEqual(profile.batch, {
    replacements: 1,
    bytesWritten: 778,
    retainedBytes: 778,
    searchHits: 3,
  });
  assert.deepEqual(profile.refresh, {
    replacements: 1,
    bytesWritten: 783,
    retainedBytes: 783,
    searchHits: 3,
  });
  assert.deepEqual(profile.repeat, profile.refresh);
  const initial = (await openLocalIndex(batchFile)).all();
  const updated = (await openLocalIndex(pagedFile)).all();
  assert.deepEqual(
    initial.map((entry) => entry.version),
    ["1.0.0", "1.0.0", "1.0.0"],
  );
  assert.deepEqual(updated, [
    { ...initial[0], version: "1.0.1-rc.1" },
    ...initial.slice(1),
  ]);
});

test("rejects invalid sizes or shared or occupied files before writing", async () => {
  const options = smallRun();
  for (const invalid of [
    { entryCount: 0 },
    { entryCount: 10_001 },
    { pageSize: 0 },
    { pageSize: 1.5 },
    { refreshCount: 4 },
    { refreshCount: 0 },
    { batchFile: options.pagedFile },
  ]) {
    await assert.rejects(
      runIndexIncrementalWriteProfile({ ...options, ...invalid }),
    );
  }
  await options.batchFile.replace("occupied");
  await assert.rejects(runIndexIncrementalWriteProfile(options), /empty/);
  assert.deepEqual(options.pagedFile.writes, []);
  assert.deepEqual(options.batchFile.writes, ["occupied"]);
});

test("two handles to the same storage cannot count as independent runs", async () => {
  const options = smallRun();
  options.batchFile = { ...options.pagedFile };
  await assert.rejects(runIndexIncrementalWriteProfile(options), /distinct/);
  assert.equal(options.pagedFile.writes.length, 2);
});

test("a failed page stops the profile and leaves the previous page readable", async () => {
  const options = smallRun();
  const { pagedFile } = options;
  const replace = pagedFile.replace.bind(pagedFile);
  pagedFile.replace = async (text) => {
    if (pagedFile.writes.length) throw new Error("replacement failed");
    await replace(text);
  };
  await assert.rejects(
    runIndexIncrementalWriteProfile(options),
    /replacement failed/,
  );
  assert.equal((await openLocalIndex(pagedFile)).all().length, 2);
  assert.deepEqual(options.batchFile.writes, []);
});

test("refuses a reopened batch with different metadata even when size and hit count match", async () => {
  const options = smallRun();
  const replace = options.batchFile.replace.bind(options.batchFile);
  options.batchFile.replace = (text) => replace(text.replace("1.0.0", "9.0.0"));
  await assert.rejects(runIndexIncrementalWriteProfile(options), /reopen/i);
  assert.equal(options.pagedFile.writes.length, 2);
});

test("offline 10,000-entry search write profile on temporary files", async (t) => {
  const root = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "ct-index-writes-"),
  );
  try {
    const pagedPath = path.join(root, "paged.json");
    const batchPath = path.join(root, "batch.json");
    const entryCount = 10_000;
    const pageSize = 500;
    const refreshCount = 10;
    const { pages, paged, batch, refresh, repeat } =
      await runIndexIncrementalWriteProfile({
        pagedFile: nodeIndexFile(pagedPath),
        batchFile: nodeIndexFile(batchPath),
        entryCount,
        pageSize,
        refreshCount,
      });
    assert.equal(pages.length, 20);
    assert.equal(paged.replacements, pages.length);
    assert.equal(
      paged.bytesWritten,
      pages.reduce((sum, page) => sum + page.retainedBytes, 0),
    );
    assert.equal(batch.replacements, 1);
    assert.equal(batch.bytesWritten, (await stat(batchPath)).size);
    assert.equal(paged.retainedBytes, batch.retainedBytes);
    assert.ok(paged.bytesWritten > batch.bytesWritten);
    for (const phase of [paged, batch, refresh, repeat]) {
      assert.equal(phase.searchHits, entryCount);
    }
    assert.equal(refresh.replacements, 1);
    assert.equal(refresh.bytesWritten, (await stat(pagedPath)).size);
    assert.deepEqual(repeat, refresh);
    t.diagnostic(
      JSON.stringify({
        entryCount,
        pageSize,
        refreshCount,
        paged,
        batch,
        refresh,
        repeat,
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

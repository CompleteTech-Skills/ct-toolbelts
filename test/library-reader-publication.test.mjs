import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string") {
      return { ok: true, belt };
    }
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const belt = (name, version, payload) =>
  JSON.stringify({ name, version, payload });

function deferred() {
  let resolvePromise;
  const promise = new Promise((res) => {
    resolvePromise = res;
  });
  return { promise, resolve: resolvePromise };
}

async function sandbox(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "library-reader-pub-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeClock(timestamps) {
  let index = 0;
  return () => {
    const value = timestamps[Math.min(index, timestamps.length - 1)];
    index += 1;
    return new Date(value);
  };
}

const options = (root, now, extra = {}) => ({
  root,
  read: parse,
  now,
  ...extra,
});

function createRenameBarrier(shouldFail = false) {
  const reached = deferred();
  const release = deferred();
  let paths;
  return {
    reached: reached.promise,
    release: () => release.resolve(),
    getPaths: () => paths,
    fs: {
      async rename(oldPath, newPath) {
        paths = { oldPath, newPath };
        reached.resolve();
        await release.promise;
        if (shouldFail) {
          throw new Error("injected rename failure");
        }
        return rename(oldPath, newPath);
      },
    },
  };
}

async function assertListingMatches(reader, expected, expectedId) {
  const readBack = await reader.get(expectedId);
  assert.deepEqual(readBack, expected);
  assert.equal(readBack?.id, expected.id);
  assert.equal(readBack?.origin, expected.origin);
  assert.equal(readBack?.version, expected.version);
  assert.equal(readBack?.text, expected.text);

  const listed = await reader.list();
  assert.deepEqual(listed, {
    entries: [expected],
    unreadable: [],
  });
}

test("second handle sees complete old entry and no staging record before rename, then new entry after release", async (t) => {
  for (const origin of ["saved", "imported"]) {
    await t.test(`origin: ${origin}`, async (t) => {
      const root = await sandbox(t);
      const t1 = "2026-01-02T03:04:05.000Z";
      const t2 = "2026-01-02T03:05:06.000Z";
      const v1 = belt("sample", "1.0.0", "first complete payload");
      const v2 = belt("sample", "2.0.0", "second complete payload");

      const reader = openBeltLibrary(options(root, makeClock([t1])));
      const initial = await reader.put(v1, origin);
      assert.equal(initial.status, "stored");
      assert.equal(initial.entry.origin, origin);
      assert.equal(initial.entry.version, "1.0.0");
      assert.equal(initial.entry.text, v1);

      const barrier = createRenameBarrier(false);
      const writer = openBeltLibrary(
        options(root, makeClock([t2]), { fs: barrier.fs }),
      );

      const writePromise = writer.put(v2, origin, { replace: true });
      await barrier.reached;

      const targetPath = resolve(root, `${initial.entry.id}.json`);
      const paused = barrier.getPaths();
      assert.equal(resolve(paused.newPath), targetPath);

      const stagedName = basename(paused.oldPath);
      const filesWhilePaused = await readdir(root);
      assert.ok(
        filesWhilePaused.includes(stagedName),
        "staging file should exist immediately before rename",
      );
      assert.ok(filesWhilePaused.includes(`${initial.entry.id}.json`));

      await assertListingMatches(reader, initial.entry, initial.entry.id);

      barrier.release();
      const stored = await writePromise;
      assert.equal(stored.status, "stored");
      assert.equal(stored.entry.id, initial.entry.id);
      assert.equal(stored.entry.origin, origin);
      assert.equal(stored.entry.name, initial.entry.name);
      assert.equal(stored.entry.version, "2.0.0");
      assert.equal(stored.entry.text, v2);
      assert.equal(stored.entry.storedAt, t2);

      await assertListingMatches(reader, stored.entry, initial.entry.id);
      assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
    });
  }
});

test("second handle keeps seeing complete old entry across a failed publication and sees new entry after retry", async (t) => {
  const root = await sandbox(t);
  const t1 = "2026-01-02T03:04:05.000Z";
  const t2 = "2026-01-02T03:05:06.000Z";
  const t3 = "2026-01-02T03:06:07.000Z";
  const v1 = belt("sample", "1.0.0", "original complete belt");
  const v2 = belt("sample", "2.0.0", "replacement complete belt");

  const reader = openBeltLibrary(options(root, makeClock([t1])));
  const initial = await reader.put(v1, "saved");
  assert.equal(initial.status, "stored");

  const failBarrier = createRenameBarrier(true);
  const failingWriter = openBeltLibrary(
    options(root, makeClock([t2]), { fs: failBarrier.fs }),
  );

  const failedWrite = failingWriter.put(v2, "saved", { replace: true });
  await failBarrier.reached;

  const stagedFailName = basename(failBarrier.getPaths().oldPath);
  assert.ok((await readdir(root)).includes(stagedFailName));
  await assertListingMatches(reader, initial.entry, initial.entry.id);

  failBarrier.release();
  await assert.rejects(failedWrite, /injected rename failure/);

  assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
  await assertListingMatches(reader, initial.entry, initial.entry.id);

  const retryBarrier = createRenameBarrier(false);
  const retryWriter = openBeltLibrary(
    options(root, makeClock([t3]), { fs: retryBarrier.fs }),
  );

  const retryWrite = retryWriter.put(v2, "saved", { replace: true });
  await retryBarrier.reached;

  const stagedRetryName = basename(retryBarrier.getPaths().oldPath);
  assert.ok((await readdir(root)).includes(stagedRetryName));
  await assertListingMatches(reader, initial.entry, initial.entry.id);

  retryBarrier.release();
  const stored = await retryWrite;
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.id, initial.entry.id);
  assert.equal(stored.entry.origin, "saved");
  assert.equal(stored.entry.version, "2.0.0");
  assert.equal(stored.entry.text, v2);
  assert.equal(stored.entry.storedAt, t3);

  await assertListingMatches(reader, stored.entry, initial.entry.id);
  assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
});

test("second handle sees complete old entry then new entry during replaceIfUnchanged", async (t) => {
  const root = await sandbox(t);
  const t1 = "2026-01-02T03:04:05.000Z";
  const t2 = "2026-01-02T03:05:06.000Z";
  const v1 = belt("sample", "1.0.0", "imported v1");
  const v2 = belt("sample", "2.0.0", "imported v2");

  const reader = openBeltLibrary(options(root, makeClock([t1])));
  const initial = await reader.put(v1, "imported");
  assert.equal(initial.status, "stored");

  const barrier = createRenameBarrier(false);
  const writer = openBeltLibrary(
    options(root, makeClock([t2]), { fs: barrier.fs }),
  );

  const replacePromise = writer.replaceIfUnchanged(
    initial.entry.id,
    v1,
    v2,
    "imported",
  );
  await barrier.reached;

  const stagedName = basename(barrier.getPaths().oldPath);
  assert.ok((await readdir(root)).includes(stagedName));
  await assertListingMatches(reader, initial.entry, initial.entry.id);

  barrier.release();
  const stored = await replacePromise;
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.id, initial.entry.id);
  assert.equal(stored.entry.origin, "imported");
  assert.equal(stored.entry.version, "2.0.0");
  assert.equal(stored.entry.text, v2);
  assert.equal(stored.entry.storedAt, t2);

  await assertListingMatches(reader, stored.entry, initial.entry.id);
  assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
});

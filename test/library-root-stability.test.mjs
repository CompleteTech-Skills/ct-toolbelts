import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const text = (version, detail) =>
  JSON.stringify({ name: "same-name", version, detail });
const read = (source) => {
  try {
    const belt = JSON.parse(source);
    return { ok: true, belt };
  } catch {
    return { ok: false, problems: ["invalid"] };
  }
};
function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-root-stability-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("open libraries keep a resolved root when shared options change during a write", async (t) => {
  const base = await sandbox(t);
  const rootA = join(base, "library-a");
  const rootB = join(base, "library-b");
  const rootC = join(base, "library-c");
  const enteredMkdir = deferred();
  const releaseMkdir = deferred();
  let pauseNextMkdir = true;
  const fs = {
    mkdir: async (path, options) => {
      if (pauseNextMkdir) {
        pauseNextMkdir = false;
        enteredMkdir.resolve(path);
        await releaseMkdir.promise;
      }
      return mkdir(path, options);
    },
  };
  const options = {
    root: relative(process.cwd(), rootA),
    read,
    now: () => NOW,
    fs,
  };
  const libraryA = openBeltLibrary(options);
  options.root = rootB;
  const libraryB = openBeltLibrary(options);

  const aV1 = text("1.0.0", "A original");
  const aV2 = text("2.0.0", "A replacement");
  const bV1 = text("1.0.0", "B original");
  const pendingPut = libraryA.put(aV1, "saved");
  assert.equal(await enteredMkdir.promise, rootA);
  options.root = rootC;
  releaseMkdir.resolve();
  const storedA = await pendingPut;
  const storedB = await libraryB.put(bV1, "saved");
  assert.equal(storedA.status, "stored");
  assert.equal(storedB.status, "stored");
  assert.equal(storedA.entry.id, storedB.entry.id);

  assert.equal((await libraryA.get(storedA.entry.id))?.text, aV1);
  assert.equal((await libraryB.get(storedB.entry.id))?.text, bV1);
  assert.deepEqual(
    (await libraryA.list()).entries.map((entry) => entry.text),
    [aV1],
  );
  assert.deepEqual(
    (await libraryB.list()).entries.map((entry) => entry.text),
    [bV1],
  );
  assert.deepEqual(
    (await libraryA.listDetailed()).entries.map((entry) => entry.name),
    ["same-name"],
  );
  assert.deepEqual(
    (await libraryB.listDetailed()).entries.map((entry) => entry.name),
    ["same-name"],
  );

  const replaced = await libraryA.replaceIfUnchanged(
    storedA.entry.id,
    aV1,
    aV2,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal((await libraryA.get(storedA.entry.id))?.text, aV2);
  assert.equal((await libraryB.get(storedB.entry.id))?.text, bV1);

  const reopenedA = openBeltLibrary({
    ...options,
    root: relative(process.cwd(), rootA),
  });
  const reopenedB = openBeltLibrary({ ...options, root: rootB });
  assert.equal((await reopenedA.get(storedA.entry.id))?.text, aV2);
  assert.equal((await reopenedB.get(storedB.entry.id))?.text, bV1);
  assert.deepEqual(
    (await reopenedA.list()).entries.map((entry) => entry.text),
    [aV2],
  );
  assert.deepEqual(
    (await reopenedB.list()).entries.map((entry) => entry.text),
    [bV1],
  );
});

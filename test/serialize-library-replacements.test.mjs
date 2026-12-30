import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const belt = (name, version) => JSON.stringify({ name, version });

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function sandbox(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "belt-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: parse,
  now: () => new Date("2026-01-02T03:04:05.000Z"),
  ...extra,
});

test("put with replace waits for an in-flight replaceIfUnchanged", async (t) => {
  const root = await sandbox(t);
  const setup = openBeltLibrary(options(root));
  const v1 = belt("sample", "1.0.0");
  const v2 = belt("sample", "2.0.0");
  const v3 = belt("sample", "3.0.0");
  const initial = await setup.put(v1, "saved");
  assert.equal(initial.status, "stored");

  const paused = deferred();
  const release = deferred();
  let v2RenameStarted = false;
  let v3RenameStarted = false;

  const first = openBeltLibrary(
    options(root, {
      fs: {
        async rename(oldPath, newPath) {
          v2RenameStarted = true;
          paused.resolve();
          await release.promise;
          const { rename } = await import("node:fs/promises");
          return rename(oldPath, newPath);
        },
      },
    }),
  );

  const second = openBeltLibrary(
    options(root, {
      fs: {
        async rename(oldPath, newPath) {
          v3RenameStarted = true;
          const { rename } = await import("node:fs/promises");
          return rename(oldPath, newPath);
        },
      },
    }),
  );

  const replacePromise = first.replaceIfUnchanged(
    initial.entry.id,
    v1,
    v2,
    "saved",
  );
  await paused.promise;
  assert.equal(v2RenameStarted, true);

  const putPromise = second.put(v3, "saved", { replace: true });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(
    v3RenameStarted,
    false,
    "direct put with replace must wait for the entry lock",
  );

  release.resolve();
  const [replaceResult, putResult] = await Promise.all([
    replacePromise,
    putPromise,
  ]);
  assert.equal(replaceResult.status, "stored");
  assert.equal(putResult.status, "stored");
  assert.equal(v3RenameStarted, true);
  assert.equal((await setup.get(initial.entry.id))?.version, "3.0.0");
  assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
});

test("replaceIfUnchanged waits for an in-flight put with replace and returns changed on stale text", async (t) => {
  const root = await sandbox(t);
  const setup = openBeltLibrary(options(root));
  const v1 = belt("sample", "1.0.0");
  const v2 = belt("sample", "2.0.0");
  const v3 = belt("sample", "3.0.0");
  const initial = await setup.put(v1, "saved");
  assert.equal(initial.status, "stored");

  const paused = deferred();
  const release = deferred();

  const writer = openBeltLibrary(
    options(root, {
      fs: {
        async rename(oldPath, newPath) {
          paused.resolve();
          await release.promise;
          const { rename } = await import("node:fs/promises");
          return rename(oldPath, newPath);
        },
      },
    }),
  );

  const putPromise = writer.put(v2, "saved", { replace: true });
  await paused.promise;

  let replaceSettled = false;
  const replacePromise = setup
    .replaceIfUnchanged(initial.entry.id, v1, v3, "saved")
    .then((result) => {
      replaceSettled = true;
      return result;
    });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(
    replaceSettled,
    false,
    "replaceIfUnchanged must wait for direct put with replace",
  );

  release.resolve();
  const [putResult, replaceResult] = await Promise.all([
    putPromise,
    replacePromise,
  ]);
  assert.equal(putResult.status, "stored");
  assert.deepEqual(replaceResult, { status: "changed" });
  assert.equal((await setup.get(initial.entry.id))?.text, v2);
  assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
});

test("failed replacement releases the lock and leaves the previous entry intact", async (t) => {
  const root = await sandbox(t);
  const setup = openBeltLibrary(options(root));
  const v1 = belt("sample", "1.0.0");
  const v2 = belt("sample", "2.0.0");
  const v3 = belt("sample", "3.0.0");
  const initial = await setup.put(v1, "saved");
  assert.equal(initial.status, "stored");

  const failing = openBeltLibrary(
    options(root, {
      fs: {
        async rename() {
          throw new Error("boom");
        },
      },
    }),
  );

  await assert.rejects(failing.put(v2, "saved", { replace: true }), /boom/);
  assert.equal((await setup.get(initial.entry.id))?.text, v1);

  await assert.rejects(
    failing.replaceIfUnchanged(initial.entry.id, v1, v2, "saved"),
    /boom/,
  );
  assert.equal((await setup.get(initial.entry.id))?.text, v1);

  const recovered = await setup.replaceIfUnchanged(
    initial.entry.id,
    v1,
    v3,
    "saved",
  );
  assert.equal(recovered.status, "stored");
  assert.equal((await setup.get(initial.entry.id))?.text, v3);
  assert.deepEqual(await readdir(root), [`${initial.entry.id}.json`]);
});

test("unrelated belts and separate origins remain writable while one entry lock is held", async (t) => {
  const root = await sandbox(t);
  const setup = openBeltLibrary(options(root));
  const alphaV1 = belt("alpha", "1.0.0");
  const alphaV2 = belt("alpha", "2.0.0");
  const betaV1 = belt("beta", "1.0.0");
  const betaV2 = belt("beta", "2.0.0");
  const alphaSaved = await setup.put(alphaV1, "saved");
  const alphaImported = await setup.put(alphaV1, "imported");
  const betaSaved = await setup.put(betaV1, "saved");
  assert.equal(alphaSaved.status, "stored");
  assert.equal(alphaImported.status, "stored");
  assert.equal(betaSaved.status, "stored");
  assert.notEqual(alphaSaved.entry.id, alphaImported.entry.id);

  const paused = deferred();
  const release = deferred();
  const holder = openBeltLibrary(
    options(root, {
      fs: {
        async rename(oldPath, newPath) {
          paused.resolve();
          await release.promise;
          const { rename } = await import("node:fs/promises");
          return rename(oldPath, newPath);
        },
      },
    }),
  );

  const locked = holder.put(alphaV2, "saved", { replace: true });
  await paused.promise;

  // Unrelated belt and same-name imported belt remain writable immediately.
  const betaUpdated = await setup.put(betaV2, "saved", { replace: true });
  assert.equal(betaUpdated.status, "stored");
  const importedUpdated = await setup.replaceIfUnchanged(
    alphaImported.entry.id,
    alphaV1,
    alphaV2,
    "imported",
  );
  assert.equal(importedUpdated.status, "stored");

  // Create-only collision preserves existing entry.
  const collision = await setup.put(betaV1, "saved");
  assert.equal(collision.status, "exists");
  assert.equal(collision.entry.text, betaV2);

  release.resolve();
  assert.equal((await locked).status, "stored");
  assert.equal((await setup.get(alphaSaved.entry.id))?.text, alphaV2);
  assert.equal((await setup.get(alphaImported.entry.id))?.text, alphaV2);
  assert.equal((await setup.get(betaSaved.entry.id))?.text, betaV2);
  assert.deepEqual(
    (await readdir(root)).sort(),
    [
      `${alphaSaved.entry.id}.json`,
      `${alphaImported.entry.id}.json`,
      `${betaSaved.entry.id}.json`,
    ].sort(),
  );
});

test("put with replace creates a missing library root while invalid text does not", async (t) => {
  const base = await sandbox(t);
  const invalidRoot = join(base, "invalid-root");
  const invalidResult = await openBeltLibrary(options(invalidRoot)).put(
    "not-json",
    "saved",
    { replace: true },
  );
  assert.equal(invalidResult.status, "invalid");
  await assert.rejects(readdir(invalidRoot), { code: "ENOENT" });

  const validRoot = join(base, "valid-root");
  const stored = await openBeltLibrary(options(validRoot)).put(
    belt("fresh", "1.0.0"),
    "saved",
    { replace: true },
  );
  assert.equal(stored.status, "stored");
  assert.deepEqual(await readdir(validRoot), [`${stored.entry.id}.json`]);
});

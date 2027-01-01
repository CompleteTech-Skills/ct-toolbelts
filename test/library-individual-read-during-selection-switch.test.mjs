import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";

function beltText(name, version, commit = COMMIT_A, description = "Belt") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function withLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-read-switch-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const clock = { now: new Date("2026-06-01T12:00:00.000Z") };
  const handle = openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => clock.now,
  });

  return { root, handle, clock };
}

test("reconciles against original saved copy when selection is reused for imported twin", async (t) => {
  const { root, handle, clock } = await withLibrary(t);

  const savedPut = await handle.put(beltText("shared", "1.0.0"), "saved");
  const importedPut = await handle.put(beltText("shared", "1.0.0"), "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const saved = savedPut.entry;
  const imported = importedPut.entry;
  assert.notEqual(saved.id, imported.id);
  assert.equal(saved.name, imported.name);
  assert.equal(saved.version, imported.version);

  const selected = { ...saved };

  await t.test("equal names and versions stay unchanged", async () => {
    const started = deferred();
    const release = deferred();
    let requestedId;
    let readerEntry;
    const reader = {
      async readOrThrow(id) {
        requestedId = id;
        started.resolve();
        await release.promise;
        readerEntry = await handle.readOrThrow(id);
        return readerEntry;
      },
    };

    const pending = reconcileLibraryIndividualRead(selected, reader);
    await started.promise;
    Object.assign(selected, imported);
    release.resolve();

    const result = await pending;
    assert.equal(requestedId, saved.id);
    assert.deepEqual(result, { status: "unchanged", entry: saved });
    assert.notEqual(result.entry, selected);
    assert.notEqual(result.entry, readerEntry);

    readerEntry.version = "9.9.9";
    assert.equal(result.entry.version, "1.0.0");
  });

  await t.test(
    "changed exact pin at the same version is detected",
    async () => {
      Object.assign(selected, saved);
      clock.now = new Date("2026-06-01T12:10:00.000Z");
      const correctedSaved = await handle.put(
        beltText("shared", "1.0.0", COMMIT_B),
        "saved",
        { replace: true },
      );
      const updatedImported = await handle.put(
        beltText("shared", "1.0.0", COMMIT_B),
        "imported",
        { replace: true },
      );
      assert.equal(correctedSaved.status, "stored");
      assert.equal(updatedImported.status, "stored");

      const started = deferred();
      const release = deferred();
      const reader = {
        async readOrThrow(id) {
          started.resolve();
          await release.promise;
          return handle.readOrThrow(id);
        },
      };

      const pending = reconcileLibraryIndividualRead(selected, reader);
      await started.promise;
      Object.assign(selected, updatedImported.entry);
      release.resolve();

      assert.deepEqual(await pending, {
        status: "different-text",
        entry: correctedSaved.entry,
      });
    },
  );

  await t.test(
    "later version is detected despite selection switch",
    async () => {
      Object.assign(selected, saved);
      clock.now = new Date("2026-06-01T12:20:00.000Z");
      const nextSaved = await handle.put(
        beltText("shared", "1.1.0", COMMIT_B),
        "saved",
        { replace: true },
      );
      const nextImported = await handle.put(
        beltText("shared", "1.1.0", COMMIT_B),
        "imported",
        { replace: true },
      );
      assert.equal(nextSaved.status, "stored");
      assert.equal(nextImported.status, "stored");

      const started = deferred();
      const release = deferred();
      const reader = {
        async readOrThrow(id) {
          started.resolve();
          await release.promise;
          return handle.readOrThrow(id);
        },
      };

      const pending = reconcileLibraryIndividualRead(selected, reader);
      await started.promise;
      Object.assign(selected, nextImported.entry);
      release.resolve();

      assert.deepEqual(await pending, {
        status: "new-version",
        entry: nextSaved.entry,
      });
    },
  );

  await t.test("missing file stays distinct from read failure", async () => {
    Object.assign(selected, saved);
    await rm(join(root, `${saved.id}.json`));

    const started = deferred();
    const release = deferred();
    const reader = {
      async readOrThrow(id) {
        started.resolve();
        await release.promise;
        return handle.readOrThrow(id);
      },
    };

    const pending = reconcileLibraryIndividualRead(selected, reader);
    await started.promise;
    Object.assign(selected, imported);
    release.resolve();

    assert.deepEqual(await pending, { status: "missing" });
  });

  await t.test("interrupted read returns read-failed", async () => {
    Object.assign(selected, saved);

    const started = deferred();
    const release = deferred();
    const reader = {
      async readOrThrow() {
        started.resolve();
        await release.promise;
        throw new Error("interrupted read");
      },
    };

    const pending = reconcileLibraryIndividualRead(selected, reader);
    await started.promise;
    Object.assign(selected, imported);
    release.resolve();

    assert.deepEqual(await pending, { status: "read-failed" });
  });
});

test("rejects inconsistent reader identity instead of returning unchanged", async (t) => {
  const { handle } = await withLibrary(t);

  const savedPut = await handle.put(beltText("shared", "1.0.0"), "saved");
  const importedPut = await handle.put(beltText("shared", "1.0.0"), "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const saved = savedPut.entry;
  const imported = importedPut.entry;

  await t.test(
    "different copy with equal name, version, and text",
    async () => {
      const reader = {
        async readOrThrow() {
          return { ...imported };
        },
      };
      assert.deepEqual(await reconcileLibraryIndividualRead(saved, reader), {
        status: "read-failed",
      });
    },
  );

  await t.test("mismatched origin with matching id", async () => {
    const reader = {
      async readOrThrow() {
        return { ...saved, origin: "imported" };
      },
    };
    assert.deepEqual(await reconcileLibraryIndividualRead(saved, reader), {
      status: "read-failed",
    });
  });

  await t.test("mismatched id with matching origin", async () => {
    const reader = {
      async readOrThrow() {
        return { ...saved, id: imported.id };
      },
    };
    assert.deepEqual(await reconcileLibraryIndividualRead(saved, reader), {
      status: "read-failed",
    });
  });
});

test("reusing a returned record keeps earlier outcome stable", async (t) => {
  const { handle, clock } = await withLibrary(t);

  const savedPut = await handle.put(beltText("shared", "1.0.0"), "saved");
  assert.equal(savedPut.status, "stored");
  const saved = savedPut.entry;

  const first = await reconcileLibraryIndividualRead(saved, handle);
  assert.deepEqual(first, { status: "unchanged", entry: saved });
  const firstSnapshot = structuredClone(first);

  clock.now = new Date("2026-06-01T13:00:00.000Z");
  const updated = await handle.put(
    beltText("shared", "1.0.0", COMMIT_B),
    "saved",
    { replace: true },
  );
  assert.equal(updated.status, "stored");

  const second = await reconcileLibraryIndividualRead(first.entry, handle);
  assert.deepEqual(second, { status: "different-text", entry: updated.entry });
  assert.notEqual(second.entry, first.entry);

  second.entry.text = beltText("shared", "9.9.9", COMMIT_B, "Mutated");
  second.entry.version = "9.9.9";
  assert.deepEqual(first, firstSnapshot);
});

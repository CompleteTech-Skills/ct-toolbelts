import test from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parseBelt = (text) => {
  try {
    const belt = JSON.parse(text);
    if (
      belt &&
      typeof belt === "object" &&
      !Array.isArray(belt) &&
      typeof belt.name === "string" &&
      typeof belt.version === "string"
    ) {
      return { ok: true, belt };
    }
  } catch {}
  return { ok: false, problems: [{ message: "invalid belt document" }] };
};

const beltDoc = (name, version, note) =>
  JSON.stringify({ name, version, note }, null, 2) + "\r\n";

function fixedClock(timestamps) {
  let index = 0;
  return () => {
    const value = timestamps[Math.min(index, timestamps.length - 1)];
    index += 1;
    return new Date(value);
  };
}

async function createTempBase(t) {
  const raw = await mkdtemp(join(tmpdir(), "belt-library-move-"));
  const base = await realpath(raw);
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

async function assertAbsent(path) {
  await assert.rejects(
    () => lstat(path),
    (error) => error && error.code === "ENOENT",
  );
}

function selectVersionsByOrigin(entries) {
  return Object.fromEntries(
    entries
      .map((entry) => [`${entry.origin}:${entry.name}`, entry.version])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

async function snapshotLibrary(library, ids) {
  const detailed = await library.listDetailed();
  const basic = await library.list();
  const entries = [];
  for (const id of ids) {
    const entry = await library.get(id);
    assert.ok(entry, `expected entry ${id} to be readable`);
    entries.push(entry);
  }
  return {
    detailed,
    basic,
    entries,
    versions: selectVersionsByOrigin(detailed.entries),
  };
}

async function readDiskEnvelope(root, id) {
  const raw = await readFile(join(root, `${id}.json`), "utf8");
  return JSON.parse(raw);
}

test("reopening after moving the fixture root preserves listings, documents, origins, and version selection", async (t) => {
  const base = await createTempBase(t);
  const originalRoot = join(base, "original-library");
  const movedRoot = join(base, "moved-library");
  assert.notEqual(relative(originalRoot, movedRoot), "");

  const alphaText = beltDoc("alpha", "1.0.0", "saved only copy");
  const betaText = beltDoc("beta", "1.2.0", "imported only copy");
  const sharedSavedText = beltDoc("shared", "1.0.0", "saved shared copy");
  const sharedImportedText = beltDoc("shared", "2.0.0", "imported shared copy");
  const sharedImportedNextText = beltDoc(
    "shared",
    "2.1.0",
    "imported shared copy replaced after move",
  );

  const initialClock = fixedClock([
    "2026-03-01T10:00:00.000Z",
    "2026-03-01T10:01:00.000Z",
    "2026-03-01T10:02:00.000Z",
    "2026-03-01T10:03:00.000Z",
  ]);
  const firstSession = openBeltLibrary({
    root: originalRoot,
    read: parseBelt,
    now: initialClock,
  });

  const storedAlpha = await firstSession.put(alphaText, "saved");
  const storedBeta = await firstSession.put(betaText, "imported");
  const storedSharedSaved = await firstSession.put(sharedSavedText, "saved");
  const storedSharedImported = await firstSession.put(
    sharedImportedText,
    "imported",
  );

  assert.equal(storedAlpha.status, "stored");
  assert.equal(storedBeta.status, "stored");
  assert.equal(storedSharedSaved.status, "stored");
  assert.equal(storedSharedImported.status, "stored");
  assert.notEqual(storedSharedSaved.entry.id, storedSharedImported.entry.id);

  const ids = [
    storedAlpha.entry.id,
    storedBeta.entry.id,
    storedSharedSaved.entry.id,
    storedSharedImported.entry.id,
  ];
  const beforeMove = await snapshotLibrary(firstSession, ids);

  assert.equal(beforeMove.detailed.entries.length, 4);
  assert.deepEqual(beforeMove.detailed.unreadable, []);
  assert.deepEqual(beforeMove.detailed.rejected, []);
  assert.deepEqual(beforeMove.basic.unreadable, []);
  assert.deepEqual(beforeMove.versions, {
    "imported:beta": "1.2.0",
    "imported:shared": "2.0.0",
    "saved:alpha": "1.0.0",
    "saved:shared": "1.0.0",
  });

  // Confirm stored envelopes keep origin metadata outside the belt text and omit the fixture path.
  for (const entry of beforeMove.entries) {
    const raw = await readFile(join(originalRoot, `${entry.id}.json`), "utf8");
    assert.equal(raw.includes(originalRoot), false);
    const envelope = JSON.parse(raw);
    assert.deepEqual(envelope, {
      format: 1,
      origin: entry.origin,
      storedAt: entry.storedAt,
      text: entry.text,
    });
  }

  // Move the fixture root between sessions and verify the original path is absent.
  await rename(originalRoot, movedRoot);
  await assertAbsent(originalRoot);

  const movedSession = openBeltLibrary({
    root: movedRoot,
    read: parseBelt,
    now: fixedClock(["2026-03-02T12:00:00.000Z"]),
  });
  const afterMove = await snapshotLibrary(movedSession, ids);

  assert.deepEqual(afterMove.detailed, beforeMove.detailed);
  assert.deepEqual(afterMove.basic, beforeMove.basic);
  assert.deepEqual(afterMove.entries, beforeMove.entries);
  assert.deepEqual(afterMove.versions, beforeMove.versions);
  assert.deepEqual(
    await movedSession.readOrThrow(storedSharedSaved.entry.id),
    storedSharedSaved.entry,
  );
  assert.deepEqual(
    await movedSession.readOrThrow(storedSharedImported.entry.id),
    storedSharedImported.entry,
  );
  await assertAbsent(originalRoot);

  // Replace only the imported copy of the shared belt through the moved handle.
  const replaced = await movedSession.put(sharedImportedNextText, "imported", {
    replace: true,
  });
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.id, storedSharedImported.entry.id);
  assert.equal(replaced.entry.origin, "imported");
  assert.equal(replaced.entry.version, "2.1.0");
  assert.equal(replaced.entry.storedAt, "2026-03-02T12:00:00.000Z");
  assert.equal(replaced.entry.text, sharedImportedNextText);

  // Reopen again from the moved path and verify the saved copy is untouched.
  const reopenedSession = openBeltLibrary({
    root: movedRoot,
    read: parseBelt,
    now: fixedClock(["2026-03-03T12:00:00.000Z"]),
  });
  const afterReplace = await snapshotLibrary(reopenedSession, ids);

  assert.deepEqual(afterReplace.detailed.unreadable, []);
  assert.deepEqual(afterReplace.detailed.rejected, []);
  assert.deepEqual(afterReplace.basic.unreadable, []);
  assert.deepEqual(afterReplace.versions, {
    "imported:beta": "1.2.0",
    "imported:shared": "2.1.0",
    "saved:alpha": "1.0.0",
    "saved:shared": "1.0.0",
  });

  assert.deepEqual(
    await reopenedSession.get(storedAlpha.entry.id),
    storedAlpha.entry,
  );
  assert.deepEqual(
    await reopenedSession.get(storedBeta.entry.id),
    storedBeta.entry,
  );
  assert.deepEqual(
    await reopenedSession.get(storedSharedSaved.entry.id),
    storedSharedSaved.entry,
  );
  assert.deepEqual(
    await reopenedSession.get(storedSharedImported.entry.id),
    replaced.entry,
  );

  const savedEnvelope = await readDiskEnvelope(
    movedRoot,
    storedSharedSaved.entry.id,
  );
  assert.equal(savedEnvelope.origin, "saved");
  assert.equal(savedEnvelope.storedAt, storedSharedSaved.entry.storedAt);
  assert.equal(savedEnvelope.text, sharedSavedText);

  const importedEnvelope = await readDiskEnvelope(
    movedRoot,
    storedSharedImported.entry.id,
  );
  assert.equal(importedEnvelope.origin, "imported");
  assert.equal(importedEnvelope.storedAt, "2026-03-02T12:00:00.000Z");
  assert.equal(importedEnvelope.text, sharedImportedNextText);

  const files = (await readdir(movedRoot)).sort();
  assert.deepEqual(files, ids.map((id) => `${id}.json`).sort());
  await assertAbsent(originalRoot);
});

test("replaceIfUnchanged on the moved handle refuses stale text and updates only the imported copy", async (t) => {
  const base = await createTempBase(t);
  const originalRoot = join(base, "original-root");
  const movedRoot = join(base, "moved-root");

  const savedText = beltDoc("shared", "1.0.0", "saved original");
  const importedV1 = beltDoc("shared", "1.0.0", "imported v1");
  const importedV2 = beltDoc("shared", "1.5.0", "imported v2");
  const staleText = beltDoc("shared", "0.9.0", "stale copy");

  const firstSession = openBeltLibrary({
    root: originalRoot,
    read: parseBelt,
    now: fixedClock(["2026-04-01T08:00:00.000Z", "2026-04-01T08:05:00.000Z"]),
  });
  const saved = await firstSession.put(savedText, "saved");
  const imported = await firstSession.put(importedV1, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  await rename(originalRoot, movedRoot);
  await assertAbsent(originalRoot);

  const movedSession = openBeltLibrary({
    root: movedRoot,
    read: parseBelt,
    now: fixedClock(["2026-04-02T09:00:00.000Z"]),
  });

  // Stale expected text is refused with no side effects.
  const staleResult = await movedSession.replaceIfUnchanged(
    imported.entry.id,
    staleText,
    importedV2,
    "imported",
  );
  assert.deepEqual(staleResult, { status: "changed" });
  assert.deepEqual(await movedSession.get(imported.entry.id), imported.entry);
  assert.deepEqual(await movedSession.get(saved.entry.id), saved.entry);

  // Wrong origin for the target id is refused with no side effects.
  const wrongOrigin = await movedSession.replaceIfUnchanged(
    imported.entry.id,
    importedV1,
    importedV2,
    "saved",
  );
  assert.deepEqual(wrongOrigin, { status: "changed" });
  assert.deepEqual(await movedSession.get(imported.entry.id), imported.entry);
  assert.deepEqual(await movedSession.get(saved.entry.id), saved.entry);

  // Matching expected text and origin replaces only the imported copy.
  const updated = await movedSession.replaceIfUnchanged(
    imported.entry.id,
    importedV1,
    importedV2,
    "imported",
  );
  assert.equal(updated.status, "stored");
  assert.equal(updated.entry.origin, "imported");
  assert.equal(updated.entry.version, "1.5.0");
  assert.equal(updated.entry.text, importedV2);

  const reopened = openBeltLibrary({
    root: movedRoot,
    read: parseBelt,
    now: fixedClock(["2026-04-03T10:00:00.000Z"]),
  });
  const listing = await reopened.listDetailed();
  assert.deepEqual(listing.unreadable, []);
  assert.deepEqual(listing.rejected, []);
  assert.deepEqual(selectVersionsByOrigin(listing.entries), {
    "imported:shared": "1.5.0",
    "saved:shared": "1.0.0",
  });
  assert.deepEqual(await reopened.get(saved.entry.id), saved.entry);
  assert.deepEqual(await reopened.get(imported.entry.id), updated.entry);
  await assertAbsent(originalRoot);
});

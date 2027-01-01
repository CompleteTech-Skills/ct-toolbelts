import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BELT_NAME = "path-roundtrip-shared";

function beltText(version, task, lineEnding = "\n") {
  return [
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${version}`,
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join(lineEnding);
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function temporaryLibraryRoot(t, parent, percentSpelling) {
  const prefix = `belt-path-${percentSpelling}-#-é-`;
  const tempParent = await realpath(await mkdtemp(join(parent, prefix)));
  const beltLookingDirectory = join(tempParent, `${"a".repeat(64)}.json`);
  const root = join(beltLookingDirectory, "personal-library");
  t.after(() => rm(tempParent, { recursive: true, force: true }));
  return root;
}

test("library lists and reopens entries under literal special-character paths", async (t) => {
  const parent = await realpath(tmpdir());
  const literalPercentRoot = await temporaryLibraryRoot(t, parent, "%252F");
  const decodedSpellingRoot = await temporaryLibraryRoot(t, parent, "%2F");
  assert.equal(decodeURIComponent("%252F"), "%2F");
  assert.notEqual(literalPercentRoot, decodedSpellingRoot);

  const literalHandle = openLibrary(literalPercentRoot);
  const decodedHandle = openLibrary(decodedSpellingRoot);
  const savedText = beltText("1.0.0", "check the saved copy", "\r\n");
  const importedText = beltText("1.0.0", "check the imported copy");

  const literalSaved = await literalHandle.put(savedText, "saved");
  const literalImported = await literalHandle.put(importedText, "imported");
  const decodedSaved = await decodedHandle.put(savedText, "saved");
  const decodedImported = await decodedHandle.put(importedText, "imported");
  for (const result of [
    literalSaved,
    literalImported,
    decodedSaved,
    decodedImported,
  ]) {
    assert.equal(result.status, "stored");
  }
  assert.notEqual(literalSaved.entry.id, literalImported.entry.id);
  assert.notEqual(decodedSaved.entry.id, decodedImported.entry.id);

  for (const [handle, saved, imported] of [
    [literalHandle, literalSaved.entry, literalImported.entry],
    [decodedHandle, decodedSaved.entry, decodedImported.entry],
  ]) {
    const listing = await handle.list();
    assert.deepEqual(listing.unreadable, []);
    assert.deepEqual(
      listing.entries.map(({ id, origin, name, text }) => ({
        id,
        origin,
        name,
        text,
      })),
      [
        {
          id: saved.id,
          origin: "saved",
          name: BELT_NAME,
          text: savedText,
        },
        {
          id: imported.id,
          origin: "imported",
          name: BELT_NAME,
          text: importedText,
        },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
  }

  const literalReopened = openLibrary(literalPercentRoot);
  const decodedReopened = openLibrary(decodedSpellingRoot);
  for (const [handle, saved, imported] of [
    [literalReopened, literalSaved.entry, literalImported.entry],
    [decodedReopened, decodedSaved.entry, decodedImported.entry],
  ]) {
    assert.deepEqual(await handle.get(saved.id), saved);
    assert.deepEqual(await handle.get(imported.id), imported);
  }

  const changedImportedText = beltText("2.0.0", "check the changed import");
  const changedImport = await decodedReopened.replaceIfUnchanged(
    decodedImported.entry.id,
    importedText,
    changedImportedText,
    "imported",
  );
  assert.equal(changedImport.status, "stored");
  assert.equal(changedImport.entry.origin, "imported");
  assert.equal(changedImport.entry.text, changedImportedText);

  const finalLiteral = openLibrary(literalPercentRoot);
  const finalDecoded = openLibrary(decodedSpellingRoot);
  assert.deepEqual(await finalLiteral.get(literalSaved.entry.id), {
    ...literalSaved.entry,
    text: savedText,
  });
  assert.deepEqual(await finalLiteral.get(literalImported.entry.id), {
    ...literalImported.entry,
    text: importedText,
  });
  assert.deepEqual(await finalDecoded.get(decodedSaved.entry.id), {
    ...decodedSaved.entry,
    text: savedText,
  });
  assert.deepEqual(
    await finalDecoded.get(decodedImported.entry.id),
    changedImport.entry,
  );
  assert.deepEqual(
    (await finalLiteral.list()).entries.map(({ id, origin, text }) => ({
      id,
      origin,
      text,
    })),
    [
      { id: literalSaved.entry.id, origin: "saved", text: savedText },
      { id: literalImported.entry.id, origin: "imported", text: importedText },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.deepEqual(
    (await finalDecoded.list()).entries.map(({ id, origin, text }) => ({
      id,
      origin,
      text,
    })),
    [
      { id: decodedSaved.entry.id, origin: "saved", text: savedText },
      {
        id: decodedImported.entry.id,
        origin: "imported",
        text: changedImportedText,
      },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );

  assert.deepEqual(
    (await readdir(literalPercentRoot)).sort(),
    [
      `${literalSaved.entry.id}.json`,
      `${literalImported.entry.id}.json`,
    ].sort(),
  );
  assert.deepEqual(
    (await readdir(decodedSpellingRoot)).sort(),
    [
      `${decodedSaved.entry.id}.json`,
      `${decodedImported.entry.id}.json`,
    ].sort(),
  );
});

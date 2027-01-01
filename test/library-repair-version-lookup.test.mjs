import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  LibraryClaimReadError,
  openBeltLibrary,
} from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibraryVersionDirectory } from "../packages/core/src/library-version-directory.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function beltYaml({ name, version, description = "Synthetic test belt" }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "check synthetic fixture"',
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function createClock(startIso) {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-repair-version-lookup-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort();
  const entries = [];
  for (const name of names) {
    entries.push([name, await readFile(join(root, name), "utf8")]);
  }
  return entries;
}

function copiesFor(listing, name, version) {
  return listing.entries
    .filter((entry) => entry.name === name && entry.version === version)
    .map((entry) => ({
      id: entry.id,
      origin: entry.origin,
      storedAt: entry.storedAt,
      name: entry.name,
      version: entry.version,
    }))
    .sort((a, b) =>
      a.origin < b.origin
        ? -1
        : a.origin > b.origin
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : a.storedAt < b.storedAt
                ? -1
                : a.storedAt > b.storedAt
                  ? 1
                  : 0,
    );
}

test("repairs an unreadable saved record into the imported copy's version group while preserving snapshots", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock("2026-12-30T12:00:00.000Z");
  const writer = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const name = "shared-belt";
  const oldVersion = "1.0.0";
  const targetVersion = "2.0.0";
  const absentVersion = "3.0.0";

  const saved = await writer.put(
    beltYaml({ name, version: oldVersion, description: "Saved copy" }),
    "saved",
  );
  const imported = await writer.put(
    beltYaml({ name, version: targetVersion, description: "Imported copy" }),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const initialListing = await writer.listDetailed();
  const initialDirectory = await readLibraryVersionDirectory(writer);

  assert.equal(initialDirectory.complete, true);
  assert.deepEqual(initialDirectory.problems, { unreadable: [], rejected: [] });
  assert.deepEqual(
    initialDirectory.find(name, oldVersion).copies,
    copiesFor(initialListing, name, oldVersion),
  );
  assert.deepEqual(
    initialDirectory.find(name, targetVersion).copies,
    copiesFor(initialListing, name, targetVersion),
  );
  assert.equal(initialDirectory.find(name, absentVersion).status, "absent");

  // Make the saved record unreadable on disk.
  await writeFile(join(root, `${saved.entry.id}.json`), "{", "utf8");
  const filesDuringGap = await snapshotFiles(root);

  const reopened = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const gapListing = await reopened.listDetailed();
  const gapDirectory = await readLibraryVersionDirectory(reopened);

  assert.deepEqual(await snapshotFiles(root), filesDuringGap);
  assert.equal(gapDirectory.complete, false);
  assert.deepEqual(gapListing.unreadable, [{ file: `${saved.entry.id}.json` }]);
  assert.deepEqual(gapListing.rejected, []);
  assert.deepEqual(gapDirectory.problems, {
    unreadable: gapListing.unreadable,
    rejected: gapListing.rejected,
  });

  const gapOld = gapDirectory.find(name, oldVersion);
  assert.equal(gapOld.status, "incomplete");
  assert.equal(gapOld.complete, false);
  assert.deepEqual(gapOld.copies, []);
  assert.deepEqual(gapOld.problems.unreadable, [
    { file: `${saved.entry.id}.json` },
  ]);

  const gapTarget = gapDirectory.find(name, targetVersion);
  assert.equal(gapTarget.status, "found");
  assert.equal(gapTarget.complete, false);
  assert.deepEqual(
    gapTarget.copies,
    copiesFor(gapListing, name, targetVersion),
  );

  const gapAbsent = gapDirectory.find(name, absentVersion);
  assert.equal(gapAbsent.status, "incomplete");
  assert.equal(gapAbsent.complete, false);
  assert.deepEqual(gapAbsent.copies, []);

  // Create-only put refuses to overwrite the unreadable record and leaves disk unchanged.
  const repairedText = beltYaml({
    name,
    version: targetVersion,
    description: "Repaired saved copy",
  });
  await assert.rejects(
    () => reopened.put(repairedText, "saved"),
    LibraryClaimReadError,
  );
  assert.deepEqual(await snapshotFiles(root), filesDuringGap);

  // Restore the saved record with the corrected version already held by imported.
  const restored = await reopened.put(repairedText, "saved", { replace: true });
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, saved.entry.id);
  assert.equal(restored.entry.origin, "saved");
  assert.equal(restored.entry.version, targetVersion);

  const filesAfterRepair = await snapshotFiles(root);
  const secondReader = openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
  });
  const repairedListing = await secondReader.listDetailed();
  const repairedDirectory = await readLibraryVersionDirectory(secondReader);

  assert.deepEqual(await snapshotFiles(root), filesAfterRepair);
  assert.equal(repairedDirectory.complete, true);
  assert.deepEqual(repairedDirectory.problems, {
    unreadable: [],
    rejected: [],
  });
  assert.deepEqual(repairedListing.unreadable, []);
  assert.deepEqual(repairedListing.rejected, []);

  const repairedOld = repairedDirectory.find(name, oldVersion);
  assert.equal(repairedOld.status, "absent");
  assert.equal(repairedOld.complete, true);
  assert.deepEqual(repairedOld.copies, []);

  const repairedTarget = repairedDirectory.find(name, targetVersion);
  assert.equal(repairedTarget.status, "found");
  assert.equal(repairedTarget.complete, true);
  assert.deepEqual(
    repairedTarget.copies,
    copiesFor(repairedListing, name, targetVersion),
  );
  assert.deepEqual(
    repairedTarget.copies.map((copy) => copy.origin),
    ["imported", "saved"],
  );

  const repairedAbsent = repairedDirectory.find(name, absentVersion);
  assert.equal(repairedAbsent.status, "absent");
  assert.equal(repairedAbsent.complete, true);
  assert.deepEqual(repairedAbsent.copies, []);

  assert.equal(repairedDirectory.names.length, 1);
  assert.equal(repairedDirectory.names[0].name, name);
  assert.equal(repairedDirectory.names[0].versions.length, 1);
  assert.equal(repairedDirectory.names[0].versions[0].version, targetVersion);

  // Earlier directory snapshots remain unchanged.
  assert.equal(initialDirectory.complete, true);
  assert.equal(initialDirectory.find(name, oldVersion).status, "found");
  assert.equal(initialDirectory.find(name, targetVersion).copies.length, 1);
  assert.deepEqual(
    initialDirectory.find(name, targetVersion).copies.map((c) => c.origin),
    ["imported"],
  );
  assert.equal(gapDirectory.complete, false);
  assert.equal(gapDirectory.find(name, oldVersion).status, "incomplete");
  assert.equal(gapDirectory.find(name, targetVersion).copies.length, 1);
  assert.equal(gapDirectory.find(name, absentVersion).status, "incomplete");
  assert.deepEqual(gapDirectory.problems.unreadable, [
    { file: `${saved.entry.id}.json` },
  ]);
});

test("repairs a rejected imported record into the saved copy's version group while preserving snapshots", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock("2026-12-30T13:00:00.000Z");
  const writer = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const name = "mirror-belt";
  const oldVersion = "1.0.0";
  const targetVersion = "2.0.0";
  const absentVersion = "3.0.0";

  const saved = await writer.put(
    beltYaml({ name, version: targetVersion, description: "Saved copy" }),
    "saved",
  );
  const imported = await writer.put(
    beltYaml({ name, version: oldVersion, description: "Imported copy" }),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const initialDirectory = await readLibraryVersionDirectory(writer);
  assert.equal(initialDirectory.complete, true);
  assert.equal(initialDirectory.find(name, oldVersion).status, "found");
  assert.equal(initialDirectory.find(name, targetVersion).copies.length, 1);

  // Rewrite the imported record's belt text so the reader rejects it.
  const importedPath = join(root, `${imported.entry.id}.json`);
  const record = JSON.parse(await readFile(importedPath, "utf8"));
  record.text = beltYaml({
    name,
    version: oldVersion,
    description: "",
  }).replace('description: ""', "description: 7");
  await writeFile(importedPath, JSON.stringify(record), "utf8");
  const filesDuringGap = await snapshotFiles(root);

  const reopened = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const gapListing = await reopened.listDetailed();
  const gapDirectory = await readLibraryVersionDirectory(reopened);

  assert.deepEqual(await snapshotFiles(root), filesDuringGap);
  assert.equal(gapDirectory.complete, false);
  assert.deepEqual(gapListing.unreadable, []);
  assert.equal(gapListing.rejected.length, 1);
  assert.equal(gapListing.rejected[0].file, `${imported.entry.id}.json`);
  assert.equal(gapListing.rejected[0].origin, "imported");
  assert.deepEqual(gapDirectory.problems.rejected, gapListing.rejected);

  assert.equal(gapDirectory.find(name, oldVersion).status, "incomplete");
  assert.equal(gapDirectory.find(name, targetVersion).status, "found");
  assert.deepEqual(
    gapDirectory.find(name, targetVersion).copies,
    copiesFor(gapListing, name, targetVersion),
  );
  assert.equal(gapDirectory.find(name, absentVersion).status, "incomplete");

  // Create-only put refuses to overwrite the rejected record.
  const repairedText = beltYaml({
    name,
    version: targetVersion,
    description: "Repaired imported copy",
  });
  await assert.rejects(
    () => reopened.put(repairedText, "imported"),
    LibraryClaimReadError,
  );
  assert.deepEqual(await snapshotFiles(root), filesDuringGap);

  const restored = await reopened.put(repairedText, "imported", {
    replace: true,
  });
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, imported.entry.id);

  const secondReader = openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
  });
  const repairedListing = await secondReader.listDetailed();
  const repairedDirectory = await readLibraryVersionDirectory(secondReader);

  assert.equal(repairedDirectory.complete, true);
  assert.deepEqual(repairedDirectory.problems, {
    unreadable: [],
    rejected: [],
  });
  assert.equal(repairedDirectory.find(name, oldVersion).status, "absent");
  assert.equal(repairedDirectory.find(name, absentVersion).status, "absent");
  assert.deepEqual(
    repairedDirectory.find(name, targetVersion).copies,
    copiesFor(repairedListing, name, targetVersion),
  );
  assert.deepEqual(
    repairedDirectory.find(name, targetVersion).copies.map((c) => c.origin),
    ["imported", "saved"],
  );

  // Earlier snapshots are untouched.
  assert.equal(initialDirectory.find(name, oldVersion).status, "found");
  assert.equal(initialDirectory.find(name, targetVersion).copies.length, 1);
  assert.equal(gapDirectory.complete, false);
  assert.equal(gapDirectory.find(name, oldVersion).status, "incomplete");
  assert.equal(gapDirectory.problems.rejected.length, 1);
});

test("repairs a record with mismatched belt identity back into the other origin's version group", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock("2026-12-30T14:00:00.000Z");
  const writer = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const name = "aligned-belt";
  const oldVersion = "1.0.0";
  const targetVersion = "2.1.0";
  const absentVersion = "4.0.0";

  const saved = await writer.put(
    beltYaml({ name, version: oldVersion, description: "Saved copy" }),
    "saved",
  );
  const imported = await writer.put(
    beltYaml({ name, version: targetVersion, description: "Imported copy" }),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const initialDirectory = await readLibraryVersionDirectory(writer);

  // Rewrite saved record with a different belt name so its content no longer matches its file id.
  const savedPath = join(root, `${saved.entry.id}.json`);
  const record = JSON.parse(await readFile(savedPath, "utf8"));
  record.text = beltYaml({
    name: "wrong-belt-name",
    version: oldVersion,
    description: "Mismatched identity",
  });
  await writeFile(savedPath, JSON.stringify(record), "utf8");

  const reopened = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const gapListing = await reopened.listDetailed();
  const gapDirectory = await readLibraryVersionDirectory(reopened);

  assert.equal(gapDirectory.complete, false);
  assert.deepEqual(gapListing.unreadable, [
    { file: `${saved.entry.id}.json`, origin: "saved" },
  ]);
  assert.deepEqual(gapDirectory.problems.unreadable, gapListing.unreadable);
  assert.equal(gapDirectory.find(name, oldVersion).status, "incomplete");
  assert.equal(gapDirectory.find(name, targetVersion).status, "found");
  assert.equal(gapDirectory.find(name, absentVersion).status, "incomplete");

  // Restore saved copy with the matching name and the imported copy's version.
  const restored = await reopened.put(
    beltYaml({
      name,
      version: targetVersion,
      description: "Restored saved copy",
    }),
    "saved",
    { replace: true },
  );
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, saved.entry.id);

  const secondReader = openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
  });
  const repairedListing = await secondReader.listDetailed();
  const repairedDirectory = await readLibraryVersionDirectory(secondReader);

  assert.equal(repairedDirectory.complete, true);
  assert.equal(repairedDirectory.find(name, oldVersion).status, "absent");
  assert.equal(repairedDirectory.find(name, absentVersion).status, "absent");
  assert.deepEqual(
    repairedDirectory.find(name, targetVersion).copies,
    copiesFor(repairedListing, name, targetVersion),
  );
  assert.deepEqual(
    repairedDirectory.find(name, targetVersion).copies.map((c) => c.origin),
    ["imported", "saved"],
  );

  // Earlier snapshots are unchanged.
  assert.equal(initialDirectory.complete, true);
  assert.equal(initialDirectory.find(name, oldVersion).status, "found");
  assert.equal(gapDirectory.complete, false);
  assert.deepEqual(gapDirectory.problems.unreadable, [
    { file: `${saved.entry.id}.json`, origin: "saved" },
  ]);
});

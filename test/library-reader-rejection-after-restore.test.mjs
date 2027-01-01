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
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const SHARED_NAME = "restore-reader-check";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const COMMIT = "b".repeat(40);
const FIXED_TIME = "2026-12-30T12:00:00.000Z";

function beltText(origin, description) {
  if (origin === "saved") {
    return [
      "format_version: 1",
      `name: ${SHARED_NAME}`,
      "version: 1.0.0",
      `description: ${description}`,
      "license: CC-BY-4.0",
      "category: testing-and-quality",
      "tasks:",
      '  - "check saved restore state"',
      "items:",
      "  - kind: tool",
      "    server: local-checks",
      "    tools:",
      "      - name: inspect_records",
      `        fingerprint: ${FINGERPRINT}`,
      "",
    ].join("\n");
  }
  return [
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "category: documents-and-files",
    "tasks:",
    '  - "check imported restore state"',
    "items:",
    "  - kind: skill",
    "    name: record-reader",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/record-reader",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function options(root) {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(FIXED_TIME),
  };
}

async function makeTempRoot(t) {
  const base = await realpath(tmpdir());
  const root = await realpath(
    await mkdtemp(join(base, "library-reader-rejection-after-restore-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function expectSummary(entry) {
  return {
    id: entry.id,
    origin: entry.origin,
    storedAt: entry.storedAt,
    name: entry.name,
    version: entry.version,
  };
}

async function assertOtherUntouched(reader, otherEntry, otherPath, otherBytes) {
  assert.deepEqual(await reader.get(otherEntry.id), otherEntry);
  assert.deepEqual(await readFile(otherPath), otherBytes);
}

for (const affectedOrigin of ["saved", "imported"]) {
  const otherOrigin = affectedOrigin === "saved" ? "imported" : "saved";

  await test(`${affectedOrigin} record moves from unreadable to rejected to restored while ${otherOrigin} copy stays byte-identical`, async (t) => {
    const root = await makeTempRoot(t);
    const seed = openBeltLibrary(options(root));

    const validSavedText = beltText("saved", '"Saved matching copy"');
    const validImportedText = beltText("imported", '"Imported matching copy"');
    const storedSaved = await seed.put(validSavedText, "saved");
    const storedImported = await seed.put(validImportedText, "imported");
    assert.equal(storedSaved.status, "stored");
    assert.equal(storedImported.status, "stored");
    assert.notEqual(storedSaved.entry.id, storedImported.entry.id);
    assert.equal(storedSaved.entry.name, SHARED_NAME);
    assert.equal(storedImported.entry.name, SHARED_NAME);

    const affected =
      affectedOrigin === "saved" ? storedSaved.entry : storedImported.entry;
    const other =
      otherOrigin === "saved" ? storedSaved.entry : storedImported.entry;
    const affectedFile = `${affected.id}.json`;
    const otherFile = `${other.id}.json`;
    const affectedPath = join(root, affectedFile);
    const otherPath = join(root, otherFile);
    const originalAffectedBytes = await readFile(affectedPath);
    const originalOtherBytes = await readFile(otherPath);
    const originalEnvelope = JSON.parse(originalAffectedBytes.toString("utf8"));

    const expectedFiles = [affectedFile, otherFile].sort();
    assert.deepEqual((await readdir(root)).sort(), expectedFiles);

    // Stage 1: simulate an interrupted restore with a truncated envelope.
    const truncatedEnvelope = originalAffectedBytes
      .toString("utf8")
      .slice(0, 24);
    await writeFile(affectedPath, truncatedEnvelope, "utf8");

    const afterInterrupt = openBeltLibrary(options(root));
    const interruptDetailed = await afterInterrupt.listDetailed();
    assert.deepEqual(interruptDetailed.entries, [expectSummary(other)]);
    assert.equal("text" in interruptDetailed.entries[0], false);
    assert.deepEqual(interruptDetailed.unreadable, [{ file: affectedFile }]);
    assert.deepEqual(interruptDetailed.rejected, []);
    assert.equal(await afterInterrupt.get(affected.id), undefined);
    const interruptList = await afterInterrupt.list();
    assert.deepEqual(interruptList.unreadable, [affectedFile]);
    assert.equal(interruptList.entries.length, 1);
    await assertOtherUntouched(
      afterInterrupt,
      other,
      otherPath,
      originalOtherBytes,
    );

    // Stage 1b: envelope is parseable JSON with recoverable origin but missing text.
    const { text: _omittedText, ...incompleteEnvelope } = originalEnvelope;
    await writeFile(affectedPath, JSON.stringify(incompleteEnvelope), "utf8");

    const afterIncomplete = openBeltLibrary(options(root));
    const incompleteDetailed = await afterIncomplete.listDetailed();
    assert.deepEqual(incompleteDetailed.entries, [expectSummary(other)]);
    assert.deepEqual(incompleteDetailed.unreadable, [
      { file: affectedFile, origin: affectedOrigin },
    ]);
    assert.deepEqual(incompleteDetailed.rejected, []);
    assert.equal(await afterIncomplete.get(affected.id), undefined);
    await assertOtherUntouched(
      afterIncomplete,
      other,
      otherPath,
      originalOtherBytes,
    );

    // Stage 2: restore a valid envelope containing an invalid belt document.
    const invalidBeltText = beltText(affectedOrigin, "7");
    const rejectedEnvelope = {
      ...originalEnvelope,
      text: invalidBeltText,
    };
    await writeFile(affectedPath, JSON.stringify(rejectedEnvelope), "utf8");

    const afterInvalidDoc = openBeltLibrary(options(root));
    const rejectedDetailed = await afterInvalidDoc.listDetailed();
    assert.deepEqual(rejectedDetailed.entries, [expectSummary(other)]);
    assert.deepEqual(rejectedDetailed.unreadable, []);
    assert.deepEqual(rejectedDetailed.rejected, [
      {
        file: affectedFile,
        origin: affectedOrigin,
        problems: [
          {
            field: "description",
            line: 4,
            message:
              "Expected text; this scalar resolves as another YAML type.",
            fix: "Quote this value to keep it as text.",
          },
        ],
      },
    ]);
    assert.equal(
      JSON.stringify(rejectedDetailed).includes(invalidBeltText),
      false,
    );
    assert.equal(await afterInvalidDoc.get(affected.id), undefined);
    const rejectedList = await afterInvalidDoc.list();
    assert.deepEqual(rejectedList.unreadable, [affectedFile]);
    assert.equal(rejectedList.entries.length, 1);
    await assertOtherUntouched(
      afterInvalidDoc,
      other,
      otherPath,
      originalOtherBytes,
    );

    // Stage 3: restore the complete original record bytes.
    await writeFile(affectedPath, originalAffectedBytes);

    const afterRestore = openBeltLibrary(options(root));
    const restoredDetailed = await afterRestore.listDetailed();
    assert.deepEqual(restoredDetailed.unreadable, []);
    assert.deepEqual(restoredDetailed.rejected, []);
    const expectedEntries = [
      expectSummary(affected),
      expectSummary(other),
    ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    assert.deepEqual(restoredDetailed.entries, expectedEntries);
    assert.equal(
      restoredDetailed.entries.filter((entry) => entry.id === affected.id)
        .length,
      1,
    );
    assert.equal(
      restoredDetailed.entries.filter(
        (entry) => entry.origin === affectedOrigin,
      ).length,
      1,
    );
    assert.deepEqual(await afterRestore.get(affected.id), affected);
    assert.deepEqual(await readFile(affectedPath), originalAffectedBytes);
    assert.deepEqual((await readdir(root)).sort(), expectedFiles);
    await assertOtherUntouched(
      afterRestore,
      other,
      otherPath,
      originalOtherBytes,
    );
  });
}

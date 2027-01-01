import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NAME = "same-name-belt";
const VERSION = "1.0.0";

function savedText({ description, category, license }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    ...(description === undefined
      ? []
      : [`description: ${JSON.stringify(description)}`]),
    ...(category === undefined ? [] : [`category: ${category}`]),
    ...(license === undefined ? [] : [`license: ${JSON.stringify(license)}`]),
    "items:",
    "  - kind: skill",
    "    name: shared-skill",
    "    repo: github.com/example-org/example-skills",
    "    path: skills/shared-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function importedText() {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    'description: "Imported description"',
    "category: documents-and-files",
    'license: "Apache-2.0"',
    "items:",
    "  - kind: skill",
    "    name: shared-skill",
    "    repo: github.com/example-org/example-skills",
    "    path: skills/shared-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function readForOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function open(root, now, fs) {
  return openBeltLibrary({ root, read: readForOrigin, now: () => now, fs });
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "reopened-copy-metadata-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("independent readers retain origin metadata and reconcile selections across interrupted replacement", async (t) => {
  const root = await makeRoot(t);
  const beforeSavedText = savedText({
    description: "Saved description",
    category: "testing-and-quality",
    license: "MIT",
  });
  const afterSavedText = savedText({
    description: "Revised saved description",
    category: "testing-and-quality",
  });
  const beforeImportedText = importedText();
  const initialTime = new Date("2026-12-31T10:00:00.000Z");
  const firstReader = open(root, initialTime);
  const secondReader = open(root, initialTime);

  const saved = await firstReader.put(beforeSavedText, "saved");
  const imported = await secondReader.put(beforeImportedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(saved.entry.name, imported.entry.name);
  assert.equal(saved.entry.version, imported.entry.version);
  assert.notEqual(saved.entry.id, imported.entry.id);

  const selected = [saved.entry, imported.entry];
  const beforeDelta = compareLibraryOriginMetadataDelta(
    saved.entry,
    imported.entry,
  );
  assert.equal(beforeDelta.status, "different");
  assert.deepEqual(
    beforeDelta.differences.map(({ field }) => field),
    ["description", "license", "category"],
  );

  const importedPath = join(root, `${imported.entry.id}.json`);
  const importedBytes = await readFile(importedPath);
  const writeFailed = new Error("injected write interruption");
  const failingReader = open(root, new Date("2026-12-31T11:00:00.000Z"), {
    open: async (...args) => {
      const handle = await (await import("node:fs/promises")).open(...args);
      return {
        async writeFile(text) {
          if (text.includes("Revised saved description")) throw writeFailed;
          await handle.writeFile(text);
        },
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    },
  });

  await assert.rejects(
    failingReader.replaceIfUnchanged(
      saved.entry.id,
      beforeSavedText,
      afterSavedText,
      "saved",
    ),
    writeFailed,
  );

  const afterFailureReader = open(root, initialTime);
  assert.deepEqual(await afterFailureReader.get(saved.entry.id), saved.entry);
  assert.deepEqual(
    await afterFailureReader.get(imported.entry.id),
    imported.entry,
  );
  const afterFailureBatch = await reopenLibraryBatch(
    selected,
    afterFailureReader,
  );
  assert.deepEqual(
    afterFailureBatch.map(({ status }) => status),
    ["unchanged", "unchanged"],
  );
  assert.deepEqual(
    afterFailureBatch.map(({ entry }) => entry),
    selected,
  );
  assert.deepEqual(await readFile(importedPath), importedBytes);

  const retryReader = open(root, new Date("2026-12-31T12:00:00.000Z"));
  const retry = await retryReader.replaceIfUnchanged(
    saved.entry.id,
    beforeSavedText,
    afterSavedText,
    "saved",
  );
  assert.equal(retry.status, "stored");
  assert.equal(retry.entry.id, saved.entry.id);
  assert.equal(retry.entry.origin, "saved");
  assert.equal(retry.entry.version, VERSION);
  assert.equal(retry.entry.text, afterSavedText);

  const reopened = open(root, initialTime);
  const afterRetryBatch = await reopenLibraryBatch(selected, reopened);
  assert.deepEqual(
    afterRetryBatch.map(({ status }) => status),
    ["revised", "unchanged"],
  );
  assert.deepEqual(afterRetryBatch[0].differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.deepEqual(afterRetryBatch[1].differences, {
    text: false,
    version: false,
    origin: false,
  });
  assert.equal(afterRetryBatch[0].entry.text, afterSavedText);
  assert.equal(afterRetryBatch[1].entry.text, beforeImportedText);

  const afterDelta = compareLibraryOriginMetadataDelta(
    afterRetryBatch[0].entry,
    afterRetryBatch[1].entry,
  );
  assert.equal(afterDelta.status, "different");
  const afterFields = new Map(
    afterDelta.differences.map((difference) => [difference.field, difference]),
  );
  assert.equal(afterFields.get("license").kind, "added");
  assert.equal(afterFields.get("description").kind, "changed");
  assert.equal(
    afterFields.get("description").saved,
    "Revised saved description",
  );

  const savedPath = join(root, `${saved.entry.id}.json`);
  const savedEnvelope = JSON.parse(await readFile(savedPath, "utf8"));
  const importedEnvelope = JSON.parse(await readFile(importedPath, "utf8"));
  assert.equal(savedEnvelope.origin, "saved");
  assert.equal(savedEnvelope.text, afterSavedText);
  assert.equal(importedEnvelope.origin, "imported");
  assert.equal(importedEnvelope.text, beforeImportedText);
  assert.deepEqual(await readFile(importedPath), importedBytes);
});

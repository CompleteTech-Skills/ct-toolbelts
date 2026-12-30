import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const BELT_NAME = "text-fidelity-belt";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const INITIAL_DESCRIPTION = "Vérifier les fichiers résumé — 日本語";
const UPDATED_DESCRIPTION = "Contrôler les journaux résumé — 日本語 v2";
const IMPORTED_DESCRIPTION = "Copie portable résumé — 日本語";

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "lib-text-fidelity-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeClock(times) {
  let index = 0;
  return () => new Date(times[Math.min(index++, times.length - 1)]);
}

function openHandle(root, now) {
  return openBeltLibrary({ root, read: readByOrigin, now });
}

function makeSavedYaml({
  version,
  description,
  comment,
  server,
  toolName,
  fingerprint,
  tasks,
  eol = "\r\n",
}) {
  const lines = [
    `# ${comment}`,
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${version} # semver`,
    `description: ${JSON.stringify(description)}`,
    "category: testing-and-quality",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function makeSavedJson({
  version,
  description,
  server,
  toolName,
  fingerprint,
  tasks,
  eol = "\r\n",
}) {
  const obj = {
    format_version: 1,
    name: BELT_NAME,
    version,
    description,
    category: "testing-and-quality",
    tasks,
    items: [
      {
        kind: "tool",
        server,
        tools: [{ name: toolName, fingerprint }],
      },
    ],
  };
  return `${JSON.stringify(obj, null, 2).replace(/\n/g, eol)}${eol}`;
}

function makeImportedYaml({ version, description, eol = "\r\n" }) {
  const lines = [
    "# Portable imported copy",
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "category: documents-and-files",
    "tasks:",
    '  - "summarize portable notes"',
    "items:",
    "  - kind: skill",
    "    name: portable-note-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/portable-note-check",
    `    commit: ${COMMIT_A}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

async function readDiskRecord(root, id) {
  const raw = await readFile(join(root, `${id}.json`), "utf8");
  return JSON.parse(raw);
}

async function assertConsistentViews(handle, expectedEntries) {
  const listing = await handle.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, expectedEntries.length);

  const snapshot = await readLibrarySearchSnapshot(handle);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, expectedEntries.length);

  const listedById = new Map(listing.entries.map((entry) => [entry.id, entry]));
  const snapById = new Map(
    snapshot.candidates.map((candidate) => [candidate.entry.id, candidate]),
  );

  for (const { entry: expected, description } of expectedEntries) {
    const got = await handle.get(expected.id);
    assert.ok(got, `expected get() to return ${expected.id}`);
    assert.deepEqual(got, expected);

    const listed = listedById.get(expected.id);
    assert.ok(listed, `expected list() to include ${expected.id}`);
    assert.deepEqual(listed, expected);

    const candidate = snapById.get(expected.id);
    assert.ok(
      candidate,
      `expected readLibrarySearchSnapshot() to include ${expected.id}`,
    );
    assert.equal(candidate.source, expected.origin);
    assert.equal(candidate.entry.id, expected.id);
    assert.equal(candidate.entry.name, expected.name);
    assert.equal(candidate.entry.version, expected.version);
    assert.equal(candidate.entry.description, description);
    assert.equal(candidate.entry.private, true);
    assert.equal(candidate.entry.mayBeSaved, false);
    assert.deepEqual(candidate.entry.kind, {
      value: "belt",
      origin: "stated",
    });
    assert.deepEqual(candidate.entry.sources, {
      value: [expected.origin],
      origin: "stated",
    });
  }
}

test("replaceIfUnchanged rejects stale YAML after equivalent JSON rewrite, preserves newer bytes, and succeeds on retry with parallel imported copy", async (t) => {
  const root = await createTempRoot(t);
  const t1 = "2026-07-01T10:00:00.000Z";
  const t2 = "2026-07-01T10:01:00.000Z";
  const t3 = "2026-07-01T10:02:00.000Z";
  const t4 = "2026-07-01T10:03:00.000Z";
  const t5 = "2026-07-01T10:04:00.000Z";

  const savedYamlV1 = makeSavedYaml({
    version: "1.0.0",
    description: INITIAL_DESCRIPTION,
    comment: "Saved belt with CRLF and non-ASCII text",
    server: "local-check",
    toolName: "check_files",
    fingerprint: FINGERPRINT_A,
    tasks: ["check local files"],
    eol: "\r\n",
  });
  const savedJsonV1 = makeSavedJson({
    version: "1.0.0",
    description: INITIAL_DESCRIPTION,
    server: "local-check",
    toolName: "check_files",
    fingerprint: FINGERPRINT_A,
    tasks: ["check local files"],
    eol: "\r\n",
  });
  const savedYamlV2 = makeSavedYaml({
    version: "1.1.0",
    description: UPDATED_DESCRIPTION,
    comment: "Next revision after retry",
    server: "local-check",
    toolName: "check_files_v2",
    fingerprint: FINGERPRINT_B,
    tasks: ["verify local logs"],
    eol: "\r\n",
  });
  const importedYaml = makeImportedYaml({
    version: "1.0.0",
    description: IMPORTED_DESCRIPTION,
    eol: "\r\n",
  });

  // Confirm YAML and JSON represent the exact same belt semantically, but differ as text.
  assert.notEqual(savedYamlV1, savedJsonV1);
  const parsedYaml = readBelt(savedYamlV1, "local");
  const parsedJson = readBelt(savedJsonV1, "local");
  assert.equal(parsedYaml.ok, true);
  assert.equal(parsedJson.ok, true);
  assert.deepEqual(parsedJson.belt, parsedYaml.belt);

  // First handle saves the commented YAML belt and a parallel imported copy.
  const firstHandle = openHandle(root, makeClock([t1, t2, t5]));
  const savedPut = await firstHandle.put(savedYamlV1, "saved");
  const importedPut = await firstHandle.put(importedYaml, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const savedId = savedPut.entry.id;
  const importedId = importedPut.entry.id;
  assert.notEqual(savedId, importedId);

  const importedExpected = {
    entry: importedPut.entry,
    description: IMPORTED_DESCRIPTION,
  };
  await assertConsistentViews(firstHandle, [
    { entry: savedPut.entry, description: INITIAL_DESCRIPTION },
    importedExpected,
  ]);

  // Separate handle reopens and rewrites only the representation as equivalent JSON.
  const secondHandle = openHandle(root, makeClock([t3]));
  const currentBeforeRewrite = await secondHandle.get(savedId);
  assert.ok(currentBeforeRewrite);
  assert.equal(currentBeforeRewrite.text, savedYamlV1);

  const rewritten = await secondHandle.replaceIfUnchanged(
    savedId,
    currentBeforeRewrite.text,
    savedJsonV1,
    "saved",
  );
  assert.equal(rewritten.status, "stored");
  assert.equal(rewritten.entry.id, savedId);
  assert.equal(rewritten.entry.name, BELT_NAME);
  assert.equal(rewritten.entry.version, "1.0.0");
  assert.equal(rewritten.entry.storedAt, t3);
  assert.equal(rewritten.entry.text, savedJsonV1);

  // Pending replaceIfUnchanged from the first handle using the old YAML text must report changed.
  const staleAttempt = await firstHandle.replaceIfUnchanged(
    savedId,
    savedYamlV1,
    savedYamlV2,
    "saved",
  );
  assert.deepEqual(staleAttempt, { status: "changed" });

  // Newer JSON bytes and timestamp must remain untouched on disk and in all library views.
  const savedRecordAfterStale = await readDiskRecord(root, savedId);
  assert.equal(savedRecordAfterStale.origin, "saved");
  assert.equal(savedRecordAfterStale.storedAt, t3);
  assert.equal(savedRecordAfterStale.text, savedJsonV1);

  const importedRecordAfterStale = await readDiskRecord(root, importedId);
  assert.equal(importedRecordAfterStale.origin, "imported");
  assert.equal(importedRecordAfterStale.storedAt, t2);
  assert.equal(importedRecordAfterStale.text, importedYaml);

  await assertConsistentViews(secondHandle, [
    { entry: rewritten.entry, description: INITIAL_DESCRIPTION },
    importedExpected,
  ]);

  // Retry against the current entry (JSON text) to store the next revision.
  const currentForRetry = await firstHandle.get(savedId);
  assert.ok(currentForRetry);
  assert.equal(currentForRetry.text, savedJsonV1);

  const retried = await firstHandle.replaceIfUnchanged(
    savedId,
    currentForRetry.text,
    savedYamlV2,
    "saved",
  );
  assert.equal(retried.status, "stored");
  assert.equal(retried.entry.id, savedId);
  assert.equal(retried.entry.name, BELT_NAME);
  assert.equal(retried.entry.version, "1.1.0");
  assert.equal(retried.entry.storedAt, t5);
  assert.equal(retried.entry.text, savedYamlV2);

  // Verify the next revision and untouched imported copy from a fresh handle.
  const freshHandle = openHandle(root, makeClock([t4]));
  await assertConsistentViews(freshHandle, [
    { entry: retried.entry, description: UPDATED_DESCRIPTION },
    importedExpected,
  ]);

  const savedRecordFinal = await readDiskRecord(root, savedId);
  assert.equal(savedRecordFinal.origin, "saved");
  assert.equal(savedRecordFinal.storedAt, t5);
  assert.equal(savedRecordFinal.text, savedYamlV2);

  const importedRecordFinal = await readDiskRecord(root, importedId);
  assert.equal(importedRecordFinal.origin, "imported");
  assert.equal(importedRecordFinal.storedAt, t2);
  assert.equal(importedRecordFinal.text, importedYaml);
});

test("replaceIfUnchanged treats CRLF vs LF differences as changed text", async (t) => {
  const root = await createTempRoot(t);
  const handle = openHandle(
    root,
    makeClock(["2026-07-02T10:00:00.000Z", "2026-07-02T10:01:00.000Z"]),
  );

  const crlfText = makeSavedYaml({
    version: "1.0.0",
    description: INITIAL_DESCRIPTION,
    comment: "CRLF variant",
    server: "local-check",
    toolName: "check_files",
    fingerprint: FINGERPRINT_A,
    tasks: ["check local files"],
    eol: "\r\n",
  });
  const lfText = crlfText.replaceAll("\r\n", "\n");
  const nextText = makeSavedYaml({
    version: "1.2.0",
    description: UPDATED_DESCRIPTION,
    comment: "Replacement after exact CRLF match",
    server: "local-check",
    toolName: "check_files",
    fingerprint: FINGERPRINT_B,
    tasks: ["check local files"],
    eol: "\r\n",
  });

  const saved = await handle.put(crlfText, "saved");
  assert.equal(saved.status, "stored");

  const lfAttempt = await handle.replaceIfUnchanged(
    saved.entry.id,
    lfText,
    nextText,
    "saved",
  );
  assert.deepEqual(lfAttempt, { status: "changed" });

  const stored = await handle.get(saved.entry.id);
  assert.ok(stored);
  assert.equal(stored.text, crlfText);
  assert.equal(stored.version, "1.0.0");

  const crlfAttempt = await handle.replaceIfUnchanged(
    saved.entry.id,
    crlfText,
    nextText,
    "saved",
  );
  assert.equal(crlfAttempt.status, "stored");
  assert.equal(crlfAttempt.entry.text, nextText);
  assert.equal(crlfAttempt.entry.version, "1.2.0");
});

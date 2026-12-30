import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const BELT_NAME = "mixed-format-handoff";
const SHARED_VERSION = "1.2.3";
const IMPORTED_VERSION = "2.0.0";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "123456789abcdef0123456789abcdef012345678";
const COMMIT_C = "23456789abcdef0123456789abcdef0123456789";

const FP_LINT = `sha256:${"a".repeat(64)}`;
const FP_LINKS = `sha256:${"b".repeat(64)}`;
const FP_HEADERS = `sha256:${"c".repeat(64)}`;
const FP_HEADERS_V2 = `sha256:${"d".repeat(64)}`;
const FP_PORTABLE = `sha256:${"e".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "lib-mixed-format-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeClock(times) {
  let index = 0;
  return () => new Date(times[Math.min(index++, times.length - 1)]);
}

function openHandle(root, now) {
  return openBeltLibrary({ root, read: readForLibrary, now });
}

function makeInitialSavedYaml() {
  const lines = [
    "# Saved belt exchanged across independent handles",
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${SHARED_VERSION} # semantic version stays unchanged`,
    'description: "Audit a website with grouped local tools and skills"',
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    '  - "check a website" # primary task',
    '  - "review response headers"',
    "items:",
    "  # Grouped local-only tool server",
    "  - kind: tool",
    "    server: local-audit",
    "    tools:",
    "      - name: run_lint",
    `        fingerprint: ${FP_LINT}`,
    "      - name: check_links",
    `        fingerprint: ${FP_LINKS}`,
    "      - name: scan_headers",
    `        fingerprint: ${FP_HEADERS}`,
    "  # Multiple skills pinned to full commits",
    "  - kind: skill",
    "    name: site-audit",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-audit",
    `    commit: ${COMMIT_A}`,
    "    found_on:",
    "      - claude-code",
    "      - codex",
    "  - kind: skill",
    "    name: log-summary",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/log-summary",
    `    commit: ${COMMIT_B}`,
  ];
  return `${lines.join("\r\n")}\r\n`;
}

function makeImportedControlYaml() {
  const lines = [
    "# Imported namesake control copy",
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${IMPORTED_VERSION}`,
    'description: "Portable namesake control belt"',
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    '  - "inspect a portable bundle"',
    "items:",
    "  - kind: tool",
    "    server: portable-audit",
    "    package: npm:@example-org/portable-audit@1.0.0",
    "    tools:",
    "      - name: check_manifest",
    `        fingerprint: ${FP_PORTABLE}`,
    "  - kind: skill",
    "    name: portable-review",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/portable-review",
    `    commit: ${COMMIT_C}`,
  ];
  return `${lines.join("\n")}\n`;
}

function makeUpdatedSavedYaml() {
  const lines = [
    "# Updated saved belt after refreshing from JSON",
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${SHARED_VERSION} # intentionally unchanged`,
    'description: "Audit a website with updated header checks"',
    "license: CC-BY-4.0",
    "category: security",
    "tasks:",
    '  - "check a website"',
    '  - "verify strict headers"',
    "items:",
    "  - kind: tool",
    "    server: local-audit",
    "    tools:",
    "      - name: run_lint",
    `        fingerprint: ${FP_LINT}`,
    "      - name: check_links",
    `        fingerprint: ${FP_LINKS}`,
    "      - name: scan_headers",
    `        fingerprint: ${FP_HEADERS_V2}`,
    "  - kind: skill",
    "    name: site-audit",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-audit",
    `    commit: ${COMMIT_A}`,
    "    found_on:",
    "      - claude-code",
    "      - codex",
    "  - kind: skill",
    "    name: log-summary",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/log-summary",
    `    commit: ${COMMIT_B}`,
  ];
  return `${lines.join("\n")}\n`;
}

function makeCompetingSavedJson(beltObject) {
  return `${JSON.stringify(
    {
      ...beltObject,
      description: "Competing stale edit based on old YAML",
    },
    null,
    2,
  )}\n`;
}

function toJsonBelt(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

async function readRawRecord(root, id) {
  const raw = await readFile(join(root, `${id}.json`), "utf8");
  return { raw, parsed: JSON.parse(raw) };
}

test("independent handles exchange YAML-to-JSON edit, reject stale YAML at same version, refresh, and keep imported namesake intact", async (t) => {
  const root = await createTempRoot(t);

  const t1Saved = "2026-07-01T10:00:00.000Z";
  const t1Imported = "2026-07-01T10:00:05.000Z";
  const t2ReplaceJson = "2026-07-01T10:01:00.000Z";
  const t2StaleAttempt = "2026-07-01T10:02:00.000Z";
  const t2RefreshedEdit = "2026-07-01T10:03:00.000Z";

  const handleA = openHandle(root, makeClock([t1Saved, t1Imported]));
  const handleB = openHandle(
    root,
    makeClock([t2ReplaceJson, t2StaleAttempt, t2RefreshedEdit]),
  );
  const handleC = openHandle(root, makeClock(["2026-07-01T10:04:00.000Z"]));

  const initialYaml = makeInitialSavedYaml();
  const importedYaml = makeImportedControlYaml();

  const initialParsed = readBelt(initialYaml, "local");
  assert.equal(initialParsed.ok, true);
  assert.equal(initialParsed.belt.version, SHARED_VERSION);
  assert.equal(initialParsed.belt.items.length, 3);
  assert.equal(initialParsed.belt.items[0].kind, "tool");
  assert.equal(initialParsed.belt.items[0].tools.length, 3);
  assert.equal(initialParsed.belt.items[1].kind, "skill");
  assert.equal(initialParsed.belt.items[2].kind, "skill");

  const equivalentJson = toJsonBelt(initialParsed.belt);
  const equivalentParsed = readBelt(equivalentJson, "local");
  assert.equal(equivalentParsed.ok, true);
  assert.deepEqual(equivalentParsed.belt, initialParsed.belt);
  assert.notEqual(equivalentJson, initialYaml);
  assert.equal(equivalentJson.includes("#"), false);

  const updatedYaml = makeUpdatedSavedYaml();
  const updatedParsed = readBelt(updatedYaml, "local");
  assert.equal(updatedParsed.ok, true);
  assert.equal(updatedParsed.belt.version, SHARED_VERSION);
  assert.notDeepEqual(updatedParsed.belt, initialParsed.belt);

  const storedSaved = await handleA.put(initialYaml, "saved");
  const storedImported = await handleA.put(importedYaml, "imported");
  assert.equal(storedSaved.status, "stored");
  assert.equal(storedImported.status, "stored");
  assert.notEqual(storedSaved.entry.id, storedImported.entry.id);
  assert.equal(storedSaved.entry.origin, "saved");
  assert.equal(storedImported.entry.origin, "imported");
  assert.equal(storedSaved.entry.storedAt, t1Saved);
  assert.equal(storedImported.entry.storedAt, t1Imported);
  assert.equal(storedSaved.entry.text, initialYaml);
  assert.equal(storedImported.entry.text, importedYaml);

  const savedId = storedSaved.entry.id;
  const importedId = storedImported.entry.id;

  const initialImportedFile = await readRawRecord(root, importedId);
  assert.equal(initialImportedFile.parsed.format, 1);
  assert.equal(initialImportedFile.parsed.origin, "imported");
  assert.equal(initialImportedFile.parsed.storedAt, t1Imported);
  assert.equal(initialImportedFile.parsed.text, importedYaml);

  // Handle B reopens independently and conditionally replaces YAML with equivalent JSON.
  const openedByB = await handleB.get(savedId);
  assert.ok(openedByB);
  assert.equal(openedByB.origin, "saved");
  assert.equal(openedByB.version, SHARED_VERSION);
  assert.equal(openedByB.text, initialYaml);

  const jsonReplace = await handleB.replaceIfUnchanged(
    savedId,
    openedByB.text,
    equivalentJson,
    "saved",
  );
  assert.equal(jsonReplace.status, "stored");
  assert.equal(jsonReplace.entry.id, savedId);
  assert.equal(jsonReplace.entry.origin, "saved");
  assert.equal(jsonReplace.entry.version, SHARED_VERSION);
  assert.equal(jsonReplace.entry.storedAt, t2ReplaceJson);
  assert.equal(jsonReplace.entry.text, equivalentJson);

  const afterJsonSavedFile = await readRawRecord(root, savedId);
  const filesAfterJson = (await readdir(root)).sort();
  assert.deepEqual(
    filesAfterJson,
    [`${savedId}.json`, `${importedId}.json`].sort(),
  );
  assert.equal(afterJsonSavedFile.parsed.text, equivalentJson);
  assert.equal(afterJsonSavedFile.parsed.storedAt, t2ReplaceJson);
  assert.deepEqual(
    readBelt(afterJsonSavedFile.parsed.text, "local"),
    initialParsed,
  );

  // Attempting to edit with the earlier YAML as expected text is declined even though SemVer is unchanged.
  const staleResult = await handleB.replaceIfUnchanged(
    savedId,
    initialYaml,
    updatedYaml,
    "saved",
  );
  assert.deepEqual(staleResult, { status: "changed" });

  // A competing JSON edit expecting the earlier YAML is also declined without side effects.
  const competingJson = makeCompetingSavedJson(initialParsed.belt);
  const staleJsonResult = await handleA.replaceIfUnchanged(
    savedId,
    initialYaml,
    competingJson,
    "saved",
  );
  assert.deepEqual(staleJsonResult, { status: "changed" });

  // Confirm no side effects after both refused edits.
  assert.deepEqual((await readdir(root)).sort(), filesAfterJson);
  const afterStaleSavedFile = await readRawRecord(root, savedId);
  assert.equal(afterStaleSavedFile.raw, afterJsonSavedFile.raw);
  const afterStaleImportedFile = await readRawRecord(root, importedId);
  assert.equal(afterStaleImportedFile.raw, initialImportedFile.raw);

  // Refresh from handle B and apply the edit against the current JSON text.
  const refreshed = await handleB.get(savedId);
  assert.ok(refreshed);
  assert.equal(refreshed.text, equivalentJson);
  assert.equal(refreshed.version, SHARED_VERSION);

  const applied = await handleB.replaceIfUnchanged(
    savedId,
    refreshed.text,
    updatedYaml,
    "saved",
  );
  assert.equal(applied.status, "stored");
  assert.equal(applied.entry.id, savedId);
  assert.equal(applied.entry.origin, "saved");
  assert.equal(applied.entry.version, SHARED_VERSION);
  assert.equal(applied.entry.text, updatedYaml);

  // Handle C inspects the saved record, on-disk JSON, imported control, and search snapshot.
  const filesAtEnd = (await readdir(root)).sort();
  assert.deepEqual(filesAtEnd, filesAfterJson);

  const inspectedSaved = await handleC.get(savedId);
  const inspectedImported = await handleC.get(importedId);
  assert.ok(inspectedSaved);
  assert.ok(inspectedImported);
  assert.equal(inspectedSaved.origin, "saved");
  assert.equal(inspectedSaved.name, BELT_NAME);
  assert.equal(inspectedSaved.version, SHARED_VERSION);
  assert.equal(inspectedSaved.text, updatedYaml);
  assert.equal(inspectedSaved.storedAt, applied.entry.storedAt);
  assert.deepEqual(readBelt(inspectedSaved.text, "local"), updatedParsed);

  assert.equal(inspectedImported.origin, "imported");
  assert.equal(inspectedImported.name, BELT_NAME);
  assert.equal(inspectedImported.version, IMPORTED_VERSION);
  assert.equal(inspectedImported.text, importedYaml);
  assert.equal(inspectedImported.storedAt, t1Imported);

  const finalSavedFile = await readRawRecord(root, savedId);
  const finalImportedFile = await readRawRecord(root, importedId);
  assert.equal(finalSavedFile.parsed.format, 1);
  assert.equal(finalSavedFile.parsed.origin, "saved");
  assert.equal(finalSavedFile.parsed.text, updatedYaml);
  assert.equal(finalImportedFile.raw, initialImportedFile.raw);

  const snapshot = await readLibrarySearchSnapshot(handleC);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);

  const savedCandidate = snapshot.candidates.find(
    (c) => c.entry.id === savedId,
  );
  const importedCandidate = snapshot.candidates.find(
    (c) => c.entry.id === importedId,
  );
  assert.ok(savedCandidate);
  assert.ok(importedCandidate);

  assert.equal(savedCandidate.source, "saved");
  assert.equal(savedCandidate.entry.name, BELT_NAME);
  assert.equal(savedCandidate.entry.version, SHARED_VERSION);
  assert.equal(
    savedCandidate.entry.description,
    "Audit a website with updated header checks",
  );
  assert.deepEqual(savedCandidate.entry.category, {
    value: "security",
    origin: "stated",
  });
  assert.deepEqual(savedCandidate.entry.tasks, {
    value: [
      { verb: "check", object: "a website" },
      { verb: "verify", object: "strict headers" },
    ],
    origin: "stated",
  });

  assert.equal(importedCandidate.source, "imported");
  assert.equal(importedCandidate.entry.name, BELT_NAME);
  assert.equal(importedCandidate.entry.version, IMPORTED_VERSION);
  assert.equal(
    importedCandidate.entry.description,
    "Portable namesake control belt",
  );
  assert.deepEqual(importedCandidate.entry.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.deepEqual(importedCandidate.entry.tasks, {
    value: [{ verb: "inspect", object: "a portable bundle" }],
    origin: "stated",
  });

  // Reading the snapshot does not modify the library directory.
  assert.deepEqual((await readdir(root)).sort(), filesAtEnd);
});

test("cross-origin conditional replacement cannot touch the saved belt or imported namesake", async (t) => {
  const root = await createTempRoot(t);
  const handleA = openHandle(root, makeClock(["2026-07-02T09:00:00.000Z"]));
  const handleB = openHandle(root, makeClock(["2026-07-02T09:01:00.000Z"]));

  const initialYaml = makeInitialSavedYaml();
  const importedYaml = makeImportedControlYaml();
  const storedSaved = await handleA.put(initialYaml, "saved");
  const storedImported = await handleA.put(importedYaml, "imported");
  assert.equal(storedSaved.status, "stored");
  assert.equal(storedImported.status, "stored");

  const savedBefore = await readRawRecord(root, storedSaved.entry.id);
  const importedBefore = await readRawRecord(root, storedImported.entry.id);

  // Saved ID paired with imported origin must be declined with no side effects.
  const wrongOrigin = await handleB.replaceIfUnchanged(
    storedSaved.entry.id,
    initialYaml,
    importedYaml,
    "imported",
  );
  assert.deepEqual(wrongOrigin, { status: "changed" });

  assert.equal(
    (await readRawRecord(root, storedSaved.entry.id)).raw,
    savedBefore.raw,
  );
  assert.equal(
    (await readRawRecord(root, storedImported.entry.id)).raw,
    importedBefore.raw,
  );
});

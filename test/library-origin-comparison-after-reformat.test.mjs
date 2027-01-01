import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";

const BELT_NAME = "origin-reformat-check";
const BELT_VERSION = "2.1.0";
const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "fedcba9876543210fedcba9876543210fedcba98";
const PKG_OLD = "npm:@example-org/release-tools@1.2.3";
const PKG_NEW = "npm:@example-org/release-tools@1.2.4";
const FP_CHECK_OLD = `sha256:${"1".repeat(64)}`;
const FP_CHECK_NEW = `sha256:${"2".repeat(64)}`;
const FP_VERIFY = `sha256:${"3".repeat(64)}`;
const TIME_INITIAL = "2026-06-01T09:00:00.000Z";
const TIME_REFORMAT = "2026-06-01T10:00:00.000Z";
const TIME_PIN_EDIT = "2026-06-01T11:00:00.000Z";

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function openHandle(root, nowIso) {
  let current = new Date(nowIso);
  return {
    library: openBeltLibrary({
      root,
      read: readForLibrary,
      now: () => current,
    }),
    setNow(iso) {
      current = new Date(iso);
    },
  };
}

function buildJsonBelt({
  commit = COMMIT_OLD,
  pkg = PKG_OLD,
  checkFingerprint = FP_CHECK_OLD,
  pretty = true,
  reverseKeys = false,
} = {}) {
  const skill = reverseKeys
    ? {
        commit,
        path: "skills/release-notes",
        repo: "github.com/example-org/sample-skills",
        name: "release-notes",
        kind: "skill",
      }
    : {
        kind: "skill",
        name: "release-notes",
        repo: "github.com/example-org/sample-skills",
        path: "skills/release-notes",
        commit,
      };
  const toolCheck = reverseKeys
    ? { fingerprint: checkFingerprint, name: "check_links" }
    : { name: "check_links", fingerprint: checkFingerprint };
  const toolVerify = reverseKeys
    ? { fingerprint: FP_VERIFY, name: "verify_notes" }
    : { name: "verify_notes", fingerprint: FP_VERIFY };
  const toolServer = reverseKeys
    ? {
        tools: [toolCheck, toolVerify],
        package: pkg,
        server: "release-tools",
        kind: "tool",
      }
    : {
        kind: "tool",
        server: "release-tools",
        package: pkg,
        tools: [toolCheck, toolVerify],
      };
  const doc = reverseKeys
    ? {
        items: [skill, toolServer],
        tasks: ['check: "release notes"', "verify tool pins"],
        category: "testing-and-quality",
        license: "CC-BY-4.0",
        description: 'Release check: "quoted" summary',
        version: BELT_VERSION,
        name: BELT_NAME,
        format_version: 1,
      }
    : {
        format_version: 1,
        name: BELT_NAME,
        version: BELT_VERSION,
        description: 'Release check: "quoted" summary',
        license: "CC-BY-4.0",
        category: "testing-and-quality",
        tasks: ['check: "release notes"', "verify tool pins"],
        items: [skill, toolServer],
      };
  return pretty ? `${JSON.stringify(doc, null, 2)}\n` : JSON.stringify(doc);
}

function buildYamlBelt({
  commit = COMMIT_OLD,
  pkg = PKG_OLD,
  checkFingerprint = FP_CHECK_OLD,
  comment = "",
  crlf = false,
  indent = 2,
  singleQuoted = false,
} = {}) {
  const pad = " ".repeat(indent);
  const q = (value) =>
    singleQuoted ? `'${value.replaceAll("'", "''")}'` : JSON.stringify(value);
  const lines = [];
  if (comment) lines.push(`# ${comment}`);
  // Deliberately reordered mapping keys compared to the default JSON layout.
  lines.push(
    `version: ${q(BELT_VERSION)}`,
    `name: ${q(BELT_NAME)}`,
    `description: ${q('Release check: "quoted" summary')}`,
    `license: ${q("CC-BY-4.0")}`,
    `category: ${q("testing-and-quality")}`,
    "format_version: 1",
    "tasks:",
    `${pad}- ${q('check: "release notes"')}`,
    `${pad}- ${q("verify tool pins")}`,
    "items:",
    `${pad}- commit: ${q(commit)}`,
    `${pad}  path: ${q("skills/release-notes")}`,
    `${pad}  repo: ${q("github.com/example-org/sample-skills")}`,
    `${pad}  name: ${q("release-notes")}`,
    `${pad}  kind: ${q("skill")}`,
    `${pad}- tools:`,
    `${pad}    - fingerprint: ${q(checkFingerprint)}`,
    `${pad}      name: ${q("check_links")}`,
    `${pad}    - fingerprint: ${q(FP_VERIFY)}`,
    `${pad}      name: ${q("verify_notes")}`,
    `${pad}  package: ${q(pkg)}`,
    `${pad}  server: ${q("release-tools")}`,
    `${pad}  kind: ${q("tool")}`,
  );
  const eol = crlf ? "\r\n" : "\n";
  return `${lines.join(eol)}${eol}`;
}

async function assertStoredPair(library, expectedSaved, expectedImported) {
  const detailed = await library.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.equal(detailed.entries.length, 2);

  const byOrigin = new Map(
    detailed.entries.map((entry) => [entry.origin, entry]),
  );
  for (const [origin, expected] of [
    ["saved", expectedSaved],
    ["imported", expectedImported],
  ]) {
    const summary = byOrigin.get(origin);
    assert.ok(summary, `expected ${origin} entry in detailed listing`);
    assert.equal(summary.id, expected.id);
    assert.equal(summary.origin, origin);
    assert.equal(summary.name, BELT_NAME);
    assert.equal(summary.version, BELT_VERSION);
    assert.deepEqual(await library.get(expected.id), expected);
  }
}

test("separates serialization changes from parsed field changes across reopened handles", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-origin-reformat-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const writer = openHandle(root, TIME_INITIAL);
  const reader = openHandle(root, TIME_INITIAL);

  // Equivalent YAML and JSON with quoted strings, nested tool records, and reordered mapping keys.
  const initialSavedText = buildYamlBelt({
    comment: "Saved YAML with reordered keys and quoted strings",
    singleQuoted: false,
  });
  const initialImportedText = buildJsonBelt({
    pretty: true,
    reverseKeys: false,
  });
  assert.notEqual(initialSavedText, initialImportedText);

  const parsedInitialSaved = readForLibrary(initialSavedText, "saved");
  const parsedInitialImported = readForLibrary(initialImportedText, "imported");
  assert.equal(parsedInitialSaved.ok, true);
  assert.equal(parsedInitialImported.ok, true);
  assert.deepEqual(parsedInitialSaved.belt, parsedInitialImported.belt);

  const savedPut = await writer.library.put(initialSavedText, "saved");
  const importedPut = await writer.library.put(initialImportedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.notEqual(savedPut.entry.id, importedPut.entry.id);

  // Inspect actual stored texts and comparison through the independently opened handle.
  await assertStoredPair(reader.library, savedPut.entry, importedPut.entry);
  const initialComparison = await compareLibraryOriginCopies(
    reader.library,
    BELT_NAME,
  );
  assert.equal(initialComparison.status, "formatting-only");
  assert.equal(initialComparison.sameText, false);
  assert.equal(initialComparison.sameVersion, true);
  assert.equal(initialComparison.formattingOnly, true);
  assert.deepEqual(initialComparison.differences, []);
  assert.equal(initialComparison.saved.status, "present");
  assert.equal(initialComparison.imported.status, "present");
  assert.equal(initialComparison.saved.origin, "saved");
  assert.equal(initialComparison.imported.origin, "imported");
  assert.equal(initialComparison.saved.text, initialSavedText);
  assert.equal(initialComparison.imported.text, initialImportedText);
  assert.deepEqual(
    initialComparison.saved.belt,
    initialComparison.imported.belt,
  );

  // One writer changes only the serialization of the imported copy (compact JSON, reversed keys).
  writer.setNow(TIME_REFORMAT);
  const reformattedImportedText = buildJsonBelt({
    pretty: false,
    reverseKeys: true,
  });
  assert.notEqual(reformattedImportedText, initialImportedText);
  const reformatResult = await writer.library.replaceIfUnchanged(
    importedPut.entry.id,
    importedPut.entry.text,
    reformattedImportedText,
    "imported",
  );
  assert.equal(reformatResult.status, "stored");
  assert.equal(reformatResult.entry.id, importedPut.entry.id);
  assert.equal(reformatResult.entry.origin, "imported");
  assert.equal(reformatResult.entry.text, reformattedImportedText);

  const reopenedAfterReformat = openHandle(root, TIME_REFORMAT).library;
  await assertStoredPair(
    reopenedAfterReformat,
    savedPut.entry,
    reformatResult.entry,
  );
  const afterReformat = await compareLibraryOriginCopies(
    reopenedAfterReformat,
    BELT_NAME,
  );
  assert.equal(afterReformat.status, "formatting-only");
  assert.equal(afterReformat.sameText, false);
  assert.equal(afterReformat.sameVersion, true);
  assert.equal(afterReformat.formattingOnly, true);
  assert.deepEqual(afterReformat.differences, []);
  assert.equal(afterReformat.saved.text, initialSavedText);
  assert.equal(afterReformat.imported.text, reformattedImportedText);
  assert.deepEqual(afterReformat.saved.belt, afterReformat.imported.belt);

  // Change real pins in the imported copy alongside a formatting-only edit in the saved copy.
  writer.setNow(TIME_PIN_EDIT);
  const reformattedSavedText = buildYamlBelt({
    comment: "Saved YAML reformatted with CRLF and single quotes",
    crlf: true,
    indent: 4,
    singleQuoted: true,
  });
  const pinUpdatedImportedText = buildJsonBelt({
    commit: COMMIT_NEW,
    pkg: PKG_NEW,
    checkFingerprint: FP_CHECK_NEW,
    pretty: true,
    reverseKeys: true,
  });
  assert.notEqual(reformattedSavedText, initialSavedText);

  const savedReformatResult = await writer.library.replaceIfUnchanged(
    savedPut.entry.id,
    savedPut.entry.text,
    reformattedSavedText,
    "saved",
  );
  assert.equal(savedReformatResult.status, "stored");
  const importedPinResult = await writer.library.replaceIfUnchanged(
    reformatResult.entry.id,
    reformatResult.entry.text,
    pinUpdatedImportedText,
    "imported",
  );
  assert.equal(importedPinResult.status, "stored");

  const afterPinEdit = await compareLibraryOriginCopies(
    reader.library,
    BELT_NAME,
  );
  assert.equal(afterPinEdit.status, "different");
  assert.equal(afterPinEdit.sameText, false);
  assert.equal(afterPinEdit.sameVersion, true);
  assert.equal(afterPinEdit.formattingOnly, false);
  assert.equal(afterPinEdit.saved.status, "present");
  assert.equal(afterPinEdit.imported.status, "present");
  assert.equal(afterPinEdit.saved.origin, "saved");
  assert.equal(afterPinEdit.imported.origin, "imported");
  assert.equal(afterPinEdit.saved.text, reformattedSavedText);
  assert.equal(afterPinEdit.imported.text, pinUpdatedImportedText);

  const byField = new Map(afterPinEdit.differences.map((d) => [d.field, d]));
  assert.equal(afterPinEdit.differences.length, 3);
  assert.deepEqual(
    byField.get(
      'items[["skill","github.com/example-org/sample-skills","skills/release-notes"]].commit',
    ),
    {
      field:
        'items[["skill","github.com/example-org/sample-skills","skills/release-notes"]].commit',
      kind: "version-pin-changed",
      saved: COMMIT_OLD,
      imported: COMMIT_NEW,
    },
  );
  assert.deepEqual(byField.get('items[["tool","release-tools"]].package'), {
    field: 'items[["tool","release-tools"]].package',
    kind: "version-pin-changed",
    saved: PKG_OLD,
    imported: PKG_NEW,
  });
  assert.deepEqual(
    byField.get(
      'items[["tool","release-tools"]].tools["check_links"].fingerprint',
    ),
    {
      field: 'items[["tool","release-tools"]].tools["check_links"].fingerprint',
      kind: "version-pin-changed",
      saved: FP_CHECK_OLD,
      imported: FP_CHECK_NEW,
    },
  );

  // Rejected replacements (invalid text and stale expected text) leave both prior records readable.
  const invalidReplacement = JSON.stringify({
    format_version: 1,
    name: BELT_NAME,
    version: BELT_VERSION,
    items: [
      {
        kind: "skill",
        name: "release-notes",
        repo: "github.com/example-org/sample-skills",
        path: "skills/release-notes",
        commit: "not-a-valid-commit",
      },
    ],
  });
  const rejectedInvalid = await writer.library.replaceIfUnchanged(
    savedReformatResult.entry.id,
    savedReformatResult.entry.text,
    invalidReplacement,
    "saved",
  );
  assert.equal(rejectedInvalid.status, "invalid");

  const rejectedStale = await writer.library.replaceIfUnchanged(
    importedPinResult.entry.id,
    initialImportedText,
    buildJsonBelt({ commit: COMMIT_OLD }),
    "imported",
  );
  assert.equal(rejectedStale.status, "changed");

  const rejectedExists = await writer.library.put(
    buildYamlBelt({ comment: "duplicate put without replace" }),
    "saved",
  );
  assert.equal(rejectedExists.status, "exists");

  const finalReader = openHandle(root, TIME_PIN_EDIT).library;
  await assertStoredPair(
    finalReader,
    savedReformatResult.entry,
    importedPinResult.entry,
  );
  const finalComparison = await compareLibraryOriginCopies(
    finalReader,
    BELT_NAME,
  );
  assert.equal(finalComparison.status, "different");
  assert.equal(finalComparison.saved.text, reformattedSavedText);
  assert.equal(finalComparison.imported.text, pinUpdatedImportedText);
  assert.deepEqual(finalComparison.differences, afterPinEdit.differences);

  const files = await readdir(root);
  assert.deepEqual(
    files.filter((file) => file.endsWith(".tmp")),
    [],
  );
});

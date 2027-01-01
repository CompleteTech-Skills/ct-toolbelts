import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const SHARED_NAME = "encoding-only-fixture";
const SHARED_VERSION = "1.2.3";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FP_CHECK = `sha256:${"a".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeClock(timestamps) {
  let index = 0;
  return () => new Date(timestamps[Math.min(index++, timestamps.length - 1)]);
}

function openHandle(root, now) {
  return openBeltLibrary({ root, read: readForLibrary, now });
}

async function createTempRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "lib-encoding-only-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function readRawRecord(root, id) {
  const content = await readFile(join(root, `${id}.json`), "utf8");
  return JSON.parse(content);
}

async function assertNoTempFiles(root) {
  const names = await readdir(root);
  const temps = names.filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(temps, [], "no temporary files should remain in root");
}

function savedYaml({ comment, eol, quoteDescription, extraBlankLine = false }) {
  const description = quoteDescription
    ? '"Check links and headers before release"'
    : "Check links and headers before release";
  const lines = [
    `# ${comment}`,
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    `version: ${SHARED_VERSION} # version unchanged`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    '  - "check a website" # primary task',
    ...(extraBlankLine ? [""] : []),
    "items:",
    "  # Local tool server entry",
    "  - kind: tool",
    "    server: local-check",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${FP_CHECK}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function importedYaml({ comment, eol, quoteDescription }) {
  const description = quoteDescription
    ? '"Portable check links and headers belt"'
    : "Portable check links and headers belt";
  const lines = [
    `# ${comment}`,
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    `version: ${SHARED_VERSION}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    '  - "check a website"',
    "items:",
    "  # Portable pinned skill",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${COMMIT_A}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function assertSameParsedBelt(a, b, origin) {
  const parsedA = readForLibrary(a, origin);
  const parsedB = readForLibrary(b, origin);
  assert.equal(parsedA.ok, true, "first fixture must parse");
  assert.equal(parsedB.ok, true, "second fixture must parse");
  assert.deepEqual(
    parsedA.belt,
    parsedB.belt,
    "formatting-only edit must not change the parsed belt",
  );
}

test("comment and line-ending edit across two handles rejects stale replaceIfUnchanged and keeps fresh formatting", async (t) => {
  const root = await createTempRoot(t);
  const handleA = openHandle(
    root,
    makeClock(["2026-06-01T10:00:00.000Z", "2026-06-01T10:02:00.000Z"]),
  );
  const handleB = openHandle(
    root,
    makeClock(["2026-06-01T10:01:00.000Z", "2026-06-01T10:03:00.000Z"]),
  );

  const initialText = savedYaml({
    comment: "Initial saved belt with CRLF endings",
    eol: "\r\n",
    quoteDescription: false,
  });
  const formattedText = savedYaml({
    comment: "Formatting-only edit with LF endings and quotes",
    eol: "\n",
    quoteDescription: true,
    extraBlankLine: true,
  });
  const staleCandidateText = savedYaml({
    comment: "Stale edit based on initial snapshot",
    eol: "\r\n",
    quoteDescription: true,
  });
  const freshEditText = savedYaml({
    comment: "Fresh edit retaining CRLF endings and comments",
    eol: "\r\n",
    quoteDescription: false,
    extraBlankLine: true,
  });

  assert.notEqual(initialText, formattedText);
  assertSameParsedBelt(initialText, formattedText, "saved");
  assertSameParsedBelt(formattedText, staleCandidateText, "saved");
  assertSameParsedBelt(formattedText, freshEditText, "saved");

  const stored = await handleA.put(initialText, "saved");
  assert.equal(stored.status, "stored");
  const { id } = stored.entry;
  assert.equal(stored.entry.origin, "saved");
  assert.equal(stored.entry.text, initialText);

  const snapshotBefore = await handleA.get(id);
  assert.ok(snapshotBefore);
  assert.equal(snapshotBefore.text, initialText);
  assert.equal(snapshotBefore.storedAt, "2026-06-01T10:00:00.000Z");

  const formattedResult = await handleB.replaceIfUnchanged(
    id,
    snapshotBefore.text,
    formattedText,
    snapshotBefore.origin,
  );
  assert.equal(formattedResult.status, "stored");
  assert.equal(formattedResult.entry.id, id);
  assert.equal(formattedResult.entry.origin, "saved");
  assert.equal(formattedResult.entry.text, formattedText);
  assert.equal(formattedResult.entry.storedAt, "2026-06-01T10:01:00.000Z");

  // Stale edit using the earlier snapshot must not discard the newer source.
  const staleResult = await handleA.replaceIfUnchanged(
    id,
    snapshotBefore.text,
    staleCandidateText,
    snapshotBefore.origin,
  );
  assert.deepEqual(staleResult, { status: "changed" });

  const afterStale = await handleB.get(id);
  assert.ok(afterStale);
  assert.equal(afterStale.text, formattedText);
  assert.equal(afterStale.storedAt, "2026-06-01T10:01:00.000Z");

  const rawAfterStale = await readRawRecord(root, id);
  assert.equal(rawAfterStale.origin, "saved");
  assert.equal(rawAfterStale.text, formattedText);
  assert.equal(rawAfterStale.storedAt, "2026-06-01T10:01:00.000Z");

  // Fresh edit using the current snapshot succeeds and retains intended CRLF formatting.
  const freshResult = await handleA.replaceIfUnchanged(
    id,
    afterStale.text,
    freshEditText,
    afterStale.origin,
  );
  assert.equal(freshResult.status, "stored");
  assert.equal(freshResult.entry.id, id);
  assert.equal(freshResult.entry.origin, "saved");
  assert.equal(freshResult.entry.text, freshEditText);
  assert.equal(freshResult.entry.storedAt, "2026-06-01T10:02:00.000Z");

  const rawAfterFresh = await readRawRecord(root, id);
  assert.equal(rawAfterFresh.text, freshEditText);
  assert.equal(rawAfterFresh.origin, "saved");
  assert.equal(rawAfterFresh.storedAt, "2026-06-01T10:02:00.000Z");

  const listed = await handleB.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].text, freshEditText);
  await assertNoTempFiles(root);
});

test("line-ending-only change invalidates CRLF snapshot without altering parsed belt", async (t) => {
  const root = await createTempRoot(t);
  const handleA = openHandle(
    root,
    makeClock(["2026-06-02T08:00:00.000Z", "2026-06-02T08:02:00.000Z"]),
  );
  const handleB = openHandle(root, makeClock(["2026-06-02T08:01:00.000Z"]));

  const crlfText = savedYaml({
    comment: "Same comment across CRLF and LF",
    eol: "\r\n",
    quoteDescription: true,
  });
  const lfText = crlfText.replaceAll("\r\n", "\n");
  assert.notEqual(crlfText, lfText);
  assertSameParsedBelt(crlfText, lfText, "saved");

  const initial = await handleA.put(crlfText, "saved");
  assert.equal(initial.status, "stored");
  const { id } = initial.entry;

  const toLf = await handleB.replaceIfUnchanged(id, crlfText, lfText, "saved");
  assert.equal(toLf.status, "stored");
  assert.equal(toLf.entry.text, lfText);
  assert.equal(toLf.entry.text.includes("\r\n"), false);

  const retryBackText = savedYaml({
    comment: "Restored CRLF formatting after reading current LF",
    eol: "\r\n",
    quoteDescription: true,
  });
  const staleCrlf = await handleA.replaceIfUnchanged(
    id,
    crlfText,
    retryBackText,
    "saved",
  );
  assert.deepEqual(staleCrlf, { status: "changed" });
  assert.equal((await readRawRecord(root, id)).text, lfText);

  const current = await handleA.get(id);
  assert.ok(current);
  const applied = await handleA.replaceIfUnchanged(
    id,
    current.text,
    retryBackText,
    current.origin,
  );
  assert.equal(applied.status, "stored");
  assert.equal(applied.entry.text, retryBackText);
  assert.equal(applied.entry.text.includes("\r\n"), true);
  await assertNoTempFiles(root);
});

test("same-name saved and imported copies keep text, origin, and conditional edits independent", async (t) => {
  const root = await createTempRoot(t);
  const handleA = openHandle(
    root,
    makeClock([
      "2026-06-03T09:00:00.000Z",
      "2026-06-03T09:01:00.000Z",
      "2026-06-03T09:04:00.000Z",
      "2026-06-03T09:05:00.000Z",
    ]),
  );
  const handleB = openHandle(
    root,
    makeClock(["2026-06-03T09:02:00.000Z", "2026-06-03T09:03:00.000Z"]),
  );

  const savedInitial = savedYaml({
    comment: "Saved namesake initial",
    eol: "\r\n",
    quoteDescription: false,
  });
  const savedFormatted = savedYaml({
    comment: "Saved namesake LF formatting edit",
    eol: "\n",
    quoteDescription: true,
  });
  const importedInitial = importedYaml({
    comment: "Imported namesake initial",
    eol: "\n",
    quoteDescription: false,
  });
  const importedFormatted = importedYaml({
    comment: "Imported namesake CRLF formatting edit",
    eol: "\r\n",
    quoteDescription: true,
  });
  const importedStale = importedYaml({
    comment: "Imported stale edit from earlier snapshot",
    eol: "\n",
    quoteDescription: true,
  });
  const importedFresh = importedYaml({
    comment: "Imported fresh edit retaining LF formatting",
    eol: "\n",
    quoteDescription: true,
  });

  assertSameParsedBelt(savedInitial, savedFormatted, "saved");
  assertSameParsedBelt(importedInitial, importedFormatted, "imported");
  assertSameParsedBelt(importedFormatted, importedStale, "imported");
  assertSameParsedBelt(importedFormatted, importedFresh, "imported");

  const savedPut = await handleA.put(savedInitial, "saved");
  const importedPut = await handleA.put(importedInitial, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const savedId = savedPut.entry.id;
  const importedId = importedPut.entry.id;
  assert.notEqual(savedId, importedId);
  assert.equal(savedPut.entry.name, SHARED_NAME);
  assert.equal(importedPut.entry.name, SHARED_NAME);
  assert.equal(savedPut.entry.origin, "saved");
  assert.equal(importedPut.entry.origin, "imported");

  // Format-edit saved copy from handleB; imported copy stays untouched.
  const savedReplace = await handleB.replaceIfUnchanged(
    savedId,
    savedInitial,
    savedFormatted,
    "saved",
  );
  assert.equal(savedReplace.status, "stored");
  assert.equal(savedReplace.entry.text, savedFormatted);

  const importedAfterSavedEdit = await readRawRecord(root, importedId);
  assert.equal(importedAfterSavedEdit.origin, "imported");
  assert.equal(importedAfterSavedEdit.text, importedInitial);
  assert.equal(importedAfterSavedEdit.storedAt, "2026-06-03T09:01:00.000Z");

  // Cross-origin conditional replacements must be rejected without side effects.
  assert.deepEqual(
    await handleB.replaceIfUnchanged(
      savedId,
      savedFormatted,
      importedFormatted,
      "imported",
    ),
    { status: "changed" },
  );
  assert.deepEqual(
    await handleB.replaceIfUnchanged(
      importedId,
      importedInitial,
      savedFormatted,
      "saved",
    ),
    { status: "changed" },
  );

  // Format-edit imported copy from handleB; saved copy stays untouched.
  const importedReplace = await handleB.replaceIfUnchanged(
    importedId,
    importedInitial,
    importedFormatted,
    "imported",
  );
  assert.equal(importedReplace.status, "stored");
  assert.equal(importedReplace.entry.origin, "imported");
  assert.equal(importedReplace.entry.text, importedFormatted);
  assert.equal(importedReplace.entry.storedAt, "2026-06-03T09:03:00.000Z");

  const savedAfterImportedEdit = await readRawRecord(root, savedId);
  assert.equal(savedAfterImportedEdit.origin, "saved");
  assert.equal(savedAfterImportedEdit.text, savedFormatted);
  assert.equal(savedAfterImportedEdit.storedAt, "2026-06-03T09:02:00.000Z");

  // Stale edit on imported copy is refused and does not discard newer formatting.
  const staleImportedResult = await handleA.replaceIfUnchanged(
    importedId,
    importedInitial,
    importedStale,
    "imported",
  );
  assert.deepEqual(staleImportedResult, { status: "changed" });
  assert.equal((await readRawRecord(root, importedId)).text, importedFormatted);
  assert.equal((await readRawRecord(root, savedId)).text, savedFormatted);

  // Fresh edit on imported copy succeeds and retains intended formatting.
  const freshImportedResult = await handleA.replaceIfUnchanged(
    importedId,
    importedFormatted,
    importedFresh,
    "imported",
  );
  assert.equal(freshImportedResult.status, "stored");
  assert.equal(freshImportedResult.entry.origin, "imported");
  assert.equal(freshImportedResult.entry.text, importedFresh);
  assert.equal(freshImportedResult.entry.storedAt, "2026-06-03T09:04:00.000Z");

  const listedA = await handleA.list();
  const listedB = await handleB.list();
  assert.deepEqual(listedA.unreadable, []);
  assert.deepEqual(listedB.unreadable, []);
  assert.equal(listedA.entries.length, 2);
  assert.deepEqual(listedA.entries, listedB.entries);

  const byId = new Map(listedA.entries.map((entry) => [entry.id, entry]));
  assert.equal(byId.get(savedId)?.origin, "saved");
  assert.equal(byId.get(savedId)?.text, savedFormatted);
  assert.equal(byId.get(importedId)?.origin, "imported");
  assert.equal(byId.get(importedId)?.text, importedFresh);
  await assertNoTempFiles(root);
});

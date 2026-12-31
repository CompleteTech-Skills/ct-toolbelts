import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const SHARED_NAME = "shared-restore-belt";
const VERSION = "1.2.3";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_C = "fedcba9876543210fedcba9876543210fedcba98";

const readForOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function makeClock(start = "2026-12-30T12:00:00.000Z") {
  let ms = Date.parse(start);
  return () => {
    const current = new Date(ms);
    ms += 1000;
    return current;
  };
}

async function tempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "text-restore-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openHandle(root, now, fs) {
  return openBeltLibrary({ root, read: readForOrigin, now, fs });
}

function savedYaml({
  fingerprint,
  version = VERSION,
  comment = "saved belt",
  eol = "\n",
}) {
  const lines = [
    `# ${comment}`,
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    `version: ${version}`,
    'description: "Saved restore conflict fixture"',
    "license: CC-BY-4.0",
    "tasks:",
    "  - inspect a local tool",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-check",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function importedYaml({
  commit,
  version = VERSION,
  comment = "imported belt",
  eol = "\n",
}) {
  const lines = [
    `# ${comment}`,
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    `version: ${version}`,
    'description: "Imported restore conflict fixture"',
    "license: CC-BY-4.0",
    "tasks:",
    "  - review a portable skill",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: review-notes",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/review-notes",
    `    commit: ${commit}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

async function assertLibraryEntries(handle, expectedEntries) {
  const listing = await handle.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, expectedEntries.length);

  for (const expected of expectedEntries) {
    const fetched = await handle.get(expected.id);
    assert.deepEqual(fetched, expected);
    assert.equal(fetched.origin, expected.origin);
    assert.equal(fetched.text, expected.text);
    const listed = listing.entries.find((entry) => entry.id === expected.id);
    assert.deepEqual(listed, expected);
  }
}

async function assertNoTempFiles(root) {
  const names = await readdir(root);
  const temps = names.filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(temps, []);
}

async function assertRecordHasTextOnlyFields(root, id, origin, text) {
  const raw = JSON.parse(await readFile(join(root, `${id}.json`), "utf8"));
  assert.deepEqual(Object.keys(raw).sort(), [
    "format",
    "origin",
    "storedAt",
    "text",
  ]);
  assert.equal(raw.format, 1);
  assert.equal(raw.origin, origin);
  assert.equal(raw.text, text);
}

for (const origin of ["saved", "imported"]) {
  test(`exact original text restore allows open editor replaceIfUnchanged to win (${origin})`, async (t) => {
    const root = await tempRoot(t);
    const clock = makeClock();
    const otherOrigin = origin === "saved" ? "imported" : "saved";

    const originalText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_A })
        : importedYaml({ commit: COMMIT_A });
    const changedText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_B })
        : importedYaml({ commit: COMMIT_B });
    const editorText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_C })
        : importedYaml({ commit: COMMIT_C });
    const siblingText =
      otherOrigin === "saved"
        ? savedYaml({ fingerprint: FP_A })
        : importedYaml({ commit: COMMIT_A });

    const setup = openHandle(root, clock);
    const primary = await setup.put(originalText, origin);
    const sibling = await setup.put(siblingText, otherOrigin);
    assert.equal(primary.status, "stored");
    assert.equal(sibling.status, "stored");
    assert.equal(primary.entry.name, SHARED_NAME);
    assert.equal(sibling.entry.name, SHARED_NAME);
    assert.notEqual(primary.entry.id, sibling.entry.id);

    // Editor reads the original text and stays open while another writer edits.
    const editor = openHandle(root, clock);
    const editorSnapshot = await editor.get(primary.entry.id);
    assert.equal(editorSnapshot?.text, originalText);

    const writer = openHandle(root, clock);
    const changed = await writer.replaceIfUnchanged(
      primary.entry.id,
      originalText,
      changedText,
      origin,
    );
    assert.equal(changed.status, "stored");
    assert.equal(changed.entry.text, changedText);

    // While the changed text is stored, the open editor loses the text check.
    assert.deepEqual(
      await editor.replaceIfUnchanged(
        primary.entry.id,
        editorSnapshot.text,
        editorText,
        origin,
      ),
      { status: "changed" },
    );
    await assertLibraryEntries(openHandle(root, clock), [
      changed.entry,
      sibling.entry,
    ]);

    // Writer restores the exact original bytes.
    const restored = await writer.replaceIfUnchanged(
      primary.entry.id,
      changedText,
      originalText,
      origin,
    );
    assert.equal(restored.status, "stored");
    assert.equal(restored.entry.text, originalText);
    assert.notEqual(restored.entry.storedAt, primary.entry.storedAt);

    // Because comparison is strictly text-based (no revision counter), the open
    // editor now matches the restored exact text and its replacement wins.
    const editorWins = await editor.replaceIfUnchanged(
      primary.entry.id,
      editorSnapshot.text,
      editorText,
      origin,
    );
    assert.equal(editorWins.status, "stored");
    assert.equal(editorWins.entry.origin, origin);
    assert.equal(editorWins.entry.text, editorText);

    // Verify through editor, writer, and a fresh handle.
    await assertLibraryEntries(editor, [editorWins.entry, sibling.entry]);
    await assertLibraryEntries(writer, [editorWins.entry, sibling.entry]);
    await assertLibraryEntries(openHandle(root, clock), [
      editorWins.entry,
      sibling.entry,
    ]);
    await assertRecordHasTextOnlyFields(
      root,
      primary.entry.id,
      origin,
      editorText,
    );
    await assertNoTempFiles(root);
  });

  test(`same-version restore with different comment or line endings rejects stale editor (${origin})`, async (t) => {
    const root = await tempRoot(t);
    const clock = makeClock();
    const otherOrigin = origin === "saved" ? "imported" : "saved";

    const originalText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_A, comment: "original", eol: "\n" })
        : importedYaml({ commit: COMMIT_A, comment: "original", eol: "\n" });
    const intermediateText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_B, comment: "intermediate", eol: "\n" })
        : importedYaml({
            commit: COMMIT_B,
            comment: "intermediate",
            eol: "\n",
          });
    const commentVariantText =
      origin === "saved"
        ? savedYaml({
            fingerprint: FP_A,
            comment: "restored with note",
            eol: "\n",
          })
        : importedYaml({
            commit: COMMIT_A,
            comment: "restored with note",
            eol: "\n",
          });
    const crlfVariantText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_A, comment: "original", eol: "\r\n" })
        : importedYaml({ commit: COMMIT_A, comment: "original", eol: "\r\n" });
    const editorText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_C, comment: "editor win", eol: "\n" })
        : importedYaml({ commit: COMMIT_C, comment: "editor win", eol: "\n" });
    const siblingText =
      otherOrigin === "saved"
        ? savedYaml({ fingerprint: FP_A, comment: "sibling", eol: "\n" })
        : importedYaml({ commit: COMMIT_A, comment: "sibling", eol: "\n" });

    assert.notEqual(commentVariantText, originalText);
    assert.notEqual(crlfVariantText, originalText);
    assert.equal(crlfVariantText.replaceAll("\r\n", "\n"), originalText);

    const setup = openHandle(root, clock);
    const primary = await setup.put(originalText, origin);
    const sibling = await setup.put(siblingText, otherOrigin);
    assert.equal(primary.status, "stored");
    assert.equal(sibling.status, "stored");

    const editor = openHandle(root, clock);
    const editorSnapshot = await editor.get(primary.entry.id);
    assert.equal(editorSnapshot?.text, originalText);

    const writer = openHandle(root, clock);

    // Step 1: writer changes content.
    const changed = await writer.replaceIfUnchanged(
      primary.entry.id,
      originalText,
      intermediateText,
      origin,
    );
    assert.equal(changed.status, "stored");

    // Step 2: writer restores same parsed fields and version with a different comment.
    const commentRestored = await writer.replaceIfUnchanged(
      primary.entry.id,
      intermediateText,
      commentVariantText,
      origin,
    );
    assert.equal(commentRestored.status, "stored");
    assert.equal(commentRestored.entry.version, VERSION);

    assert.deepEqual(
      await editor.replaceIfUnchanged(
        primary.entry.id,
        originalText,
        editorText,
        origin,
      ),
      { status: "changed" },
    );
    await assertLibraryEntries(openHandle(root, clock), [
      commentRestored.entry,
      sibling.entry,
    ]);

    // Step 3: writer restores same comment and version but with CRLF line endings.
    assert.deepEqual(
      await writer.replaceIfUnchanged(
        primary.entry.id,
        originalText,
        crlfVariantText,
        origin,
      ),
      { status: "changed" },
    );
    const crlfRestored = await writer.replaceIfUnchanged(
      primary.entry.id,
      commentVariantText,
      crlfVariantText,
      origin,
    );
    assert.equal(crlfRestored.status, "stored");
    assert.equal(crlfRestored.entry.version, VERSION);

    // Original LF expectation and comment-variant expectation both fail.
    assert.deepEqual(
      await editor.replaceIfUnchanged(
        primary.entry.id,
        originalText,
        editorText,
        origin,
      ),
      { status: "changed" },
    );
    assert.deepEqual(
      await editor.replaceIfUnchanged(
        primary.entry.id,
        commentVariantText,
        editorText,
        origin,
      ),
      { status: "changed" },
    );
    await assertLibraryEntries(openHandle(root, clock), [
      crlfRestored.entry,
      sibling.entry,
    ]);

    // Passing the wrong origin with the matching id fails without modifying state.
    assert.deepEqual(
      await editor.replaceIfUnchanged(
        primary.entry.id,
        crlfVariantText,
        siblingText,
        otherOrigin,
      ),
      { status: "changed" },
    );

    // Matching the exact CRLF text succeeds and preserves origin and winning text.
    const won = await editor.replaceIfUnchanged(
      primary.entry.id,
      crlfVariantText,
      editorText,
      origin,
    );
    assert.equal(won.status, "stored");
    assert.equal(won.entry.origin, origin);
    assert.equal(won.entry.text, editorText);

    await assertLibraryEntries(editor, [won.entry, sibling.entry]);
    await assertLibraryEntries(openHandle(root, clock), [
      won.entry,
      sibling.entry,
    ]);
    await assertNoTempFiles(root);
  });

  test(`failed intervening replacement leaves prior text intact for conflict checks (${origin})`, async (t) => {
    const root = await tempRoot(t);
    const clock = makeClock();
    const otherOrigin = origin === "saved" ? "imported" : "saved";

    const originalText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_A })
        : importedYaml({ commit: COMMIT_A });
    const changedText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_B })
        : importedYaml({ commit: COMMIT_B });
    const editorText =
      origin === "saved"
        ? savedYaml({ fingerprint: FP_C })
        : importedYaml({ commit: COMMIT_C });
    const siblingText =
      otherOrigin === "saved"
        ? savedYaml({ fingerprint: FP_A })
        : importedYaml({ commit: COMMIT_A });

    const setup = openHandle(root, clock);
    const primary = await setup.put(originalText, origin);
    const sibling = await setup.put(siblingText, otherOrigin);
    assert.equal(primary.status, "stored");
    assert.equal(sibling.status, "stored");

    const editor = openHandle(root, clock);
    assert.equal((await editor.get(primary.entry.id))?.text, originalText);

    // Intervening replacement fails due to invalid YAML.
    const writer = openHandle(root, clock);
    const invalidResult = await writer.replaceIfUnchanged(
      primary.entry.id,
      originalText,
      "format_version: 1\nname: [broken\n",
      origin,
    );
    assert.equal(invalidResult.status, "invalid");
    await assertLibraryEntries(openHandle(root, clock), [
      primary.entry,
      sibling.entry,
    ]);

    // Intervening replacement fails during rename; original text remains.
    const renameFailure = Object.assign(new Error("simulated rename failure"), {
      code: "EIO",
    });
    const failingWriter = openHandle(root, clock, {
      async rename() {
        throw renameFailure;
      },
    });
    await assert.rejects(
      failingWriter.replaceIfUnchanged(
        primary.entry.id,
        originalText,
        changedText,
        origin,
      ),
      (error) => error === renameFailure,
    );
    await assertNoTempFiles(root);
    await assertLibraryEntries(openHandle(root, clock), [
      primary.entry,
      sibling.entry,
    ]);

    // Intervening change succeeds, then the writer's restore attempt fails.
    const appliedChange = await writer.replaceIfUnchanged(
      primary.entry.id,
      originalText,
      changedText,
      origin,
    );
    assert.equal(appliedChange.status, "stored");

    await assert.rejects(
      failingWriter.replaceIfUnchanged(
        primary.entry.id,
        changedText,
        originalText,
        origin,
      ),
      (error) => error === renameFailure,
    );
    await assertNoTempFiles(root);

    // Because restore failed, changedText is still current so the stale editor loses.
    assert.deepEqual(
      await editor.replaceIfUnchanged(
        primary.entry.id,
        originalText,
        editorText,
        origin,
      ),
      { status: "changed" },
    );
    await assertLibraryEntries(openHandle(root, clock), [
      appliedChange.entry,
      sibling.entry,
    ]);

    // Once restore actually succeeds, the open editor's original expectedText wins.
    const restored = await writer.replaceIfUnchanged(
      primary.entry.id,
      changedText,
      originalText,
      origin,
    );
    assert.equal(restored.status, "stored");

    const editorWins = await editor.replaceIfUnchanged(
      primary.entry.id,
      originalText,
      editorText,
      origin,
    );
    assert.equal(editorWins.status, "stored");
    assert.equal(editorWins.entry.origin, origin);
    assert.equal(editorWins.entry.text, editorText);

    await assertLibraryEntries(editor, [editorWins.entry, sibling.entry]);
    await assertLibraryEntries(openHandle(root, clock), [
      editorWins.entry,
      sibling.entry,
    ]);
    await assertNoTempFiles(root);
  });
}

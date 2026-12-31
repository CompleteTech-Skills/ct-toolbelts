import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "same-version-correction";
const OTHER_NAME = "same-version-unrelated";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const STORED_AT = "2026-12-30T12:00:00.000Z";

function savedText(fingerprint, name = NAME) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.2.3",
    'description: "Saved correction fixture"',
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a synthetic tool",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-checks",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function importedText(commit, name = NAME) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.2.3",
    'description: "Imported correction fixture"',
    "license: CC-BY-4.0",
    "tasks:",
    "  - review a synthetic skill",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: review-notes",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/review-notes",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

const readForOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function tempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "same-version-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const open = (root) =>
  openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date(STORED_AT),
  });

async function assertLibraryState(handle, expected) {
  const listing = await handle.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, expected.length);
  for (const value of expected) {
    const found = await handle.get(value.id);
    assert.deepEqual(found, value);
    assert.ok(listing.entries.some((entry) => entry.id === value.id));
    assert.equal(found.text, value.text);
    assert.equal(found.origin, value.origin);
    assert.equal(found.version, "1.2.3");
  }
}

for (const scenario of [
  {
    label: "saved nested tool fingerprint",
    origin: "saved",
    initialText: savedText(FINGERPRINT_A),
    correctedText: savedText(FINGERPRINT_B),
  },
  {
    label: "imported skill commit",
    origin: "imported",
    initialText: importedText(COMMIT_A),
    correctedText: importedText(COMMIT_B),
  },
]) {
  test(`${scenario.label} correction at the same version survives a stale reader`, async (t) => {
    const changedValue = scenario.origin === "saved" ? FINGERPRINT_B : COMMIT_B;
    const originalValue =
      scenario.origin === "saved" ? FINGERPRINT_A : COMMIT_A;
    assert.equal(
      scenario.correctedText.replace(changedValue, originalValue),
      scenario.initialText,
    );
    const root = await tempRoot(t);
    const initialHandle = open(root);
    const otherOrigin = scenario.origin === "saved" ? "imported" : "saved";
    const otherInitialText =
      otherOrigin === "saved"
        ? savedText(FINGERPRINT_A, OTHER_NAME)
        : importedText(COMMIT_A, OTHER_NAME);
    const primary = await initialHandle.put(
      scenario.initialText,
      scenario.origin,
    );
    const unrelated = await initialHandle.put(otherInitialText, otherOrigin);
    assert.equal(primary.status, "stored");
    assert.equal(unrelated.status, "stored");
    assert.equal(primary.entry.version, "1.2.3");
    assert.equal(unrelated.entry.version, "1.2.3");
    assert.notEqual(primary.entry.id, unrelated.entry.id);

    // This handle retains the original bytes while another handle corrects one nested value.
    const staleReader = open(root);
    assert.equal(
      (await staleReader.get(primary.entry.id))?.text,
      scenario.initialText,
    );
    const correctingHandle = open(root);
    const corrected = await correctingHandle.replaceIfUnchanged(
      primary.entry.id,
      scenario.initialText,
      scenario.correctedText,
      scenario.origin,
    );
    assert.equal(corrected.status, "stored");
    assert.equal(corrected.entry.version, "1.2.3");
    assert.equal(corrected.entry.text, scenario.correctedText);
    assert.equal(corrected.entry.origin, scenario.origin);
    assert.deepEqual(
      await staleReader.replaceIfUnchanged(
        primary.entry.id,
        scenario.initialText,
        scenario.correctedText,
        scenario.origin,
      ),
      { status: "changed" },
    );

    // Reloading supplies the corrected expected text; a subsequent conditional replacement works.
    const reloaded = open(root);
    const current = await reloaded.get(primary.entry.id);
    assert.ok(current);
    assert.equal(current.text, scenario.correctedText);
    assert.equal(current.origin, scenario.origin);
    const retried = await reloaded.replaceIfUnchanged(
      primary.entry.id,
      current.text,
      scenario.correctedText,
      scenario.origin,
    );
    assert.equal(retried.status, "stored");
    assert.equal(retried.entry.version, "1.2.3");
    assert.equal(retried.entry.text, scenario.correctedText);
    assert.equal(retried.entry.origin, scenario.origin);

    const reopened = open(root);
    await assertLibraryState(reopened, [
      { ...retried.entry, text: scenario.correctedText },
      unrelated.entry,
    ]);
  });
}

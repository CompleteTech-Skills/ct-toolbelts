import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const NAME = "concurrent-correction-twin";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const STORED_AT = "2026-12-30T12:00:00.000Z";

function savedText(fingerprint, description) {
  return `${[
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.2.3",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "inspect a saved tool"',
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-checks",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ].join("\n")}\n`;
}

function importedText(commit, description) {
  return `${[
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.2.3",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "review an imported skill"',
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: review-notes",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/review-notes",
    `    commit: ${commit}`,
  ].join("\n")}\n`;
}

const initialText = {
  saved: savedText(FINGERPRINT_A, "Original saved copy."),
  imported: importedText(COMMIT_A, "Original imported copy."),
};
const correctedText = {
  saved: savedText(FINGERPRINT_B, "Corrected saved copy."),
  imported: importedText(COMMIT_B, "Corrected imported copy."),
};

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(
      join(await realpath(tmpdir()), "library-selection-correction-"),
    ),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function open(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(STORED_AT),
  });
}

async function assertSelection(reader, selected, expectedText, revised) {
  const result = await reconcileLibraryRevisionSelection(selected, reader);
  assert.equal(result.status, revised ? "revised" : "unchanged");
  assert.equal(result.entry.id, selected.id);
  assert.equal(result.entry.origin, selected.origin);
  assert.equal(result.entry.text, expectedText);
  assert.equal(result.entry.version, "1.2.3");
  assert.deepEqual(result.differences, {
    text: revised,
    version: false,
    origin: false,
  });
}

for (const order of [
  ["saved", "imported"],
  ["imported", "saved"],
]) {
  test(`keeps same-name same-version origin selections across ${order.join(" then ")} corrections`, async (t) => {
    const root = await makeRoot(t);
    const seed = open(root);
    const initial = {};
    for (const origin of ["saved", "imported"]) {
      const result = await seed.put(initialText[origin], origin);
      assert.equal(result.status, "stored");
      initial[origin] = result.entry;
    }
    assert.equal(initial.saved.name, initial.imported.name);
    assert.equal(initial.saved.version, initial.imported.version);
    assert.notEqual(initial.saved.id, initial.imported.id);

    // Both readers retain their own origin selection before either writer acts.
    const savedReader = open(root);
    const importedReader = open(root);
    const savedSelection = await savedReader.get(initial.saved.id);
    const importedSelection = await importedReader.get(initial.imported.id);
    assert.deepEqual(savedSelection, initial.saved);
    assert.deepEqual(importedSelection, initial.imported);

    const writers = { saved: open(root), imported: open(root) };
    for (let index = 0; index < order.length; index += 1) {
      const origin = order[index];
      const result = await writers[origin].replaceIfUnchanged(
        initial[origin].id,
        initialText[origin],
        correctedText[origin],
        origin,
      );
      assert.equal(result.status, "stored");
      assert.equal(result.entry.origin, origin);
      assert.equal(result.entry.name, NAME);
      assert.equal(result.entry.version, "1.2.3");
      assert.equal(result.entry.text, correctedText[origin]);
      assert.equal(result.entry.storedAt, STORED_AT);

      const expectedRevised = new Set(order.slice(0, index + 1));
      const reconcileReader = open(root);
      await assertSelection(
        reconcileReader,
        savedSelection,
        expectedRevised.has("saved") ? correctedText.saved : initialText.saved,
        expectedRevised.has("saved"),
      );
      await assertSelection(
        reconcileReader,
        importedSelection,
        expectedRevised.has("imported")
          ? correctedText.imported
          : initialText.imported,
        expectedRevised.has("imported"),
      );
    }

    const staleResult = await savedReader.replaceIfUnchanged(
      initial.saved.id,
      initialText.saved,
      savedText(
        FINGERPRINT_A,
        "Stale correction must not replace current text.",
      ),
      "saved",
    );
    assert.deepEqual(staleResult, { status: "changed" });

    const reopened = open(root);
    await assertSelection(reopened, savedSelection, correctedText.saved, true);
    await assertSelection(
      reopened,
      importedSelection,
      correctedText.imported,
      true,
    );
    const listing = await reopened.list();
    assert.deepEqual(listing.unreadable, []);
    assert.equal(listing.entries.length, 2);
    assert.deepEqual(
      Object.fromEntries(
        listing.entries.map((entry) => [entry.origin, entry.text]),
      ),
      correctedText,
    );
  });
}

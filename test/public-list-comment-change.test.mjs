import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const CHECK_SITE_YAML = [
  "format_version: 1",
  "name: check-site",
  "version: 1.0.0",
  "description: Check a public website before release.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - check website links",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: link-check",
  "    repo: github.com/example-org/public-skills",
  "    path: skills/link-check",
  '    commit: "0123456789abcdef0123456789abcdef01234567"',
  "",
].join("\n");

const CHECK_SITE_WITH_COMMENT = [
  "# Reviewer note: comment-only edit changes source digest.",
  ...CHECK_SITE_YAML.split("\n"),
].join("\n");

const FORMAT_NOTES_YAML = [
  "format_version: 1",
  "name: format-notes",
  "version: 2.1.0",
  "description: Format release notes into plain markdown.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - format release notes",
  "category: documents-and-files",
  "items:",
  "  - kind: skill",
  "    name: note-formatter",
  "    repo: github.com/example-org/public-skills",
  "    path: skills/note-formatter",
  '    commit: "fedcba9876543210fedcba9876543210fedcba98"',
  "",
].join("\n");

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function buildFrom(folder) {
  const files = await readBeltFolder(folder);
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result;
}

test("comment-only edit changes source digest without changing searchable metadata", async (t) => {
  const rawTemp = await mkdtemp(
    path.join(os.tmpdir(), "public-list-comment-change-"),
  );
  const root = await realpath(rawTemp);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const checkSitePath = path.join(beltsFolder, "check-site.yaml");
  const formatNotesPath = path.join(beltsFolder, "format-notes.yaml");

  await writeFile(checkSitePath, CHECK_SITE_YAML, "utf8");
  await writeFile(formatNotesPath, FORMAT_NOTES_YAML, "utf8");

  const original = await buildFrom(beltsFolder);
  const originalText = original.text;
  const originalEntries = parsePublicBeltList(originalText);
  const originalCheckSite = original.list.belts.find(
    (entry) => entry.file === "belts/check-site.yaml",
  );
  const originalFormatNotes = original.list.belts.find(
    (entry) => entry.file === "belts/format-notes.yaml",
  );

  assert.ok(originalCheckSite);
  assert.ok(originalFormatNotes);
  assert.equal(originalCheckSite.sha256, sha256(CHECK_SITE_YAML));
  assert.equal(originalFormatNotes.sha256, sha256(FORMAT_NOTES_YAML));
  assert.deepEqual(
    originalEntries.map((entry) => entry.id),
    [
      'belt:["public-list","belts/check-site.yaml"]',
      'belt:["public-list","belts/format-notes.yaml"]',
    ],
  );

  await t.test(
    "YAML comment edit marks list stale while searchable metadata stays equal",
    async () => {
      await writeFile(checkSitePath, CHECK_SITE_WITH_COMMENT, "utf8");

      const regenerated = await buildFrom(beltsFolder);
      assert.equal(isListCurrent(originalText, regenerated.text), false);
      assert.notEqual(regenerated.text, originalText);

      const editedCheckSite = regenerated.list.belts.find(
        (entry) => entry.file === "belts/check-site.yaml",
      );
      const untouchedFormatNotes = regenerated.list.belts.find(
        (entry) => entry.file === "belts/format-notes.yaml",
      );
      assert.ok(editedCheckSite);
      assert.ok(untouchedFormatNotes);

      assert.notEqual(editedCheckSite.sha256, originalCheckSite.sha256);
      assert.equal(editedCheckSite.sha256, sha256(CHECK_SITE_WITH_COMMENT));
      assert.deepEqual(editedCheckSite.belt, originalCheckSite.belt);
      assert.deepEqual(untouchedFormatNotes, originalFormatNotes);

      const regeneratedEntries = parsePublicBeltList(regenerated.text);
      assert.deepEqual(regeneratedEntries, originalEntries);
    },
  );

  await t.test(
    "CRLF-only conversion is normalized and keeps list current",
    async () => {
      await writeFile(
        checkSitePath,
        CHECK_SITE_YAML.replaceAll("\n", "\r\n"),
        "utf8",
      );

      const crlfBuilt = await buildFrom(beltsFolder);
      assert.equal(crlfBuilt.text, originalText);
      assert.equal(isListCurrent(originalText, crlfBuilt.text), true);
      assert.equal(
        isListCurrent(originalText.replaceAll("\n", "\r\n"), crlfBuilt.text),
        true,
      );
      assert.deepEqual(crlfBuilt.list, original.list);
      assert.deepEqual(parsePublicBeltList(crlfBuilt.text), originalEntries);
    },
  );

  await t.test(
    "restoring original bytes reproduces the exact original list output",
    async () => {
      await writeFile(checkSitePath, CHECK_SITE_YAML, "utf8");

      const restoredBytes = await readFile(checkSitePath, "utf8");
      assert.equal(restoredBytes, CHECK_SITE_YAML);

      const restored = await buildFrom(beltsFolder);
      assert.equal(restored.text, originalText);
      assert.equal(isListCurrent(originalText, restored.text), true);
      assert.deepEqual(restored.list, original.list);
      assert.deepEqual(parsePublicBeltList(restored.text), originalEntries);
    },
  );
});

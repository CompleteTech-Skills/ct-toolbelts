import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryReplacement } from "../packages/core/src/library-replacement-review.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const NAME = "same-origin-review";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FP = `sha256:${"a".repeat(64)}`;

function beltText({ serverOrigin, commit }) {
  return `${[
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.0.0",
    'description: "Synthetic same-name review fixture."',
    "license: CC-BY-4.0",
    "tasks:",
    "  - inspect a synthetic fixture",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: fixture-tools",
    `    url: ${serverOrigin}`,
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FP}`,
    "  - kind: skill",
    "    name: fixture-skill",
    "    repo: github.com/example-org/fixture-skills",
    "    path: skills/fixture-skill",
    `    commit: ${commit}`,
  ].join("\n")}\n`;
}

const INITIAL_TEXT = beltText({
  serverOrigin: "https://one.example.test/mcp",
  commit: COMMIT_A,
});
const COMMITTED_TEXT = beltText({
  serverOrigin: "https://two.example.test/mcp",
  commit: COMMIT_B,
});
const STALE_TEXT = beltText({
  serverOrigin: "https://stale.example.test/mcp",
  commit: COMMIT_A,
});

function open(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2027-01-01T12:00:00.000Z"),
  });
}

test("same-name saved and imported copies keep replacement reviews on their selected origins", async (t) => {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-origin-review-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const seeder = open(root);
  const savedResult = await seeder.put(INITIAL_TEXT, "saved");
  const importedResult = await seeder.put(INITIAL_TEXT, "imported");
  assert.equal(savedResult.status, "stored");
  assert.equal(importedResult.status, "stored");
  const initialSaved = savedResult.entry;
  const initialImported = importedResult.entry;
  assert.equal(initialSaved.name, initialImported.name);
  assert.equal(initialSaved.version, initialImported.version);
  assert.notEqual(initialSaved.id, initialImported.id);

  const savedReviewHandle = open(root);
  const importedReviewHandle = open(root);
  const savedWriter = open(root);
  const savedCommit = await savedWriter.replaceIfUnchanged(
    initialSaved.id,
    INITIAL_TEXT,
    COMMITTED_TEXT,
    "saved",
  );
  assert.equal(savedCommit.status, "stored");
  assert.equal(savedCommit.entry.origin, "saved");
  assert.equal(savedCommit.entry.version, "1.0.0");

  const staleWrite = await savedReviewHandle.replaceIfUnchanged(
    initialSaved.id,
    INITIAL_TEXT,
    STALE_TEXT,
    "saved",
  );
  assert.deepEqual(staleWrite, { status: "changed" });

  const listing = await open(root).list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, 2);
  const listedSaved = listing.entries.find(
    (entry) => entry.id === initialSaved.id,
  );
  const listedImported = listing.entries.find(
    (entry) => entry.id === initialImported.id,
  );
  assert.deepEqual(listedSaved, savedCommit.entry);
  assert.deepEqual(listedImported, initialImported);
  assert.ok(listing.entries.every((entry) => entry.text !== STALE_TEXT));

  const [savedSelection, importedSelection] = await Promise.all([
    reconcileLibraryRevisionSelection(initialSaved, savedReviewHandle),
    reconcileLibraryRevisionSelection(initialImported, importedReviewHandle),
  ]);
  assert.deepEqual(savedSelection, {
    status: "revised",
    entry: savedCommit.entry,
    differences: { text: true, version: false, origin: false },
  });
  assert.deepEqual(importedSelection, {
    status: "unchanged",
    entry: initialImported,
    differences: { text: false, version: false, origin: false },
  });

  const savedReview = reviewLibraryReplacement(
    initialSaved,
    COMMITTED_TEXT,
    "saved",
  );
  assert.equal(savedReview.status, "preview");
  assert.equal(savedReview.origin, "saved");
  assert.deepEqual(savedReview.changedServerOrigins, [
    {
      server: "fixture-tools",
      from: { kind: "url", value: "https://one.example.test/mcp" },
      to: { kind: "url", value: "https://two.example.test/mcp" },
      tools: ["inspect"],
    },
  ]);
  assert.deepEqual(savedReview.changedSkills, [
    {
      repo: "github.com/example-org/fixture-skills",
      path: "skills/fixture-skill",
      name: "fixture-skill",
      from: COMMIT_A,
      to: COMMIT_B,
    },
  ]);
  const importedReview = reviewLibraryReplacement(
    importedSelection.entry,
    importedSelection.entry.text,
    "imported",
  );
  assert.equal(importedReview.status, "preview");
  assert.equal(importedReview.origin, "imported");
  assert.equal(importedReview.formattingOnly, false);
  assert.deepEqual(importedReview.changedSkills, []);
  assert.deepEqual(importedReview.changedServerOrigins, []);

  const retry = await savedReviewHandle.replaceIfUnchanged(
    savedCommit.entry.id,
    savedCommit.entry.text,
    STALE_TEXT,
    "saved",
  );
  assert.equal(retry.status, "stored");
  assert.equal(retry.entry.text, STALE_TEXT);
  assert.equal(retry.entry.origin, "saved");

  const reopened = open(root);
  assert.deepEqual(await reopened.get(initialSaved.id), retry.entry);
  assert.deepEqual(await reopened.get(initialImported.id), initialImported);
  const finalListing = await reopened.list();
  assert.deepEqual(finalListing.unreadable, []);
  assert.deepEqual(
    finalListing.entries.find((entry) => entry.id === initialSaved.id),
    retry.entry,
  );
  assert.deepEqual(
    finalListing.entries.find((entry) => entry.id === initialImported.id),
    initialImported,
  );
});

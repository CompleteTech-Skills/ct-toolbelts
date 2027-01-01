import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "equivalent-document-race";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText(description, task) {
  return `${[
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: synthetic-inspector",
    "    repo: github.com/example-org/synthetic-skills",
    "    path: skills/synthetic-inspector",
    `    commit: ${COMMIT}`,
  ].join("\n")}\n`;
}

const readForOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function open(root) {
  return openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date("2027-01-01T12:00:00.000Z"),
  });
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-doc-race-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("a stale equivalent-document review cannot replace a same-version edit or cross origins", async (t) => {
  const root = await makeRoot(t);
  const setup = open(root);
  const savedYaml = beltText("Original belt text.", "inspect original belt");
  const importedYaml = beltText(
    "Independent imported copy.",
    "inspect imported copy",
  );
  const importedJson = JSON.stringify(
    readForOrigin(importedYaml, "imported").belt,
  );

  const saved = await setup.put(savedYaml, "saved");
  const imported = await setup.put(importedJson, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(saved.entry.name, imported.entry.name);
  assert.notEqual(saved.entry.id, imported.entry.id);

  // This handle represents a review that remains open with the original YAML.
  const reviewer = open(root);
  const writer = open(root);
  const equivalentJson = JSON.stringify(readForOrigin(savedYaml, "saved").belt);
  const representationChange = await writer.replaceIfUnchanged(
    saved.entry.id,
    savedYaml,
    equivalentJson,
    "saved",
  );
  assert.equal(representationChange.status, "stored");
  assert.equal(representationChange.entry.version, "1.0.0");
  assert.equal(representationChange.entry.text, equivalentJson);

  const substantiveYaml = beltText(
    "Edited content at the same version.",
    "inspect revised belt content",
  );
  const substantiveChange = await writer.replaceIfUnchanged(
    saved.entry.id,
    equivalentJson,
    substantiveYaml,
    "saved",
  );
  assert.equal(substantiveChange.status, "stored");
  assert.equal(substantiveChange.entry.version, "1.0.0");
  assert.equal(substantiveChange.entry.text, substantiveYaml);

  const staleReview = await reviewer.replaceIfUnchanged(
    saved.entry.id,
    savedYaml,
    beltText("Stale review content.", "inspect stale review"),
    "saved",
  );
  assert.deepEqual(staleReview, { status: "changed" });

  const crossOriginCopy = await reviewer.replaceIfUnchanged(
    imported.entry.id,
    importedJson,
    beltText("Cross-origin overwrite attempt.", "inspect wrong origin"),
    "saved",
  );
  assert.deepEqual(crossOriginCopy, { status: "changed" });

  const reopened = open(root);
  const listing = await reopened.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, 2);
  assert.deepEqual(await reopened.get(saved.entry.id), {
    ...substantiveChange.entry,
  });
  assert.deepEqual(await reopened.get(imported.entry.id), imported.entry);
  assert.equal((await reopened.get(saved.entry.id))?.origin, "saved");
  assert.equal((await reopened.get(saved.entry.id))?.text, substantiveYaml);
  assert.equal((await reopened.get(imported.entry.id))?.origin, "imported");
  assert.equal((await reopened.get(imported.entry.id))?.text, importedJson);
});

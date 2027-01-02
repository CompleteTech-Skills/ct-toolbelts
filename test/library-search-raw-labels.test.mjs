import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const SHARED_NAME = "shared-labels-belt";

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "lib-raw-labels-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeOpenLibrary(root) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });
}

function yamlBelt({
  name = SHARED_NAME,
  version = "1.0.0",
  description = "Label discovery fixture",
  tasks,
  category,
  localToolOnly = false,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
  ];
  if (category !== undefined) {
    lines.push(`category: ${JSON.stringify(category)}`);
  }
  if (tasks !== undefined) {
    lines.push("tasks:");
    for (const task of tasks) {
      lines.push(`  - ${JSON.stringify(task)}`);
    }
  }
  lines.push("items:");
  if (localToolOnly) {
    lines.push(
      "  - kind: tool",
      "    server: local-tools",
      "    tools:",
      "      - name: run_check",
      `        fingerprint: ${FINGERPRINT}`,
    );
  } else {
    lines.push(
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: ${COMMIT}`,
    );
  }
  return `${lines.join(eol)}${eol}`;
}

test("same-named saved and imported belts stay discoverable by raw labels across reopen and replacement", async (t) => {
  const root = await createTempRoot(t);
  const handleA = makeOpenLibrary(root);
  const handleB = makeOpenLibrary(root);

  const savedText = yamlBelt({
    version: "1.0.0",
    category: "ops-custom",
    tasks: ["triage", "ci-check run", "Review pull requests"],
    localToolOnly: true,
    eol: "\r\n",
  });
  const importedText = yamlBelt({
    version: "1.0.0",
    category: "testing-and-quality",
    tasks: ["shipit", "C++ build artifacts", "check links"],
  });

  const saved = await handleA.put(savedText, "saved");
  const imported = await handleB.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);

  const badNeighbor = `${"f".repeat(64)}.json`;
  await writeFile(join(root, badNeighbor), "{unreadable");

  const filesBefore = (await readdir(root)).sort();
  const reopened = makeOpenLibrary(root);
  const snapshot = await readLibrarySearchSnapshot(reopened);

  // Reading does not mutate the library directory.
  assert.deepEqual((await readdir(root)).sort(), filesBefore);
  assert.deepEqual(snapshot.unreadable, [
    { kind: "library", name: badNeighbor },
  ]);
  assert.equal(snapshot.candidates.length, 2);

  const byOrigin = new Map(snapshot.candidates.map((c) => [c.source, c.entry]));
  const savedEntry = byOrigin.get("saved");
  const importedEntry = byOrigin.get("imported");
  assert.ok(savedEntry);
  assert.ok(importedEntry);

  assert.equal(savedEntry.private, true);
  assert.equal(savedEntry.mayBeSaved, false);
  assert.equal(importedEntry.private, true);
  assert.equal(importedEntry.mayBeSaved, false);

  // Only valid structured tasks and recognized categories are marked stated.
  assert.deepEqual(savedEntry.tasks, {
    value: [{ verb: "review", object: "pull requests" }],
    origin: "stated",
  });
  assert.deepEqual(savedEntry.sourceTags, ["triage", "ci-check run"]);
  assert.equal("category" in savedEntry, false);
  assert.deepEqual(savedEntry.sourceCategories, ["ops-custom"]);

  assert.deepEqual(importedEntry.tasks, {
    value: [{ verb: "check", object: "links" }],
    origin: "stated",
  });
  assert.deepEqual(importedEntry.sourceTags, ["shipit", "C++ build artifacts"]);
  assert.deepEqual(importedEntry.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.deepEqual(importedEntry.sourceCategories, ["testing-and-quality"]);

  const entries = snapshot.candidates.map((c) => c.entry);
  assert.deepEqual(
    searchIndex(entries, { text: "triage" }).hits.map((h) => h.id),
    [saved.entry.id],
  );
  assert.deepEqual(
    searchIndex(entries, { text: "ops-custom" }).hits.map((h) => h.id),
    [saved.entry.id],
  );
  assert.deepEqual(
    searchIndex(entries, { text: "shipit" }).hits.map((h) => h.id),
    [imported.entry.id],
  );
  assert.deepEqual(
    searchIndex(entries, { text: "testing-and-quality" }).hits.map((h) => h.id),
    [imported.entry.id],
  );

  // Replace only the saved copy and reopen again.
  const replacedSavedText = yamlBelt({
    version: "1.1.0",
    category: "release-desk",
    tasks: ["postmortem", "check deployments"],
    localToolOnly: true,
  });
  const replaced = await handleB.replaceIfUnchanged(
    saved.entry.id,
    savedText,
    replacedSavedText,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const reopenedAgain = makeOpenLibrary(root);
  const nextSnapshot = await readLibrarySearchSnapshot(reopenedAgain);
  assert.deepEqual(nextSnapshot.unreadable, [
    { kind: "library", name: badNeighbor },
  ]);
  const nextEntries = nextSnapshot.candidates.map((c) => c.entry);
  const nextByOrigin = new Map(
    nextSnapshot.candidates.map((c) => [c.source, c.entry]),
  );

  // Old terms for saved are gone; new terms find only saved.
  assert.deepEqual(searchIndex(nextEntries, { text: "triage" }).hits, []);
  assert.deepEqual(searchIndex(nextEntries, { text: "ops-custom" }).hits, []);
  assert.deepEqual(
    searchIndex(nextEntries, { text: "postmortem" }).hits.map((h) => h.id),
    [saved.entry.id],
  );
  assert.deepEqual(
    searchIndex(nextEntries, { text: "release-desk" }).hits.map((h) => h.id),
    [saved.entry.id],
  );

  // Imported copy is unchanged.
  assert.deepEqual(
    searchIndex(nextEntries, { text: "shipit" }).hits.map((h) => h.id),
    [imported.entry.id],
  );
  assert.deepEqual(
    nextByOrigin.get("imported").sourceTags,
    importedEntry.sourceTags,
  );
  assert.deepEqual(
    nextByOrigin.get("imported").sourceCategories,
    importedEntry.sourceCategories,
  );
  assert.equal(nextByOrigin.get("saved").private, true);
  assert.equal(nextByOrigin.get("saved").mayBeSaved, false);
  assert.equal(nextByOrigin.get("imported").private, true);
  assert.equal(nextByOrigin.get("imported").mayBeSaved, false);
});

test("omits blank labels and non-representable values without dropping usable belts or inventing a category", async (t) => {
  const root = await createTempRoot(t);
  const lib = makeOpenLibrary(root);

  const blankLabelsText = yamlBelt({
    name: "blank-labels",
    category: "   ",
    tasks: ["   ", "solo"],
  });
  const stored = await lib.put(blankLabelsText, "saved");
  assert.equal(stored.status, "stored");

  const snapshot = await readLibrarySearchSnapshot(lib);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 1);

  const entry = snapshot.candidates[0].entry;
  assert.equal("category" in entry, false);
  assert.equal("sourceCategories" in entry, false);
  assert.equal("tasks" in entry, false);
  assert.deepEqual(entry.sourceTags, ["solo"]);
  assert.equal(entry.private, true);
  assert.equal(entry.mayBeSaved, false);

  assert.deepEqual(
    searchIndex([entry], { text: "solo" }).hits.map((h) => h.id),
    [stored.entry.id],
  );

  // Stub library with a non-canonical category and over-limit label count.
  const manyRawTasks = Array.from({ length: 20 }, (_, i) => `label-${i}`);
  const paddedCategoryText = yamlBelt({
    name: "padded-category",
    category: " testing-and-quality ",
    tasks: manyRawTasks,
  });
  const stub = {
    async list() {
      return {
        unreadable: [],
        entries: [
          {
            id: "a".repeat(64),
            origin: "imported",
            storedAt: "2026-06-01T12:00:00.000Z",
            name: "padded-category",
            version: "1.0.0",
            text: paddedCategoryText,
          },
        ],
      };
    },
  };

  const stubSnapshot = await readLibrarySearchSnapshot(stub);
  assert.deepEqual(stubSnapshot.unreadable, []);
  assert.equal(stubSnapshot.candidates.length, 1);
  const paddedEntry = stubSnapshot.candidates[0].entry;
  assert.equal("category" in paddedEntry, false);
  assert.deepEqual(paddedEntry.sourceCategories, [" testing-and-quality "]);
  assert.equal(paddedEntry.sourceTags.length, 20);
  assert.equal(paddedEntry.private, true);
  assert.equal(paddedEntry.mayBeSaved, false);
});

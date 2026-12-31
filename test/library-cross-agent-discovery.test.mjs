import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeLibrary(root) {
  let tick = 0;
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(Date.UTC(2026, 5, 1, 12, 0, tick++)),
  });
}

function localBelt({ version, description, tasks }) {
  return [
    "format_version: 1",
    "name: shared-discovery-belt",
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "category: testing-and-quality",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: inspect_record",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

function importedBelt({ description, tasks }) {
  return [
    "format_version: 1",
    "name: portable-discovery-belt",
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "category: testing-and-quality",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    "    name: inspect_record",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/inspect-record",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function snapshotSummary(snapshot) {
  assert.deepEqual(snapshot.unreadable, []);
  return snapshot.candidates
    .map(({ source, entry }) => ({
      source,
      id: entry.id,
      name: entry.name,
      version: entry.version,
      description: entry.description,
      category: entry.category,
      tasks: entry.tasks,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

async function checkSearches(handles, root, expected) {
  const snapshots = [];
  for (const library of [...handles, makeLibrary(root)]) {
    const snapshot = await readLibrarySearchSnapshot(library);
    snapshots.push(snapshot);
    assert.deepEqual(snapshotSummary(snapshot), expected);

    const result = await searchBelts({
      needs: ["records"],
      local: async () => snapshot.candidates,
      publicBelts: async () => [],
    });
    assert.equal(result.next, expected.length ? "offer-belt" : "single-items");
    assert.deepEqual(
      result.matches.map(({ candidate }) => ({
        source: candidate.source,
        name: candidate.entry.name,
        version: candidate.entry.version,
      })),
      expected
        .filter(({ tasks }) =>
          tasks?.value.some(({ object }) => object.includes("records")),
        )
        .map(({ source, name, version }) => ({ source, name, version }))
        .sort((a, b) => {
          const rank = { saved: 0, imported: 1 };
          return rank[a.source] - rank[b.source];
        }),
    );
  }
  return snapshots;
}

test("four open callers discover sequential saves, imports, and updates", async (t) => {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "belt-cross-agent-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const callers = [
    makeLibrary(root),
    makeLibrary(root),
    makeLibrary(root),
    makeLibrary(root),
  ];
  const oldSnapshots = [];

  oldSnapshots.push(...(await checkSearches(callers, root, [])));

  const savedText = localBelt({
    version: "1.0.0",
    description: "Catalog records from a local tool.",
    tasks: ["catalog records", "validate local entries"],
  });
  const saved = await callers[1].put(savedText, "saved");
  assert.equal(saved.status, "stored");
  assert.equal(saved.entry.origin, "saved");
  const savedExpected = [
    {
      source: "saved",
      id: saved.entry.id,
      name: "shared-discovery-belt",
      version: "1.0.0",
      description: "Catalog records from a local tool.",
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [
          { verb: "catalog", object: "records" },
          { verb: "validate", object: "local entries" },
        ],
        origin: "stated",
      },
    },
  ];
  oldSnapshots.push(...(await checkSearches(callers, root, savedExpected)));

  const importedText = importedBelt({
    description: "Catalog records from a portable skill.",
    tasks: ["catalog records", "compare portable entries"],
  });
  const imported = await callers[3].put(importedText, "imported");
  assert.equal(imported.status, "stored");
  assert.equal(imported.entry.origin, "imported");
  const bothExpected = [
    ...savedExpected,
    {
      source: "imported",
      id: imported.entry.id,
      name: "portable-discovery-belt",
      version: "1.0.0",
      description: "Catalog records from a portable skill.",
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [
          { verb: "catalog", object: "records" },
          { verb: "compare", object: "portable entries" },
        ],
        origin: "stated",
      },
    },
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  oldSnapshots.push(...(await checkSearches(callers, root, bothExpected)));

  const updatedText = localBelt({
    version: "1.1.0",
    description: "Catalog and audit records from a local tool.",
    tasks: ["audit records", "validate updated entries"],
  });
  const updated = await callers[2].replaceIfUnchanged(
    saved.entry.id,
    savedText,
    updatedText,
    "saved",
  );
  assert.equal(updated.status, "stored");
  assert.equal(updated.entry.version, "1.1.0");
  assert.equal(updated.entry.origin, "saved");

  const updatedExpected = [
    {
      ...savedExpected[0],
      version: "1.1.0",
      description: "Catalog and audit records from a local tool.",
      tasks: {
        value: [
          { verb: "audit", object: "records" },
          { verb: "validate", object: "updated entries" },
        ],
        origin: "stated",
      },
    },
    bothExpected.find(({ source }) => source === "imported"),
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  oldSnapshots.push(...(await checkSearches(callers, root, updatedExpected)));

  // Search snapshots are values captured at read time, not live views.
  assert.deepEqual(snapshotSummary(oldSnapshots[0]), []);
  assert.deepEqual(snapshotSummary(oldSnapshots[5]), savedExpected);
  assert.deepEqual(snapshotSummary(oldSnapshots[10]), bothExpected);
  assert.deepEqual(snapshotSummary(oldSnapshots[15]), updatedExpected);

  for (const entry of [saved.entry, updated.entry, imported.entry]) {
    const document = readBelt(
      entry.text,
      entry.origin === "saved" ? "local" : "portable",
    );
    assert.equal(document.ok, true);
    assert.equal("origin" in document.belt, false);
  }
  const updatedDocument = readBelt(updated.entry.text, "local");
  assert.equal(updatedDocument.ok, true);
  assert.equal(updatedDocument.belt.version, "1.1.0");
  assert.deepEqual(updatedDocument.belt.tasks, [
    "audit records",
    "validate updated entries",
  ]);
});

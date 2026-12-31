import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import {
  IMPORTED_BELTS_SCOPE,
  SAVED_BELTS_SCOPE,
  readPersonalBeltCandidates,
  refreshLibraryBeltIndex,
} from "../packages/core/src/library-belt-refresh.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText({ name, version, tasks }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function libraryOptions(root, extra = {}) {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...extra,
  };
}

function idsBySource(candidates) {
  return Object.fromEntries(
    ["saved", "imported"].map((source) => [
      source,
      candidates
        .filter((candidate) => candidate.source === source)
        .map((candidate) => candidate.entry.id)
        .sort(),
    ]),
  );
}

test("unreadable library entry preserves personal scopes and recovers search metadata", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const writer = openBeltLibrary(libraryOptions(root));
  const savedText = beltText({
    name: "saved-workflow",
    version: "1.0.0",
    tasks: ["review shared workflow", "audit saved records"],
  });
  const importedText = beltText({
    name: "imported-workflow",
    version: "1.0.0",
    tasks: ["review shared workflow"],
  });
  const neighbourText = beltText({
    name: "release-notes",
    version: "1.0.0",
    tasks: ["format release notes"],
  });
  const saved = await writer.put(savedText, "saved");
  const imported = await writer.put(importedText, "imported");
  const neighbour = await writer.put(neighbourText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(neighbour.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);

  const savedPath = resolve(root, `${saved.entry.id}.json`);
  let unreadable = false;
  const reader = openBeltLibrary(
    libraryOptions(root, {
      fs: {
        async readFile(path, encoding) {
          if (unreadable && resolve(path) === savedPath) {
            const error = new Error("synthetic unreadable library fixture");
            error.code = "EACCES";
            throw error;
          }
          return readFile(path, encoding);
        },
      },
    }),
  );
  const index = await openLocalIndex(
    nodeIndexFile(join(root, "index", "local-index.json")),
  );
  const initial = await refreshLibraryBeltIndex({ library: reader, index });
  assert.equal(initial.status, "refreshed");
  assert.deepEqual(idsBySource(readPersonalBeltCandidates(index)), {
    saved: [saved.entry.id],
    imported: [imported.entry.id, neighbour.entry.id].sort(),
  });

  const updatedSavedText = beltText({
    name: "saved-workflow",
    version: "2.0.0",
    tasks: ["inspect current workflow"],
  });
  const replaced = await writer.replaceIfUnchanged(
    saved.entry.id,
    savedText,
    updatedSavedText,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  unreadable = true;
  const snapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(snapshot.unreadable, [
    { kind: "library", name: `${saved.entry.id}.json` },
  ]);
  assert.deepEqual(idsBySource(snapshot.candidates), {
    saved: [],
    imported: [imported.entry.id, neighbour.entry.id].sort(),
  });

  const preserved = await refreshLibraryBeltIndex({ library: reader, index });
  assert.equal(preserved.status, "preserved");
  assert.deepEqual(preserved.unreadable, snapshot.unreadable);
  assert.deepEqual(idsBySource(readPersonalBeltCandidates(index)), {
    saved: [saved.entry.id],
    imported: [imported.entry.id, neighbour.entry.id].sort(),
  });
  assert.equal(index.get(saved.entry.id)?.version, "1.0.0");
  assert.equal(index.get(imported.entry.id)?.version, "1.0.0");
  assert.equal(index.get(neighbour.entry.id)?.version, "1.0.0");
  assert.equal(
    index.get(saved.entry.id)?.tasks.value[1]?.object,
    "saved records",
  );
  assert.equal(preserved.scopes.saved, SAVED_BELTS_SCOPE);
  assert.equal(preserved.scopes.imported, IMPORTED_BELTS_SCOPE);

  const duringFailure = await searchBelts({
    needs: ["review shared workflow", "format release notes"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(
    duringFailure.matches.map((match) => match.candidate.entry.id).sort(),
    [imported.entry.id, neighbour.entry.id].sort(),
  );
  const rejectedTaskSearch = await searchBelts({
    needs: ["inspect current workflow"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(rejectedTaskSearch.matches, []);

  unreadable = false;
  const recovered = await refreshLibraryBeltIndex({ library: reader, index });
  assert.equal(recovered.status, "refreshed");
  assert.deepEqual(recovered.unreadable, []);
  assert.deepEqual(idsBySource(readPersonalBeltCandidates(index)), {
    saved: [saved.entry.id],
    imported: [imported.entry.id, neighbour.entry.id].sort(),
  });
  assert.equal(index.get(saved.entry.id)?.version, "2.0.0");
  assert.deepEqual(
    index
      .get(saved.entry.id)
      ?.tasks.value.map((task) => `${task.verb} ${task.object}`),
    ["inspect current workflow"],
  );
  const recoveredSearch = await searchBelts({
    needs: ["inspect current workflow", "audit saved records"],
    local: async () => readPersonalBeltCandidates(index),
    publicBelts: async () => [],
  });
  assert.deepEqual(
    recoveredSearch.matches.map((match) => ({
      id: match.candidate.entry.id,
      matched: match.matched,
    })),
    [{ id: saved.entry.id, matched: ["inspect current workflow"] }],
  );
});

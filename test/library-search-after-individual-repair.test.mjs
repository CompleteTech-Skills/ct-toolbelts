import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText({ name, version, description, tasks }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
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

function readForOrigin(contents, origin) {
  return readBelt(contents, origin === "saved" ? "local" : "portable");
}

function assertCandidateMatchesEntry(candidate, entry) {
  assert.ok(candidate, `expected candidate for entry ${entry.id}`);
  const parsed = readForOrigin(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  assert.equal(candidate.source, entry.origin);
  assert.equal(candidate.entry.id, entry.id);
  assert.equal(candidate.entry.name, parsed.belt.name);
  assert.equal(candidate.entry.version, parsed.belt.version);
  assert.equal(candidate.entry.description, parsed.belt.description);
  assert.deepEqual(candidate.entry.sources, {
    value: [entry.origin],
    origin: "stated",
  });
  assert.equal(candidate.entry.tasks?.origin, "stated");
  assert.deepEqual(
    candidate.entry.tasks?.value.map((task) => `${task.verb} ${task.object}`),
    parsed.belt.tasks?.map((task) => task.trim().toLowerCase()),
  );
}

test("search recovers after an injected individual read failure and repair while sibling stays searchable", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-search-individual-repair-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  let time = new Date("2026-06-01T12:00:00.000Z");
  const writer = openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => time,
  });

  const sharedName = "shared-repair";
  const initialSavedText = beltText({
    name: sharedName,
    version: "1.0.0",
    description: "Initial saved copy",
    tasks: ["audit saved copy"],
  });
  const importedText = beltText({
    name: sharedName,
    version: "1.0.0",
    description: "Imported sibling copy",
    tasks: ["review imported sibling"],
  });

  const saved = await writer.put(initialSavedText, "saved");
  const imported = await writer.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);
  assert.equal(saved.entry.name, imported.entry.name);
  assert.equal(saved.entry.origin, "saved");
  assert.equal(imported.entry.origin, "imported");

  const savedPath = resolve(root, `${saved.entry.id}.json`);
  let failSavedRead = false;
  const reader = openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => time,
    fs: {
      async readFile(path, encoding) {
        if (failSavedRead && resolve(path) === savedPath) {
          throw new Error("injected read failure");
        }
        return readFile(path, encoding);
      },
    },
  });

  const initialSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(initialSnapshot.unreadable, []);
  assert.equal(initialSnapshot.candidates.length, 2);
  assertCandidateMatchesEntry(
    initialSnapshot.candidates.find((c) => c.entry.id === saved.entry.id),
    saved.entry,
  );
  assertCandidateMatchesEntry(
    initialSnapshot.candidates.find((c) => c.entry.id === imported.entry.id),
    imported.entry,
  );

  const initialSearch = await searchBelts({
    needs: ["audit saved copy", "review imported sibling"],
    local: async () => initialSnapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(
    initialSearch.matches.map((match) => ({
      id: match.candidate.entry.id,
      source: match.candidate.source,
      matched: match.matched,
    })),
    [
      {
        id: saved.entry.id,
        source: "saved",
        matched: ["audit saved copy"],
      },
      {
        id: imported.entry.id,
        source: "imported",
        matched: ["review imported sibling"],
      },
    ],
  );

  const selected = (await reader.list()).entries.find(
    (entry) => entry.id === saved.entry.id,
  );
  assert.deepEqual(selected, saved.entry);

  // Inject read failure for the selected saved entry between searches.
  failSavedRead = true;
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "read-failed",
  });

  const duringFailureSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(duringFailureSnapshot.unreadable, [
    { kind: "library", name: `${saved.entry.id}.json` },
  ]);
  assert.equal(duringFailureSnapshot.candidates.length, 1);
  assertCandidateMatchesEntry(
    duringFailureSnapshot.candidates[0],
    imported.entry,
  );

  const duringFailureSearch = await searchBelts({
    needs: ["audit saved copy", "review imported sibling"],
    local: async () => duringFailureSnapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(
    duringFailureSearch.matches.map((match) => ({
      id: match.candidate.entry.id,
      source: match.candidate.source,
      matched: match.matched,
    })),
    [
      {
        id: imported.entry.id,
        source: "imported",
        matched: ["review imported sibling"],
      },
    ],
  );

  // Restore the exact saved entry with changed text at the same version.
  failSavedRead = false;
  time = new Date("2026-06-01T13:00:00.000Z");
  const sameVersionText = beltText({
    name: sharedName,
    version: "1.0.0",
    description: "Recovered saved copy at same version",
    tasks: ["verify repaired saved copy"],
  });
  const sameVersionRestored = await writer.put(sameVersionText, "saved", {
    replace: true,
  });
  assert.equal(sameVersionRestored.status, "stored");
  assert.equal(sameVersionRestored.entry.id, saved.entry.id);
  assert.equal(sameVersionRestored.entry.origin, "saved");
  assert.equal(sameVersionRestored.entry.version, "1.0.0");

  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "different-text",
    entry: sameVersionRestored.entry,
  });

  const sameVersionSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(sameVersionSnapshot.unreadable, []);
  assert.equal(sameVersionSnapshot.candidates.length, 2);
  assertCandidateMatchesEntry(
    sameVersionSnapshot.candidates.find((c) => c.entry.id === saved.entry.id),
    sameVersionRestored.entry,
  );
  assertCandidateMatchesEntry(
    sameVersionSnapshot.candidates.find(
      (c) => c.entry.id === imported.entry.id,
    ),
    imported.entry,
  );

  const sameVersionSearch = await searchBelts({
    needs: [
      "audit saved copy",
      "verify repaired saved copy",
      "review imported sibling",
    ],
    local: async () => sameVersionSnapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(
    sameVersionSearch.matches.map((match) => ({
      id: match.candidate.entry.id,
      source: match.candidate.source,
      matched: match.matched,
    })),
    [
      {
        id: saved.entry.id,
        source: "saved",
        matched: ["verify repaired saved copy"],
      },
      {
        id: imported.entry.id,
        source: "imported",
        matched: ["review imported sibling"],
      },
    ],
  );

  // Restore the exact saved entry with changed text at a bumped version.
  time = new Date("2026-06-01T14:00:00.000Z");
  const bumpedVersionText = beltText({
    name: sharedName,
    version: "1.1.0",
    description: "Recovered saved copy at bumped version",
    tasks: ["inspect bumped saved copy"],
  });
  const bumpedRestored = await writer.put(bumpedVersionText, "saved", {
    replace: true,
  });
  assert.equal(bumpedRestored.status, "stored");
  assert.equal(bumpedRestored.entry.id, saved.entry.id);
  assert.equal(bumpedRestored.entry.origin, "saved");
  assert.equal(bumpedRestored.entry.version, "1.1.0");

  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "new-version",
    entry: bumpedRestored.entry,
  });

  const bumpedSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(bumpedSnapshot.unreadable, []);
  assert.equal(bumpedSnapshot.candidates.length, 2);
  assertCandidateMatchesEntry(
    bumpedSnapshot.candidates.find((c) => c.entry.id === saved.entry.id),
    bumpedRestored.entry,
  );
  assertCandidateMatchesEntry(
    bumpedSnapshot.candidates.find((c) => c.entry.id === imported.entry.id),
    imported.entry,
  );

  const bumpedSearch = await searchBelts({
    needs: [
      "verify repaired saved copy",
      "inspect bumped saved copy",
      "review imported sibling",
    ],
    local: async () => bumpedSnapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(
    bumpedSearch.matches.map((match) => ({
      id: match.candidate.entry.id,
      source: match.candidate.source,
      matched: match.matched,
    })),
    [
      {
        id: saved.entry.id,
        source: "saved",
        matched: ["inspect bumped saved copy"],
      },
      {
        id: imported.entry.id,
        source: "imported",
        matched: ["review imported sibling"],
      },
    ],
  );

  // Confirm an unreadable file on disk stays distinguishable from a missing entry.
  await writeFile(savedPath, "{ truncated");
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "read-failed",
  });
  const corruptSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(corruptSnapshot.unreadable, [
    { kind: "library", name: `${saved.entry.id}.json` },
  ]);
  assert.equal(corruptSnapshot.candidates.length, 1);
  assertCandidateMatchesEntry(corruptSnapshot.candidates[0], imported.entry);

  const corruptSearch = await searchBelts({
    needs: ["inspect bumped saved copy", "review imported sibling"],
    local: async () => corruptSnapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(
    corruptSearch.matches.map((match) => ({
      id: match.candidate.entry.id,
      source: match.candidate.source,
      matched: match.matched,
    })),
    [
      {
        id: imported.entry.id,
        source: "imported",
        matched: ["review imported sibling"],
      },
    ],
  );

  // Removing the file yields "missing" (not "read-failed") and empty unreadable list.
  await rm(savedPath);
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "missing",
  });
  const missingSnapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(missingSnapshot.unreadable, []);
  assert.equal(missingSnapshot.candidates.length, 1);
  assertCandidateMatchesEntry(missingSnapshot.candidates[0], imported.entry);

  const missingSearch = await searchBelts({
    needs: ["inspect bumped saved copy", "review imported sibling"],
    local: async () => missingSnapshot.candidates,
    publicBelts: async () => [],
  });
  assert.deepEqual(
    missingSearch.matches.map((match) => ({
      id: match.candidate.entry.id,
      source: match.candidate.source,
      matched: match.matched,
    })),
    [
      {
        id: imported.entry.id,
        source: "imported",
        matched: ["review imported sibling"],
      },
    ],
  );
});

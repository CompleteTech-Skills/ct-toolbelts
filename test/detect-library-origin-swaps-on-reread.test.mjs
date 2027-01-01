import assert from "node:assert/strict";
import test from "node:test";
import { compareLibraryOriginRevisionMatrix } from "../packages/core/src/library-origin-revision-matrix.ts";

const repository = "github.com/example/skills";
const commit = "a".repeat(40);

function record(id, origin, name, skills) {
  const version = "1.2.3";
  return {
    id: id.repeat(64),
    origin,
    name,
    version,
    storedAt: "2026-12-30T12:00:00.000Z",
    text: JSON.stringify({
      format_version: 1,
      name,
      version,
      items: skills.map((skill) => ({
        kind: "skill",
        name: skill,
        repo: repository,
        path: `skills/${skill}`,
        commit,
      })),
    }),
  };
}

const saved = record("d", "saved", "twins", ["shared", "audit"]);
const imported = { ...saved, id: "a".repeat(64), origin: "imported" };
const dropped = record("c", "saved", "alpha", ["shared"]);
const independent = record("b", "imported", "other", ["format"]);
const originals = [saved, dropped, imported, independent];
const ids = originals.map((entry) => entry.id);

function delayedLibrary(pauseAt) {
  const entries = originals.map(({ text, ...metadata }) => metadata);
  const records = new Map(originals.map((entry) => [entry.id, entry]));
  const reads = [];
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  return {
    entries,
    records,
    reads,
    paused: paused.promise,
    resume: resume.resolve,
    swapListedCopies() {
      const [first, , second] = entries;
      const original = { ...first };
      Object.assign(first, second);
      Object.assign(second, original);
    },
    async listDetailed() {
      return { entries, unreadable: [], rejected: [] };
    },
    async get(id) {
      reads.push(id);
      if (reads.length === pauseAt) {
        paused.resolve();
        await resume.promise;
      }
      const entry = records.get(id);
      return entry && { ...entry };
    },
  };
}

function occurrence(entry, skillName, itemPosition = 0) {
  return {
    entryId: entry.id,
    origin: entry.origin,
    beltName: entry.name,
    beltVersion: entry.version,
    itemPosition,
    skillName,
  };
}

function expected(changed = []) {
  const provisional = changed.length > 0;
  const revision = { repository, commit, provisional };
  return {
    provisional,
    problems: changed.map(({ id, origin }) => ({
      file: `${id}.json`,
      entryId: id,
      origin,
      reason: "changed-during-read",
    })),
    revisions: [
      {
        ...revision,
        folder: "skills/audit",
        status: "both",
        saved: [occurrence(saved, "audit", 1)],
        imported: [occurrence(imported, "audit", 1)],
      },
      {
        ...revision,
        folder: "skills/format",
        status: "imported-only",
        saved: [],
        imported: [occurrence(independent, "format")],
      },
      {
        ...revision,
        folder: "skills/shared",
        status: "both",
        saved: [occurrence(dropped, "shared"), occurrence(saved, "shared")],
        imported: [occurrence(imported, "shared")],
      },
    ],
  };
}

test("stable reads keep the whole selection when the first get reuses listing objects", async () => {
  const library = delayedLibrary(1);
  const pending = compareLibraryOriginRevisionMatrix(library);
  await library.paused;
  const [first, next, otherCopy] = library.entries;
  Object.assign(first, otherCopy);
  Object.assign(next, { name: "renamed", version: "2.0.0" });
  library.resume();

  const result = await pending;
  assert.deepEqual(library.reads, [...ids, ...ids]);
  assert.deepEqual(result, expected());
});

test("swapped and missing copies keep their original files and occurrences through repair", async () => {
  const library = delayedLibrary(ids.length + 1);
  const pending = compareLibraryOriginRevisionMatrix(library);
  await library.paused;
  library.swapListedCopies();
  library.records.set(saved.id, imported);
  library.records.set(imported.id, saved);
  library.records.delete(dropped.id);
  library.resume();

  const interrupted = await pending;
  assert.deepEqual(library.reads, [...ids, ...ids]);
  assert.deepEqual(interrupted, expected([imported, dropped, saved]));

  library.swapListedCopies();
  for (const entry of originals) library.records.set(entry.id, entry);
  const repaired = await compareLibraryOriginRevisionMatrix(library);
  assert.deepEqual(library.reads.slice(2 * ids.length), [...ids, ...ids]);
  assert.deepEqual(repaired, expected());
  assert.deepEqual(interrupted, expected([imported, dropped, saved]));
});

for (const field of ["id", "origin"]) {
  test(`a different ${field} alone invalidates an otherwise identical reread`, async () => {
    const library = delayedLibrary(ids.length + 1);
    const pending = compareLibraryOriginRevisionMatrix(library);
    await library.paused;
    library.records.set(saved.id, { ...saved, [field]: imported[field] });
    library.resume();

    assert.deepEqual(await pending, expected([saved]));
  });
}

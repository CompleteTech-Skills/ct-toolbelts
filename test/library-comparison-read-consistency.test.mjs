import test from "node:test";
import assert from "node:assert/strict";
import { readConsistentLibraryComparison } from "../packages/picker/src/library-comparison-read-consistency.ts";

const commit = "a".repeat(40);
function serialized(origin, description = "Fixture belt") {
  const belt = {
    format_version: 1,
    name: "fixture",
    version: "1.0.0",
    description,
    items: [
      {
        kind: "skill",
        name: "fixture-skill",
        repo: "github.com/example/skills",
        path: "fixture",
        commit,
      },
    ],
  };
  return {
    id: origin === "saved" ? "saved-id" : "imported-id",
    origin,
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-31T00:00:00.000Z",
    text: `${JSON.stringify(belt, null, 2)}\n`,
  };
}

function reader(saved, imported, onGet = () => {}) {
  const calls = [];
  return {
    calls,
    async get(id) {
      calls.push(id);
      const result = id === "saved-id" ? saved.current : imported.current;
      await onGet(id, calls.length);
      return result;
    },
  };
}

test("rechecks the exact selected records and retries a stable replacement", async () => {
  const saved = { current: serialized("saved", "Before") };
  const imported = { current: serialized("imported", "Imported") };
  const library = reader(saved, imported, (_id, count) => {
    if (count === 2) saved.current = serialized("saved", "Replacement");
  });

  const result = await readConsistentLibraryComparison(
    library,
    "saved-id",
    "imported-id",
  );

  assert.equal(result.status, "ready");
  assert.equal(result.saved.text, saved.current.text);
  assert.equal(result.imported.text, imported.current.text);
  assert.equal(result.saved.origin, "saved");
  assert.equal(result.imported.origin, "imported");
  assert.equal(library.calls.length, 8);
});

test("same-version text edits count as replacement and are retried", async () => {
  const saved = { current: serialized("saved", "Before") };
  const imported = { current: serialized("imported") };
  const library = reader(saved, imported, (_id, count) => {
    if (count === 2)
      saved.current = serialized("saved", "Edited at same version");
  });

  const result = await readConsistentLibraryComparison(
    library,
    "saved-id",
    "imported-id",
  );

  assert.equal(result.status, "ready");
  assert.equal(result.saved.version, "1.0.0");
  assert.match(result.saved.text, /Edited at same version/);
});

test("reports disappearance during recheck as a refresh state", async () => {
  const saved = { current: serialized("saved") };
  const imported = { current: serialized("imported") };
  const library = reader(saved, imported, (_id, count) => {
    if (count === 3) imported.current = undefined;
  });

  const result = await readConsistentLibraryComparison(
    library,
    "saved-id",
    "imported-id",
  );

  assert.deepEqual(result, {
    status: "refresh",
    reason: "disappeared",
    side: "imported",
  });
});

test("reports unreadable serialized text without presenting a comparison", async () => {
  const saved = { current: serialized("saved") };
  const imported = {
    current: { ...serialized("imported"), text: "not a belt" },
  };
  const library = reader(saved, imported);

  const result = await readConsistentLibraryComparison(
    library,
    "saved-id",
    "imported-id",
  );

  assert.deepEqual(result, {
    status: "refresh",
    reason: "unreadable",
    side: "imported",
  });
});

test("reports repeated replacement after the bounded retry", async () => {
  const saved = { current: serialized("saved", "Initial") };
  const imported = { current: serialized("imported") };
  let edits = 0;
  const library = reader(saved, imported, (id, count) => {
    if (id === "imported-id" && (count === 2 || count === 6)) {
      edits += 1;
      saved.current = serialized("saved", `Edit ${edits}`);
    }
  });

  const result = await readConsistentLibraryComparison(
    library,
    "saved-id",
    "imported-id",
  );

  assert.deepEqual(result, {
    status: "refresh",
    reason: "replaced",
    side: "saved",
  });
});

test("attributes rejected reads to the correct record in both passes", async () => {
  for (const failingId of ["saved-id", "imported-id"]) {
    for (const failureRead of [1, 2]) {
      const reads = new Map();
      const library = {
        async get(id) {
          const count = (reads.get(id) ?? 0) + 1;
          reads.set(id, count);
          if (id === failingId && count === failureRead) {
            throw new Error("synthetic I/O failure");
          }
          return serialized(id === "saved-id" ? "saved" : "imported");
        },
      };

      const result = await readConsistentLibraryComparison(
        library,
        "saved-id",
        "imported-id",
      );

      assert.deepEqual(result, {
        status: "refresh",
        reason: "unreadable",
        side: failingId === "saved-id" ? "saved" : "imported",
      });
    }
  }
});

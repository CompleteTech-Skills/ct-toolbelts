import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibrarySelectionBatch } from "../packages/core/src/library-selection-batch-review.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function belt(name, version = "1.0.0") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

async function fixture(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });
  return { root, library };
}

test("reviews ordered duplicate selections against one snapshot with no writes", async (t) => {
  const first = await fixture(t, "batch-review-first-");
  const saved = await first.library.put(belt("shared"), "saved");
  const imported = await first.library.put(belt("shared"), "imported");
  const changed = await first.library.put(belt("changed", "1.0.0"), "saved");
  const missing = await first.library.put(belt("missing"), "saved");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(changed.status, "stored");
  assert.equal(missing.status, "stored");
  const absentSameName = { ...saved.entry, id: "absent-selection" };
  const selected = [
    saved.entry,
    changed.entry,
    missing.entry,
    absentSameName,
    saved.entry,
  ];
  const filesBefore = (await readdir(first.root)).sort();

  const firstReview = await reviewLibrarySelectionBatch(
    selected,
    first.library,
  );
  assert.deepEqual(firstReview, [
    {
      status: "unchanged",
      entry: saved.entry,
      differences: { text: false, version: false, origin: false },
    },
    {
      status: "unchanged",
      entry: changed.entry,
      differences: { text: false, version: false, origin: false },
    },
    {
      status: "unchanged",
      entry: missing.entry,
      differences: { text: false, version: false, origin: false },
    },
    { status: "alternative", alternative: saved.entry },
    {
      status: "unchanged",
      entry: saved.entry,
      differences: { text: false, version: false, origin: false },
    },
  ]);

  const secondHandle = openBeltLibrary({
    root: first.root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });
  const replaced = await secondHandle.replaceIfUnchanged(
    changed.entry.id,
    changed.entry.text,
    belt("changed", "2.0.0"),
    "saved",
  );
  assert.equal(replaced.status, "stored");
  let listCalls = 0;
  const snapshotReader = {
    async list() {
      listCalls += 1;
      assert.equal(listCalls, 1);
      const listing = await first.library.list();
      return {
        ...listing,
        entries: [...listing.entries].sort((a, b) =>
          a.origin === "imported" ? -1 : b.origin === "imported" ? 1 : 0,
        ),
      };
    },
  };
  const secondReview = await reviewLibrarySelectionBatch(
    selected,
    snapshotReader,
  );
  assert.equal(listCalls, 1);
  assert.deepEqual(secondReview, [
    {
      status: "unchanged",
      entry: saved.entry,
      differences: { text: false, version: false, origin: false },
    },
    {
      status: "revised",
      entry: replaced.entry,
      differences: { text: true, version: true, origin: false },
    },
    {
      status: "unchanged",
      entry: missing.entry,
      differences: { text: false, version: false, origin: false },
    },
    { status: "alternative", alternative: imported.entry },
    {
      status: "unchanged",
      entry: saved.entry,
      differences: { text: false, version: false, origin: false },
    },
  ]);
  assert.equal(secondReview[3].alternative.origin, "imported");
  assert.deepEqual((await readdir(first.root)).sort(), filesBefore);
});

test("uses one list read even when a reader changes its answer on later calls", async () => {
  const selected = {
    id: "one",
    origin: "saved",
    storedAt: "now",
    name: "same",
    version: "1",
    text: "old",
  };
  const current = { ...selected, text: "new", version: "2" };
  let listCalls = 0;
  const result = await reviewLibrarySelectionBatch([selected, selected], {
    async list() {
      listCalls += 1;
      return listCalls === 1
        ? { entries: [current], unreadable: [] }
        : { entries: [], unreadable: [] };
    },
  });
  assert.equal(listCalls, 1);
  assert.deepEqual(result, [
    {
      status: "revised",
      entry: current,
      differences: { text: true, version: true, origin: false },
    },
    {
      status: "revised",
      entry: current,
      differences: { text: true, version: true, origin: false },
    },
  ]);
});

test("reports a failed or incomplete listing consistently for every selection", async () => {
  const selected = [
    {
      id: "one",
      origin: "saved",
      storedAt: "now",
      name: "one",
      version: "1",
      text: "one",
    },
    {
      id: "two",
      origin: "imported",
      storedAt: "now",
      name: "two",
      version: "1",
      text: "two",
    },
  ];
  assert.deepEqual(
    await reviewLibrarySelectionBatch(selected, {
      async list() {
        throw new Error("offline");
      },
    }),
    selected.map(() => ({
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    })),
  );
  assert.deepEqual(
    await reviewLibrarySelectionBatch(selected, {
      async list() {
        return { entries: [], unreadable: ["damaged.json"] };
      },
    }),
    selected.map(() => ({
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: ["damaged.json"],
    })),
  );
});

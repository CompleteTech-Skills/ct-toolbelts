import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function text(name, version = "1.0.0", description = "A small belt") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "revision-selection-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });
  return { root, library };
}

test("reconciles same identity and reports text and version changes independently", async (t) => {
  const { root, library } = await fixture(t);
  const original = await library.put(text("sample", "1.0.0"), "saved");
  assert.equal(original.status, "stored");
  const filesBefore = (await readdir(root)).sort();

  assert.deepEqual(
    await reconcileLibraryRevisionSelection(original.entry, library),
    {
      status: "unchanged",
      entry: original.entry,
      differences: { text: false, version: false, origin: false },
    },
  );
  assert.deepEqual((await readdir(root)).sort(), filesBefore);

  const retainedVersionEdit = text("sample", "1.0.0", "Edited in place");
  const replaced = await library.replaceIfUnchanged(
    original.entry.id,
    original.entry.text,
    retainedVersionEdit,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(original.entry, library),
    {
      status: "revised",
      entry: replaced.entry,
      differences: { text: true, version: false, origin: false },
    },
  );

  const next = text("sample", "2.0.0", "Edited in place");
  const versioned = await library.replaceIfUnchanged(
    replaced.entry.id,
    retainedVersionEdit,
    next,
    "saved",
  );
  assert.equal(versioned.status, "stored");
  const result = await reconcileLibraryRevisionSelection(
    original.entry,
    library,
  );
  assert.equal(result.status, "revised");
  assert.deepEqual(result.differences, {
    text: true,
    version: true,
    origin: false,
  });
});

test("keeps same-name entries in distinct origins as alternatives, never substitutions", async (t) => {
  const { library } = await fixture(t);
  const saved = await library.put(text("shared"), "saved");
  const imported = await library.put(text("shared"), "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(saved.entry.text, imported.entry.text);
  assert.notEqual(saved.entry.id, imported.entry.id);

  const result = await reconcileLibraryRevisionSelection(saved.entry, {
    async list() {
      return { entries: [imported.entry], unreadable: [] };
    },
  });
  assert.deepEqual(result, {
    status: "alternative",
    alternative: imported.entry,
  });
});

test("reports origin changes independently on the selected stored identity", async () => {
  const selected = {
    id: "same-identity",
    origin: "saved",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: "sample",
    version: "1.0.0",
    text: "same text",
  };
  const current = { ...selected, origin: "imported" };
  const result = await reconcileLibraryRevisionSelection(selected, {
    async list() {
      return { entries: [current], unreadable: [] };
    },
  });
  assert.deepEqual(result, {
    status: "revised",
    entry: current,
    differences: { text: false, version: false, origin: true },
  });
});

test("distinguishes missing selections and exposes incomplete reads until recovery", async (t) => {
  const { library } = await fixture(t);
  const selected = await library.put(text("gone"), "saved");
  assert.equal(selected.status, "stored");
  const empty = {
    async list() {
      return { entries: [], unreadable: [] };
    },
  };
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(selected.entry, empty),
    {
      status: "missing",
    },
  );

  const unreadable = {
    async list() {
      return { entries: [], unreadable: ["damaged.json"] };
    },
  };
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(selected.entry, unreadable),
    {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: ["damaged.json"],
    },
  );

  let fail = true;
  const recovering = {
    async list() {
      if (fail) throw new Error("temporary read failure");
      return { entries: [selected.entry], unreadable: [] };
    },
  };
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(selected.entry, recovering),
    { status: "incomplete", reason: "read-failed", unreadable: [] },
  );
  fail = false;
  assert.equal(
    (await reconcileLibraryRevisionSelection(selected.entry, recovering))
      .status,
    "unchanged",
  );
});

test("reports unreadable records even when the selected entry exists", async (t) => {
  const { root, library } = await fixture(t);
  const selected = await library.put(text("sample"), "saved");
  assert.equal(selected.status, "stored");
  await writeFile(join(root, "damaged.json"), "not json");

  assert.deepEqual(
    await reconcileLibraryRevisionSelection(selected.entry, library),
    {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: ["damaged.json"],
    },
  );

  const changedSelection = { ...selected.entry, text: "previous text" };
  assert.deepEqual(
    await reconcileLibraryRevisionSelection(changedSelection, library),
    {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: ["damaged.json"],
    },
  );

  await rm(join(root, "damaged.json"));
  assert.equal(
    (await reconcileLibraryRevisionSelection(selected.entry, library)).status,
    "unchanged",
  );
  assert.equal(
    (await reconcileLibraryRevisionSelection(changedSelection, library)).status,
    "revised",
  );
});

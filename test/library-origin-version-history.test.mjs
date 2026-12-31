import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { createLibraryOriginVersionHistory } from "../packages/core/src/library-origin-version-history.ts";

const NAME = "shared-name";
const STAMP = "2026-12-30T12:00:00.000Z";
const beltText = (name, version, whitespace = "\n") =>
  JSON.stringify({ name, version }, null, whitespace === "\n" ? 0 : 2) +
  whitespace;
const read = (text) => {
  try {
    const belt = JSON.parse(text);
    return { ok: true, belt };
  } catch {
    return { ok: false, problems: ["invalid"] };
  }
};

async function tempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "origin-history-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read,
  now: () => new Date(STAMP),
  ...extra,
});

test("tracks same-named saved and imported entries by identity across formatting edits and interrupted reads", async (t) => {
  const root = await tempRoot(t);
  const saved = openBeltLibrary(options(root));
  const imported = openBeltLibrary(options(root));
  const savedText = beltText(NAME, "1.0.0");
  const importedText = beltText(NAME, "1.0.0", "\r\n");
  const savedEntry = (await saved.put(savedText, "saved")).entry;
  const importedEntry = (await imported.put(importedText, "imported")).entry;
  assert.notEqual(savedEntry.id, importedEntry.id);

  const history = createLibraryOriginVersionHistory();
  const baseline = await saved.list();
  assert.deepEqual(history.observe(baseline), {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });

  let failRead = true;
  const interruptedReader = openBeltLibrary(
    options(root, {
      fs: {
        async readFile(path, encoding) {
          if (failRead && path.endsWith(`${savedEntry.id}.json`)) {
            failRead = false;
            const error = new Error("temporary read failure");
            error.code = "EIO";
            throw error;
          }
          return (await import("node:fs/promises")).readFile(path, encoding);
        },
      },
    }),
  );
  const interrupted = await interruptedReader.list();
  assert.deepEqual(history.observe(interrupted), {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [savedEntry.id],
  });

  assert.equal((await saved.get(savedEntry.id))?.id, savedEntry.id);
  const restored = await saved.list();
  assert.deepEqual(history.observe(restored), {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });

  const formatted = beltText(NAME, "1.0.0", "\n\n");
  const replaced = await saved.replaceIfUnchanged(
    savedEntry.id,
    savedText,
    formatted,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  const afterFormatting = await imported.list();
  assert.deepEqual(history.observe(afterFormatting), {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [
      {
        id: savedEntry.id,
        origin: "saved",
        name: NAME,
        version: "1.0.0",
      },
    ],
    unresolved: [],
  });
  assert.equal(
    JSON.stringify(history.observe(afterFormatting)).includes(formatted),
    false,
  );
});

test("reports additions, removals, and per-origin version changes independently", async (t) => {
  const root = await tempRoot(t);
  const first = openBeltLibrary(options(root));
  const second = openBeltLibrary(options(root));
  const saved = (await first.put(beltText(NAME, "1.0.0"), "saved")).entry;
  const imported = (await first.put(beltText(NAME, "1.0.0"), "imported")).entry;
  const history = createLibraryOriginVersionHistory();
  history.observe(await first.list());

  await second.replaceIfUnchanged(
    saved.id,
    beltText(NAME, "1.0.0"),
    beltText(NAME, "2.0.0"),
    "saved",
  );
  const added = (await second.put(beltText("another", "3.0.0"), "imported"))
    .entry;
  const listing = await second.list();
  const result = history.observe(listing);
  assert.deepEqual(result.additions, [
    { id: added.id, origin: "imported", name: "another", version: "3.0.0" },
  ]);
  assert.deepEqual(result.removals, []);
  assert.deepEqual(result.versionChanges, [
    {
      id: saved.id,
      origin: "saved",
      name: NAME,
      fromVersion: "1.0.0",
      toVersion: "2.0.0",
    },
  ]);
  assert.deepEqual(result.textEdits, []);

  const afterRemoval = history.observe({
    entries: listing.entries.filter((entry) => entry.id !== imported.id),
    unreadable: [],
  });
  assert.deepEqual(afterRemoval.removals, [
    { id: imported.id, origin: "imported", name: NAME, version: "1.0.0" },
  ]);
});

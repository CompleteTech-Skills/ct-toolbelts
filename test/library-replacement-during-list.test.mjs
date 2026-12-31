import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const parse = (text) => {
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string")
      return { ok: true, belt };
  } catch {}
  return { ok: false, problems: ["invalid"] };
};

const belt = (name, version, detail) =>
  JSON.stringify({ name, version, detail });

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("list waits for same-name saved and imported replacements to finish", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-replacement-during-list-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    root,
    read: parse,
    now: () => new Date("2026-12-30T10:01:00.000Z"),
  };
  const setup = openBeltLibrary(options);
  const savedV1 = belt("shared-race-belt", "1.0.0", "saved v1");
  const importedV1 = belt("shared-race-belt", "1.0.0", "imported v1");
  const savedV2 = belt("shared-race-belt", "2.0.0", "saved v2");
  const importedV2 = belt("shared-race-belt", "2.0.0", "imported v2");
  const unrelatedText = belt("unrelated-race-belt", "1.0.0", "unrelated");
  const saved = await setup.put(savedV1, "saved");
  const imported = await setup.put(importedV1, "imported");
  const unrelated = await setup.put(unrelatedText, "saved");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(unrelated.status, "stored");

  const renames = [];
  const renamesStarted = deferred();
  const releaseRenames = deferred();
  const writer = openBeltLibrary({
    ...options,
    fs: {
      async rename(oldPath, newPath) {
        renames.push(newPath);
        if (renames.length === 2) renamesStarted.resolve();
        await releaseRenames.promise;
        await rename(oldPath, newPath);
      },
    },
  });
  const replacements = Promise.all([
    writer.put(savedV2, "saved", { replace: true }),
    writer.put(importedV2, "imported", { replace: true }),
  ]);
  await renamesStarted.promise;

  let listFinished = false;
  const unrelatedReadStarted = deferred();
  const listing = openBeltLibrary({
    ...options,
    fs: {
      async readFile(path, encoding) {
        if (path.endsWith(`${unrelated.entry.id}.json`))
          unrelatedReadStarted.resolve();
        return readFile(path, encoding);
      },
    },
  })
    .list()
    .then((result) => {
      listFinished = true;
      return result;
    });
  await unrelatedReadStarted.promise;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    listFinished,
    false,
    "after reading an unrelated record, list should wait for in-progress replaces",
  );

  releaseRenames.resolve();
  assert.deepEqual(
    (await replacements).map((result) => result.status),
    ["stored", "stored"],
  );
  const listed = await listing;
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 3);
  assert.deepEqual(
    listed.entries
      .map(({ origin, version, text }) => ({ origin, version, text }))
      .sort((a, b) => a.text.localeCompare(b.text)),
    [
      { origin: "imported", version: "2.0.0", text: importedV2 },
      { origin: "saved", version: "2.0.0", text: savedV2 },
      { origin: "saved", version: "1.0.0", text: unrelatedText },
    ].sort((a, b) => a.text.localeCompare(b.text)),
  );
});

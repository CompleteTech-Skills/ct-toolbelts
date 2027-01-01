import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewLibraryOriginRepair } from "../packages/core/src/library-origin-repair-preview.ts";

const STAMP = "2026-12-30T12:00:00.000Z";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText(name, version = "1.0.0") {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    "  - kind: skill",
    "    name: sample",
    "    repo: github.com/example/sample",
    "    path: skills/sample",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function options(root, fs = {}) {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(STAMP),
    fs,
  };
}

async function makeRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "origin-repair-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("preview separates same-name origins and unreadable known and new IDs", async (t) => {
  const root = await makeRoot(t);
  const writer = openBeltLibrary(options(root));
  const saved = (await writer.put(beltText("shared"), "saved")).entry;
  const imported = (await writer.put(beltText("shared"), "imported")).entry;
  const removed = (await writer.put(beltText("removed"), "saved")).entry;
  const baseline = await writer.listDetailed();
  assert.equal(baseline.entries.length, 3);

  const newEntry = (await writer.put(beltText("newly-broken"), "imported"))
    .entry;
  await unlink(resolve(root, `${removed.id}.json`));
  const failures = new Set([saved.id, newEntry.id]);
  const partialReader = openBeltLibrary(
    options(root, {
      async readFile(path, encoding) {
        const id = /([a-f0-9]{64})\.json$/.exec(path)?.[1];
        if (id && failures.has(id)) {
          const error = new Error("synthetic read failure");
          error.code = "EIO";
          throw error;
        }
        return readFile(path, encoding);
      },
    }),
  );
  const partial = await partialReader.listDetailed();
  const preview = previewLibraryOriginRepair(baseline, partial);

  assert.deepEqual(
    preview.confirmedReadable.map(({ id }) => id),
    [imported.id],
  );
  assert.deepEqual(
    preview.previouslyReadableNowProblem.map(({ entry, problem }) => ({
      id: entry.id,
      origin: entry.origin,
      problem,
    })),
    [{ id: saved.id, origin: "saved", problem: "unreadable" }],
  );
  assert.deepEqual(preview.newlyUnreadable, [
    { id: newEntry.id, origin: undefined, problem: "unreadable" },
  ]);
  assert.deepEqual(preview.absentFromCompletedListing, [
    {
      id: removed.id,
      origin: "saved",
      storedAt: STAMP,
      name: "removed",
      version: "1.0.0",
    },
  ]);
  assert.equal(JSON.stringify(preview).includes(saved.text), false);
});

test("corrected entries become current and failed directory reads do not imply removal", async (t) => {
  const root = await makeRoot(t);
  const writer = openBeltLibrary(options(root));
  const corrected = (await writer.put(beltText("corrected"), "saved")).entry;
  const removed = (await writer.put(beltText("removed"), "imported")).entry;
  const baseline = await writer.listDetailed();
  await unlink(resolve(root, `${removed.id}.json`));

  let failDirectory = true;
  const reader = openBeltLibrary(
    options(root, {
      async readdir(path) {
        if (failDirectory) {
          const error = new Error("synthetic directory read failure");
          error.code = "EIO";
          throw error;
        }
        return (await import("node:fs/promises")).readdir(path);
      },
      async readFile(path, encoding) {
        if (path.endsWith(`${corrected.id}.json`)) {
          const record = JSON.parse(await readFile(path, encoding));
          record.text = "invalid corrected text";
          await writeFile(path, JSON.stringify(record));
        }
        return readFile(path, encoding);
      },
    }),
  );
  await assert.rejects(
    reader.listDetailed(),
    /synthetic directory read failure/,
  );
  const noListing = previewLibraryOriginRepair(baseline, undefined);
  assert.equal(noListing.listingComplete, false);
  assert.deepEqual(noListing.absentFromCompletedListing, []);

  failDirectory = false;
  const invalid = await reader.listDetailed();
  const partial = previewLibraryOriginRepair(baseline, invalid);
  assert.deepEqual(
    partial.previouslyReadableNowProblem.map(({ entry }) => entry.id),
    [corrected.id],
  );
  assert.deepEqual(
    partial.absentFromCompletedListing.map(({ id }) => id),
    [removed.id],
  );

  await writeFile(
    resolve(root, `${corrected.id}.json`),
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: STAMP,
      text: beltText("corrected", "2.0.0"),
    }),
  );
  const fixed = previewLibraryOriginRepair(
    baseline,
    await writer.listDetailed(),
  );
  assert.deepEqual(fixed.confirmedReadable, [
    {
      id: corrected.id,
      origin: "saved",
      storedAt: STAMP,
      name: "corrected",
      version: "2.0.0",
    },
  ]);
});

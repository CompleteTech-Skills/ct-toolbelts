import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function text(name, version, description = "A small belt") {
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

test("reconciles a selected identity with an individual read from another handle", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-individual-read-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  let time = new Date("2026-06-01T12:00:00.000Z");
  const makeHandle = (fs) =>
    openBeltLibrary({
      root,
      read: (contents, origin) =>
        readBelt(contents, origin === "saved" ? "local" : "portable"),
      now: () => time,
      fs,
    });

  const writer = makeHandle();
  let failReads = false;
  const reader = makeHandle({
    readFile: async (...args) => {
      if (failReads) throw new Error("injected read failure");
      const { readFile } = await import("node:fs/promises");
      return readFile(...args);
    },
  });

  const saved = await writer.put(text("shared", "1.0.0"), "saved");
  const imported = await writer.put(text("shared", "1.0.0"), "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  const selected = (await reader.list()).entries.find(
    (entry) => entry.id === saved.entry.id,
  );
  assert.deepEqual(selected, saved.entry);

  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "unchanged",
    entry: saved.entry,
  });

  time = new Date("2026-06-01T13:00:00.000Z");
  const timestampOnly = await writer.put(saved.entry.text, "saved", {
    replace: true,
  });
  assert.equal(timestampOnly.status, "stored");
  assert.notEqual(timestampOnly.entry.storedAt, selected.storedAt);
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "unchanged",
    entry: timestampOnly.entry,
  });

  const siblingChanged = await writer.put(
    text("shared", "2.0.0", "Changed imported copy"),
    "imported",
    { replace: true },
  );
  assert.equal(siblingChanged.status, "stored");
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "unchanged",
    entry: timestampOnly.entry,
  });

  const corrected = await writer.put(
    text("shared", "1.0.0", "Corrected saved copy"),
    "saved",
    { replace: true },
  );
  assert.equal(corrected.status, "stored");
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "different-text",
    entry: corrected.entry,
  });

  const nextVersion = await writer.put(
    text("shared", "1.1.0", "Corrected saved copy"),
    "saved",
    { replace: true },
  );
  assert.equal(nextVersion.status, "stored");
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "new-version",
    entry: nextVersion.entry,
  });

  failReads = true;
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "read-failed",
  });
  failReads = false;
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "new-version",
    entry: nextVersion.entry,
  });

  const savedPath = join(root, `${saved.entry.id}.json`);
  await writeFile(savedPath, "{ truncated");
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "read-failed",
  });
  await writeFile(
    savedPath,
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: "2026-06-01T12:00:00.000Z",
      text: "not a valid belt",
    }),
  );
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "read-failed",
  });

  await rm(savedPath);
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "missing",
  });
});

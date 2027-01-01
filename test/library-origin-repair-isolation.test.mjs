import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const importedText = [
  "format_version: 1",
  "name: imported-origin-survivor",
  "version: 1.2.3",
  'description: "Preserve this imported text exactly."',
  "category: testing-and-quality",
  "tasks:",
  '  - "check imported recovery"',
  "items:",
  "  - kind: skill",
  "    name: recovery-checker",
  "    repo: github.com/example-org/example-skills",
  "    path: skills/recovery-checker",
  `    commit: ${"a".repeat(40)}`,
  "",
].join("\n");

const savedText = [
  "format_version: 1",
  "name: unrelated-saved-entry",
  "version: 1.0.0",
  'description: "A distinct saved belt."',
  "category: testing-and-quality",
  "tasks:",
  '  - "check unrelated save"',
  "items:",
  "  - kind: tool",
  "    server: local-checks",
  "    tools:",
  "      - name: inspect_local_state",
  `        fingerprint: sha256:${"b".repeat(64)}`,
  "",
].join("\n");

const readForOrigin = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

function errnoError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-origin-repair-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const proposed of [
  { name: "valid unrelated save", text: savedText, expectedStatus: "stored" },
  {
    name: "invalid proposed save",
    text: "not a belt",
    expectedStatus: "invalid",
  },
]) {
  test(`unreadable imported origin survives ${proposed.name}`, async (t) => {
    const root = await makeRoot(t);
    const seed = openBeltLibrary({
      root,
      read: readForOrigin,
      now: () => new Date("2026-12-30T10:00:00.000Z"),
    });
    const imported = await seed.put(importedText, "imported");
    assert.equal(imported.status, "stored");
    assert.equal(imported.entry.origin, "imported");
    assert.equal(imported.entry.text, importedText);

    const importedPath = resolve(root, `${imported.entry.id}.json`);
    const originalBytes = await readFile(importedPath);
    let readsBlocked = true;
    const failureHandle = openBeltLibrary({
      root,
      read: readForOrigin,
      now: () => new Date("2026-12-30T11:00:00.000Z"),
      fs: {
        async readFile(path, encoding) {
          if (readsBlocked && resolve(path) === importedPath) {
            throw errnoError("EACCES", "scoped imported entry read failure");
          }
          return readFile(path, encoding);
        },
      },
    });

    const entriesDuringFailure = await failureHandle.list();
    assert.deepEqual(entriesDuringFailure.entries, []);
    assert.deepEqual(entriesDuringFailure.unreadable, [
      `${imported.entry.id}.json`,
    ]);

    const writer = openBeltLibrary({
      root,
      read: readForOrigin,
      now: () => new Date("2026-12-30T12:00:00.000Z"),
    });
    const saved = await writer.put(proposed.text, "saved");
    assert.equal(saved.status, proposed.expectedStatus);
    if (proposed.expectedStatus === "stored") {
      assert.equal(saved.entry.origin, "saved");
      assert.equal(saved.entry.text, savedText);
      assert.notEqual(saved.entry.id, imported.entry.id);
    }

    readsBlocked = false;
    const reopened = openBeltLibrary({
      root,
      read: readForOrigin,
      now: () => new Date("2026-12-30T13:00:00.000Z"),
    });
    const recovered = await reopened.list();
    assert.deepEqual(recovered.unreadable, []);
    assert.deepEqual(
      recovered.entries
        .map(({ id, origin, text }) => ({ id, origin, text }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      [imported.entry, ...(saved.status === "stored" ? [saved.entry] : [])]
        .map(({ id, origin, text }) => ({ id, origin, text }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
    assert.equal(
      recovered.entries.filter(({ id }) => id === imported.entry.id).length,
      1,
    );
    assert.deepEqual(await reopened.get(imported.entry.id), imported.entry);
    assert.deepEqual(await readFile(importedPath), originalBytes);
    assert.deepEqual(
      (await readdir(root)).sort(),
      [imported.entry, ...(saved.status === "stored" ? [saved.entry] : [])]
        .map(({ id }) => `${id}.json`)
        .sort(),
    );
  });
}

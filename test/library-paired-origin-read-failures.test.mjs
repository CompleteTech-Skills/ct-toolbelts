import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "paired-origin-read-check";
const VERSION = "1.0.0";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText(origin, fingerprint) {
  const item =
    origin === "saved"
      ? [
          "  - kind: skill",
          "    name: saved-check",
          "    repo: github.com/example-org/sample-skills",
          "    path: skills/saved-check",
          `    commit: ${COMMIT}`,
        ]
      : [
          "  - kind: tool",
          "    server: imported-check",
          "    package: npm:@example/imported-check@1.0.0",
          "    tools:",
          "      - name: inspect",
          `        fingerprint: sha256:${fingerprint.repeat(64)}`,
        ];
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    `description: ${JSON.stringify(`${origin} copy`)}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    `  - ${JSON.stringify(`check ${origin} copy`)}`,
    "items:",
    ...item,
    "",
  ].join("\n");
}

function readLibraryBelt(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function summary(entry) {
  const { text: _text, ...value } = entry;
  return value;
}

function sortEntries(entries) {
  return [...entries].sort((a, b) =>
    a.name < b.name
      ? -1
      : a.name > b.name
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
}

test("paired origins remain distinct when filesystem reads fail in turn", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-paired-origin-read-failures-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  let failedPath;
  const boundary = {
    async readFile(path, encoding) {
      if (path === failedPath) {
        throw Object.assign(new Error("injected library read failure"), {
          code: "EIO",
        });
      }
      return readFile(path, encoding);
    },
  };
  const open = (fs) =>
    openBeltLibrary({
      root,
      read: readLibraryBelt,
      now: () => new Date("2026-12-30T12:00:00.000Z"),
      fs,
    });
  const writer = open();
  const savedPut = await writer.put(beltText("saved", "a"), "saved");
  const importedPut = await writer.put(beltText("imported", "b"), "imported");
  const neighbourPut = await writer.put(
    [
      "format_version: 1",
      "name: paired-origin-neighbour",
      "version: 2.0.0",
      'description: "unaffected neighbour"',
      "items:",
      "  - kind: skill",
      "    name: neighbour-check",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/neighbour-check",
      `    commit: ${COMMIT}`,
      "",
    ].join("\n"),
    "saved",
  );
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(neighbourPut.status, "stored");

  const saved = savedPut.entry;
  const imported = importedPut.entry;
  const neighbour = neighbourPut.entry;
  assert.notEqual(saved.id, imported.id);
  assert.equal(saved.name, imported.name);
  assert.equal(saved.version, imported.version);
  assert.notEqual(saved.text, imported.text);
  const records = [saved, imported, neighbour];
  const paths = new Map(
    records.map((entry) => [entry.id, join(root, `${entry.id}.json`)]),
  );
  const storedBytes = new Map(
    await Promise.all(
      records.map(async (entry) => [
        entry.id,
        await readFile(paths.get(entry.id)),
      ]),
    ),
  );

  const failingReader = open(boundary);
  for (const [failed, surviving] of [
    [saved, imported],
    [imported, saved],
  ]) {
    failedPath = paths.get(failed.id);
    const detailed = await failingReader.listDetailed();
    assert.equal(detailed.entries.length, 2);
    assert.deepEqual(
      detailed.entries,
      sortEntries([surviving, neighbour].map(summary)),
    );
    assert.deepEqual(detailed.unreadable, [{ file: `${failed.id}.json` }]);
    assert.deepEqual(detailed.rejected, []);
    await assert.rejects(failingReader.get(failed.id), { code: "EIO" });
    assert.deepEqual(await failingReader.get(surviving.id), surviving);
    assert.deepEqual(await failingReader.get(neighbour.id), neighbour);

    const independentReader = open();
    const independent = await independentReader.listDetailed();
    assert.deepEqual(independent.entries, sortEntries(records.map(summary)));
    assert.deepEqual(independent.unreadable, []);
    assert.deepEqual(independent.rejected, []);
    for (const entry of records) {
      assert.deepEqual(await independentReader.get(entry.id), entry);
      assert.deepEqual(
        await readFile(paths.get(entry.id)),
        storedBytes.get(entry.id),
      );
    }
  }
});

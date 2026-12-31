import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const text = (name, description = "A sample belt") =>
  [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${"a".repeat(40)}`,
    "",
  ].join("\n");

const options = (root) => ({
  root,
  read: (value, origin) =>
    readBelt(value, origin === "saved" ? "local" : "portable"),
  now: () => new Date("2026-01-02T03:04:05.000Z"),
});

test("detailed listing separates unreadable records from rejected belts and can be reopened after correction", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "lib-read-diagnostics-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary(options(root));
  const saved = await library.put(text("same-name", "Saved copy"), "saved");
  const imported = await library.put(
    text("same-name", "Imported copy"),
    "imported",
  );
  const neighbor = await library.put(text("neighbor"), "saved");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(neighbor.status, "stored");

  const importedPath = join(root, `${imported.entry.id}.json`);
  const importedRecord = JSON.parse(await readFile(importedPath, "utf8"));
  importedRecord.text = text("same-name", "").replace(
    'description: ""',
    "description: 7",
  );
  await writeFile(importedPath, JSON.stringify(importedRecord));
  await writeFile(join(root, "not-a-record.json"), "{");

  const reopened = openBeltLibrary(options(root));
  const detailed = await reopened.listDetailed();
  assert.deepEqual(
    detailed.entries.map(({ name, origin }) => [name, origin]),
    [
      ["neighbor", "saved"],
      ["same-name", "saved"],
    ],
  );
  assert.equal("text" in detailed.entries[0], false);
  assert.deepEqual(detailed.unreadable, [{ file: "not-a-record.json" }]);
  assert.equal(detailed.rejected.length, 1);
  assert.deepEqual(detailed.rejected[0], {
    file: `${imported.entry.id}.json`,
    origin: "imported",
    problems: [
      {
        field: "description",
        line: 4,
        message: "Expected text; this scalar resolves as another YAML type.",
        fix: "Quote this value to keep it as text.",
      },
    ],
  });
  const detailedJson = JSON.stringify(detailed);
  assert.equal(detailedJson.includes(importedRecord.text), false);
  assert.equal(detailedJson.includes(text("neighbor")), false);

  const compatible = await reopened.list();
  assert.deepEqual(compatible.unreadable, [
    `${imported.entry.id}.json`,
    "not-a-record.json",
  ]);
  assert.equal(compatible.entries.length, 2);

  importedRecord.text = text("same-name", "Corrected copy");
  await writeFile(importedPath, JSON.stringify(importedRecord));
  const afterCorrection = await openBeltLibrary(options(root)).listDetailed();
  assert.deepEqual(afterCorrection.rejected, []);
  assert.deepEqual(afterCorrection.unreadable, [{ file: "not-a-record.json" }]);
  assert.ok(afterCorrection.entries.some((entry) => entry.name === "neighbor"));
  assert.deepEqual(
    (await readdir(root)).sort(),
    [
      `${imported.entry.id}.json`,
      `${neighbor.entry.id}.json`,
      `${saved.entry.id}.json`,
      "not-a-record.json",
    ].sort(),
  );
});

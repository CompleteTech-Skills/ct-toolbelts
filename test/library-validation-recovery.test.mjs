import test from "node:test";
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
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const beltText = (name, portable, version = "1.0.0") =>
  [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic mixed belt for ${name}.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a synthetic fixture",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/example-skills",
    "    path: skills/example",
    `    commit: ${"a".repeat(40)}`,
    "  - kind: tool",
    `    server: ${name}-tools`,
    ...(portable ? [`    package: npm:@example-org/${name}-tools@1.0.0`] : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${"b".repeat(64)}`,
    "",
  ].join("\n");

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

async function makeRoot(t) {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), "library-validation-recovery-"),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root) => ({
  root,
  read: readForLibrary,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
});

test("list recovers after a truncated record while mixed belt neighbors remain available", async (t) => {
  const root = await makeRoot(t);
  const library = openBeltLibrary(options(root));
  const savedText = beltText("recovery-saved", false);
  const importedText = beltText("recovery-imported", true);
  const neighborText = beltText("recovery-neighbor", true);

  const saved = await library.put(savedText, "saved");
  const imported = await library.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);

  const damagedPath = join(root, `${saved.entry.id}.json`);
  const originalBytes = await readFile(damagedPath);
  assert.ok(originalBytes.length > 1);
  await writeFile(
    damagedPath,
    originalBytes.subarray(0, Math.floor(originalBytes.length / 2)),
  );

  const duringDamage = openBeltLibrary(options(root));
  const damagedList = await duringDamage.list();
  assert.deepEqual(damagedList.unreadable, [`${saved.entry.id}.json`]);
  assert.deepEqual(damagedList.entries, [imported.entry]);
  assert.deepEqual(await duringDamage.get(saved.entry.id), undefined);
  assert.deepEqual(await duringDamage.get(imported.entry.id), imported.entry);

  const neighbor = await duringDamage.put(neighborText, "imported");
  assert.equal(neighbor.status, "stored");
  assert.notEqual(neighbor.entry.id, imported.entry.id);
  assert.notEqual(neighbor.entry.id, saved.entry.id);

  await writeFile(damagedPath, originalBytes);
  assert.deepEqual(await readFile(damagedPath), originalBytes);
  const afterRestore = openBeltLibrary(options(root));
  const restoredList = await afterRestore.list();
  assert.deepEqual(restoredList.unreadable, []);
  assert.deepEqual(
    restoredList.entries.map(({ id, origin, name, version, text }) => ({
      id,
      origin,
      name,
      version,
      text,
    })),
    [saved.entry, imported.entry, neighbor.entry]
      .map(({ id, origin, name, version, text }) => ({
        id,
        origin,
        name,
        version,
        text,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  for (const entry of [saved.entry, imported.entry, neighbor.entry]) {
    assert.deepEqual(await afterRestore.get(entry.id), entry);
    assert.equal(
      (await afterRestore.put(entry.text, entry.origin)).status,
      "exists",
    );
  }
  assert.deepEqual(
    (await readdir(root)).sort(),
    [saved.entry, imported.entry, neighbor.entry]
      .map((entry) => `${entry.id}.json`)
      .sort(),
  );
});

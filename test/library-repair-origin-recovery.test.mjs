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
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const healthyText = [
  "format_version: 1",
  "name: healthy-saved-belt",
  "version: 1.0.0",
  'description: "Saved record remains discoverable"',
  "category: testing-and-quality",
  "tasks:",
  '  - "check saved records"',
  "items:",
  "  - kind: tool",
  "    server: local-checks",
  "    tools:",
  "      - name: inspect_records",
  `        fingerprint: sha256:${"a".repeat(64)}`,
  "",
].join("\n");

const rejectedText = [
  "format_version: 1",
  "name: repair-imported-belt",
  "version: 1.0.0",
  "description: 7",
  "category: documents-and-files",
  "tasks:",
  '  - "summarize imported records"',
  "items:",
  "  - kind: skill",
  "    name: record-reader",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/record-reader",
  `    commit: ${"b".repeat(40)}`,
  "",
].join("\n");

const repairedText = rejectedText.replace(
  "description: 7",
  'description: "Repaired imported record"',
);

function options(root, extra = {}) {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...extra,
  };
}

async function tempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-repair-origin-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("failed rejected-record repair preserves the other origin and recovers cleanly", async (t) => {
  const root = await tempRoot(t);
  const seed = openBeltLibrary(options(root));
  const healthy = await seed.put(healthyText, "saved");
  const broken = await seed.put(repairedText, "imported");
  assert.equal(healthy.status, "stored");
  assert.equal(broken.status, "stored");

  const brokenPath = join(root, `${broken.entry.id}.json`);
  const record = JSON.parse(await readFile(brokenPath, "utf8"));
  record.text = rejectedText;
  await writeFile(brokenPath, JSON.stringify(record));

  const independentReader = openBeltLibrary(options(root));
  const before = await independentReader.listDetailed();
  assert.deepEqual(before.entries, [
    {
      id: healthy.entry.id,
      origin: "saved",
      storedAt: healthy.entry.storedAt,
      name: "healthy-saved-belt",
      version: "1.0.0",
    },
  ]);
  assert.deepEqual(before.unreadable, []);
  assert.deepEqual(before.rejected, [
    {
      file: `${broken.entry.id}.json`,
      origin: "imported",
      problems: [
        {
          field: "description",
          line: 4,
          message: "Expected text; this scalar resolves as another YAML type.",
          fix: "Quote this value to keep it as text.",
        },
      ],
    },
  ]);
  assert.deepEqual(
    await independentReader.get(healthy.entry.id),
    healthy.entry,
  );
  assert.equal(await independentReader.get(broken.entry.id), undefined);

  const beforeSnapshot = await readLibrarySearchSnapshot(independentReader);
  assert.deepEqual(
    beforeSnapshot.candidates.map(({ source, entry }) => ({
      source,
      name: entry.name,
      id: entry.id,
    })),
    [{ source: "saved", name: "healthy-saved-belt", id: healthy.entry.id }],
  );
  assert.deepEqual(beforeSnapshot.unreadable, [
    { kind: "library", name: `${broken.entry.id}.json` },
  ]);

  const failingWriter = openBeltLibrary(
    options(root, {
      fs: {
        async rename() {
          throw new Error("injected pre-publication failure");
        },
      },
    }),
  );
  await assert.rejects(
    failingWriter.put(repairedText, "imported", { replace: true }),
    /injected pre-publication failure/,
  );

  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${broken.entry.id}.json`, `${healthy.entry.id}.json`].sort(),
  );
  const afterFailure = await independentReader.listDetailed();
  assert.deepEqual(afterFailure, before);
  assert.deepEqual(
    await independentReader.get(healthy.entry.id),
    healthy.entry,
  );
  assert.equal(await independentReader.get(broken.entry.id), undefined);
  const failedSnapshot = await readLibrarySearchSnapshot(independentReader);
  assert.deepEqual(failedSnapshot, beforeSnapshot);

  const repairWriter = openBeltLibrary(options(root));
  const restored = await repairWriter.put(repairedText, "imported", {
    replace: true,
  });
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, broken.entry.id);
  assert.equal(restored.entry.origin, "imported");
  assert.equal(restored.entry.text, repairedText);

  const savedReader = openBeltLibrary(options(root));
  const importedReader = openBeltLibrary(options(root));
  for (const reader of [savedReader, importedReader]) {
    const detailed = await reader.listDetailed();
    assert.deepEqual(detailed.unreadable, []);
    assert.deepEqual(detailed.rejected, []);
    assert.deepEqual(
      detailed.entries.map(({ id, origin, name }) => ({ id, origin, name })),
      [
        {
          id: healthy.entry.id,
          origin: "saved",
          name: "healthy-saved-belt",
        },
        {
          id: restored.entry.id,
          origin: "imported",
          name: "repair-imported-belt",
        },
      ].sort((a, b) => a.name.localeCompare(b.name)),
    );
    assert.deepEqual(await reader.get(healthy.entry.id), healthy.entry);
    assert.deepEqual(await reader.get(restored.entry.id), restored.entry);
    const snapshot = await readLibrarySearchSnapshot(reader);
    assert.deepEqual(snapshot.unreadable, []);
    assert.deepEqual(
      snapshot.candidates.map(({ source, entry }) => ({
        source,
        name: entry.name,
      })),
      [
        { source: "saved", name: "healthy-saved-belt" },
        { source: "imported", name: "repair-imported-belt" },
      ].sort((a, b) => a.name.localeCompare(b.name)),
    );
  }

  assert.deepEqual(JSON.parse(await readFile(brokenPath, "utf8")), {
    format: 1,
    origin: "imported",
    storedAt: restored.entry.storedAt,
    text: repairedText,
  });
  assert.equal(repairedText.includes("origin:"), false);
  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${broken.entry.id}.json`, `${healthy.entry.id}.json`].sort(),
  );
});

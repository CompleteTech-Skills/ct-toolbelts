import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const repo = "github.com/example-org/skills";
const skillPath = "skills/link-check";
const commit = "a".repeat(40);
const original = `format_version: 1
name: site-review
version: 1.0.0
items:
  - kind: skill
    name: link-check
    repo: ${repo}
    path: ${skillPath}
    commit: ${commit}
    found_on: [catalog.example]
`;
const edited = original.replace("catalog.example", "directory.example");
const respelled = original.replace(
  "found_on: [catalog.example]",
  'found_on:\n      - "catalog.example"',
);
const bumped = respelled.replace("version: 1.0.0", "version: 1.1.0");

for (const origin of ["saved", "imported"]) {
  test(`readers distinguish restored discovery values from exact ${origin} text`, async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "library-roundtrip-")),
    );
    t.after(() => rm(root, { recursive: true, force: true }));

    let time = Date.UTC(2026, 11, 30, 12);
    const options = {
      root,
      read: (text, source) =>
        readBelt(text, source === "saved" ? "local" : "portable"),
      now: () => new Date(time),
    };
    const reader = openBeltLibrary(options);
    const editor = openBeltLibrary(options);
    const saved = await reader.put(original, "saved");
    const imported = await reader.put(original, "imported");
    assert.equal(saved.status, "stored");
    assert.equal(imported.status, "stored");
    assert.notEqual(saved.entry.id, imported.entry.id);

    const { entries, unreadable } = await reader.list();
    assert.deepEqual(unreadable, []);
    assert.equal(entries.length, 2);
    const selections = Object.fromEntries(
      entries.map((entry) => [entry.origin, Object.freeze(entry)]),
    );
    assert.deepEqual(selections, {
      saved: saved.entry,
      imported: imported.entry,
    });
    const selected = selections[origin];
    const twin = selections[origin === "saved" ? "imported" : "saved"];
    assert.equal(selected.name, twin.name);
    assert.equal(selected.version, "1.0.0");
    assert.equal(twin.version, selected.version);
    assert.equal(selected.text, original);
    assert.equal(twin.text, original);
    const twinPath = join(root, `${twin.id}.json`);
    const twinBytes = await readFile(twinPath);

    async function checkReads(expected, status, differences = []) {
      for (const handle of [reader, editor, openBeltLibrary(options)]) {
        const current = await reconcileLibraryIndividualRead(selected, handle);
        const other = await reconcileLibraryIndividualRead(twin, handle);
        assert.deepEqual(current, { status, entry: expected });
        assert.deepEqual(other, { status: "unchanged", entry: twin });

        const delta =
          origin === "saved"
            ? compareLibraryOriginMetadataDelta(current.entry, other.entry)
            : compareLibraryOriginMetadataDelta(other.entry, current.entry);
        assert.equal(delta.status, differences.length ? "different" : "same");
        assert.deepEqual(delta.differences, differences);
        assert.deepEqual(delta.ambiguousSkills, []);
      }
      assert.deepEqual(await readFile(twinPath), twinBytes);
    }

    async function replace(from, text, version = "1.0.0") {
      time += 1000;
      const result = await editor.replaceIfUnchanged(
        selected.id,
        from,
        text,
        origin,
      );
      assert.equal(result.status, "stored");
      assert.notEqual(result.entry.storedAt, selected.storedAt);
      assert.deepEqual(result.entry, {
        ...selected,
        text,
        version,
        storedAt: new Date(time).toISOString(),
      });
      return result.entry;
    }

    await checkReads(selected, "unchanged");
    const savedSites = [
      origin === "saved" ? "directory.example" : "catalog.example",
    ];
    const importedSites = [
      origin === "imported" ? "directory.example" : "catalog.example",
    ];
    await checkReads(await replace(original, edited), "different-text", [
      {
        field: `skills[${JSON.stringify([repo, skillPath, commit])}].found_on`,
        kind: "changed",
        savedPresent: true,
        importedPresent: true,
        saved: savedSites,
        imported: importedSites,
        added: importedSites,
        removed: savedSites,
      },
    ]);

    const equivalent = await replace(edited, respelled);
    await checkReads(equivalent, "different-text");

    // Matching discovery values cannot substitute for the current text on write.
    const selectedPath = join(root, `${selected.id}.json`);
    const before = await readFile(selectedPath);
    const stale = await reader.replaceIfUnchanged(
      selected.id,
      original,
      edited,
      origin,
    );
    assert.deepEqual(stale, { status: "changed" });
    assert.deepEqual(await readFile(selectedPath), before);
    await checkReads(equivalent, "different-text");

    await checkReads(await replace(respelled, bumped, "1.1.0"), "new-version");
    await checkReads(await replace(bumped, respelled), "different-text");
    await checkReads(await replace(respelled, original), "unchanged");
  });
}

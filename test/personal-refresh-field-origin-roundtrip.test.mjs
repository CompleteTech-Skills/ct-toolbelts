import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";
import { repopulatePersonalScopes } from "../packages/core/src/index-repopulate-personal-scopes.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { toolEntryId } from "../packages/core/src/tool-index-refresh.ts";

const originalDescription = "Convert a PDF to text.";
const revisedDescription = "Convert a PDF to HTML.";
const originalTask = { verb: "convert", object: "a PDF to text" };
const savedTask = { verb: "convert", object: "a PDF to Markdown" };
const toolTask = { verb: "convert", object: "a PDF to HTML" };
const alpha = toolEntryId("alpha", "convert");
const beta = toolEntryId("beta", "convert");

function beltText(version, task) {
  return JSON.stringify({
    format_version: 1,
    name: "pdf-export",
    version,
    description: originalDescription,
    tasks: [task],
    category: "documents-and-files",
    items: [
      {
        kind: "skill",
        name: "export",
        repo: "github.com/example-org/skills",
        path: "skills/export",
        commit: "a".repeat(40),
      },
    ],
  });
}

function inventory(description) {
  return { status: "complete", tools: [{ name: "convert", description }] };
}

function capture(index, ids) {
  const entries = index.all();
  assert.deepEqual(entries.map(({ id }) => id).sort(), [...ids].sort());
  assert.deepEqual(index.shareable(), []);
  for (const entry of entries) {
    assert.equal(entry.private, true, entry.id);
    assert.deepEqual(index.get(entry.id), entry);
  }
  return new Map(entries.map((entry) => [entry.id, entry]));
}

function assertDiff(before, after, values = {}) {
  assert.deepEqual(diffIndexEntryProvenance(before, after), {
    id: before.id,
    values,
    origins: {},
  });
}

function assertUnchanged(before, after) {
  assertDiff(before, after);
  assertDiff(inferFields(before), inferFields(after));
  assert.deepEqual(after, before);
}

for (const persisted of ["alpha", "beta"]) {
  test(`personal refresh preserves field origins when only ${persisted} can be saved`, async (t) => {
    const root = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "personal-refresh-")),
    );
    t.after(() => rm(root, { recursive: true, force: true }));
    const library = openBeltLibrary({
      root: path.join(root, "library"),
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date("2026-12-30T12:00:00Z"),
    });
    const filename = path.join(root, "index.json");
    const file = nodeIndexFile(filename);
    const index = await openLocalIndex(file);
    const text = beltText("1.0.0", "convert a PDF to text");
    const saved = await library.put(text, "saved");
    const imported = await library.put(text, "imported");
    assert.equal(saved.status, "stored");
    assert.equal(imported.status, "stored");
    const savedId = saved.entry.id;
    const importedId = imported.entry.id;
    assert.notEqual(savedId, importedId);
    const ids = [savedId, importedId, alpha, beta];

    async function refresh(target, alphaInventory, betaInventory) {
      const { sources } = await repopulatePersonalScopes({
        index: target,
        library,
        servers: [
          {
            server: "alpha",
            mayBeSaved: persisted === "alpha",
            inventory: alphaInventory,
          },
          {
            server: "beta",
            mayBeSaved: persisted === "beta",
            inventory: betaInventory,
          },
        ],
      });
      assert.deepEqual(
        sources.map(({ source, server, status }) => [server ?? source, status]),
        [
          ["library", "refreshed"],
          ["alpha", "refreshed"],
          [
            "beta",
            betaInventory.status === "unavailable" ? "preserved" : "refreshed",
          ],
        ],
      );
    }

    const betaInventory = inventory(originalDescription);
    await refresh(index, inventory(originalDescription), betaInventory);
    const before = capture(index, ids);
    for (const [id, owner, kind] of [
      [savedId, "saved", "belt"],
      [importedId, "imported", "belt"],
      [alpha, "alpha", "tool"],
      [beta, "beta", "tool"],
    ]) {
      const entry = before.get(id);
      assert.deepEqual(entry.sources, { value: [owner], origin: "stated" });
      assert.deepEqual(entry.kind, { value: kind, origin: "stated" });
      assert.equal(entry.mayBeSaved, owner === persisted);
      assert.equal(entry.name, kind === "belt" ? "pdf-export" : "convert");
      assert.equal(entry.description, originalDescription);
      assert.deepEqual(
        entry.tasks,
        kind === "belt"
          ? { value: [originalTask], origin: "stated" }
          : undefined,
      );
      const origin = kind === "belt" ? "stated" : "worked-out";
      const inferred = inferFields(entry);
      assert.deepEqual(inferred.tasks, { value: [originalTask], origin });
      assert.deepEqual(inferred.category, {
        value: "documents-and-files",
        origin,
      });
    }

    const edit = await library.put(
      beltText("1.1.0", "convert a PDF to Markdown"),
      "saved",
      { replace: true },
    );
    assert.equal(edit.status, "stored");
    assert.equal(edit.entry.id, savedId);
    const revisedAlpha = inventory(revisedDescription);
    const unavailable = { status: "unavailable", reason: "offline" };
    await refresh(index, revisedAlpha, unavailable);
    const updated = capture(index, ids);
    assertUnchanged(before.get(importedId), updated.get(importedId));
    assertUnchanged(before.get(beta), updated.get(beta));
    assertDiff(before.get(savedId), updated.get(savedId), {
      tasks: { removed: [originalTask], added: [savedTask] },
    });
    assert.deepEqual(updated.get(savedId), {
      ...before.get(savedId),
      version: "1.1.0",
      tasks: { value: [savedTask], origin: "stated" },
    });

    // The stated task takes precedence over the unchanged belt description.
    assert.deepEqual(inferFields(updated.get(savedId)).tasks, {
      value: [savedTask],
      origin: "stated",
    });

    // The tool description is unmarked. Only the inferred view reports a task change.
    assertDiff(before.get(alpha), updated.get(alpha));
    assert.deepEqual(updated.get(alpha), {
      ...before.get(alpha),
      description: revisedDescription,
    });
    const inferredAlpha = inferFields(updated.get(alpha));
    assert.deepEqual(inferredAlpha.tasks, {
      value: [toolTask],
      origin: "worked-out",
    });
    assertDiff(inferFields(before.get(alpha)), inferredAlpha, {
      tasks: { removed: [originalTask], added: [toolTask] },
    });

    const storedId = persisted === "alpha" ? alpha : beta;
    assert.deepEqual(
      JSON.parse(await file.read()).records.map(({ entry }) => entry.id),
      [storedId],
    );
    const reopened = await openLocalIndex(file);
    const onDisk = capture(reopened, [storedId]);
    assertUnchanged(updated.get(storedId), onDisk.get(storedId));

    // Only the persisted copy can survive when beta is still unavailable.
    await refresh(reopened, revisedAlpha, unavailable);
    const withoutBeta = [savedId, importedId, alpha];
    const surviving = capture(
      reopened,
      persisted === "beta" ? ids : withoutBeta,
    );
    for (const [id, entry] of surviving)
      assertUnchanged(updated.get(id), entry);

    // Start the empty refresh with beta present under either storage policy.
    await refresh(reopened, revisedAlpha, betaInventory);
    const recovered = capture(reopened, ids);
    assertUnchanged(updated.get(beta), recovered.get(beta));
    await refresh(reopened, revisedAlpha, {
      status: "complete",
      tools: [],
    });
    const cleared = capture(reopened, withoutBeta);
    assert.equal(reopened.get(beta), undefined);
    for (const [id, entry] of cleared) assertUnchanged(updated.get(id), entry);

    const restored = await openLocalIndex(file);
    capture(restored, persisted === "alpha" ? [alpha] : []);
    await refresh(restored, revisedAlpha, betaInventory);
    const incremental = capture(restored, ids);

    // Rebuild from the library and fresh copies of the supplied inventories.
    await rm(filename);
    const clean = await openLocalIndex(file);
    capture(clean, []);
    await refresh(
      clean,
      inventory(revisedDescription),
      inventory(originalDescription),
    );
    const rebuilt = capture(clean, ids);
    for (const id of ids) {
      assertUnchanged(updated.get(id), incremental.get(id));
      assertUnchanged(incremental.get(id), rebuilt.get(id));
    }
  });
}

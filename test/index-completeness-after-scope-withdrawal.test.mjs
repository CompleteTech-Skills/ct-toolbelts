import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { reportIndexFieldCompleteness } from "../packages/core/src/index-field-completeness.ts";
import { previewIndexScopeWithdrawal } from "../packages/core/src/index-scope-withdrawal-preview.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const scope = "current";
const category = "documents-and-files";
const description = "Converts a PDF to text.";
const listingUrl = (name) => `https://example.test/${name}`;

function skill(name, source, version, fields, isPrivate = false) {
  return inferFields(
    entryFromListing(
      {
        name,
        listingUrl: listingUrl(name),
        sources: [source],
        version,
        ...fields,
      },
      { mayBeSaved: true, private: isPrivate },
    ),
  );
}

const [alpha, beta] = ["alpha", "beta"].map((name) =>
  skill(name, scope, "3.0.0", { description, categories: [category] }),
);
const personal = skill(
  "personal",
  scope,
  "3.0.0",
  {
    description: "Local fixture note.",
    categories: ["writing-and-content"],
  },
  true,
);
const control = skill("control", "catalog-alpha", "1.0.0", {
  categories: ["design-and-media"],
});

async function restoreWithFallbacks(index, file, taskless, inferred) {
  await index.replaceScope(scope, [alpha, beta, personal]);
  assert.deepEqual(index.get(personal.id), personal);

  // Normal writes retire conflicting versions. Seed the older contributions
  // ahead of the restored scope in the supported on-disk format.
  const stored = JSON.parse(await file.read());
  for (const [name, version, fields] of [
    [taskless.name, "1.0.0", { categories: [category] }],
    [inferred.name, "2.0.0", { description }],
  ]) {
    const source = `catalog-${name}`;
    stored.records.unshift({
      scope: source,
      entry: skill(name, source, version, fields),
    });
  }
  await file.replace(JSON.stringify(stored));
  return openLocalIndex(file);
}

function checkCompleteness(entries) {
  // Reconstruct only the listing inputs. Compare the report's fresh inference
  // with the actual stored fields, without inferring again on the index side.
  const report = reportIndexFieldCompleteness(
    entries.map((entry) => ({
      name: entry.name,
      listingUrl: listingUrl(entry.name),
      sources: entry.sources.value,
      version: entry.version,
      description: entry.description,
      categories: entry.sourceCategories,
    })),
  );
  assert.equal(report.reviewedListings, entries.length);
  assert.equal(report.listings.length, entries.length);
  assert.equal(report.counts.unrepresentedStated, 0);
  // Both snapshots have two inferred fields, distributed differently by ID.
  assert.equal(report.counts.suppliedByInference, 2);
  assert.equal(JSON.stringify(report).includes(personal.description), false);
  const rows = new Map(report.listings.map((row) => [row.reference, row]));
  assert.deepEqual([...rows.keys()].sort(), entries.map(({ id }) => id).sort());
  for (const entry of entries) {
    const row = rows.get(entry.id);
    assert.deepEqual(
      row.suppliedByInference,
      ["tasks", "category", "useCases"].filter(
        (field) => entry[field]?.origin === "worked-out",
      ),
    );
    assert.deepEqual(row.inferredValues, {
      ...(entry.tasks && { tasks: entry.tasks.value }),
      ...(entry.category.origin === "worked-out" && {
        category: entry.category.value,
      }),
      useCaseCount: 0,
    });
    assert.equal(
      row.preservedStated.includes("description"),
      entry.description !== undefined,
    );
    if (entry.category.origin === "stated") {
      assert.ok(row.preservedStated.includes("categories"));
      assert.deepEqual(entry.sourceCategories, [entry.category.value]);
    } else {
      assert.ok(row.absentAtSource.includes("categories"));
    }
  }
  return rows;
}

function checkPrediction(change, prior, actual) {
  assert.equal(change.outcome, "changed");
  assert.deepEqual(change.lostSources, [scope]);
  assert.deepEqual(change.versionChange, {
    before: prior.version,
    after: actual.version,
  });
  const fields = Object.keys({ ...prior, ...actual }).filter(
    (key) => !isDeepStrictEqual(prior[key], actual[key]),
  );
  assert.deepEqual(change.changedFields, fields.sort());
  assert.equal(prior.version, "3.0.0");
  assert.deepEqual(prior.category, { value: category, origin: "stated" });
  assert.deepEqual(actual.sources.value, [`catalog-${actual.name}`]);
  assert.deepEqual(prior.sources.value, [...actual.sources.value, scope]);
}

function hits(entries, filters) {
  return searchIndex(entries, { filters })
    .hits.map(({ id }) => id)
    .sort();
}

test("withdrawal preview matches reopened search fields across a swap of fallback versions", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "index-withdrawal-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = nodeIndexFile(join(dir, "index.json"));
  const writes = t.mock.method(file, "replace").mock;
  const locks = t.mock.method(file, "withLock").mock;
  let index = await openLocalIndex(file);
  await index.replaceScope("catalog-alpha", [control]);

  for (const [taskless, inferred] of [
    [alpha, beta],
    [beta, alpha],
  ]) {
    index = await restoreWithFallbacks(index, file, taskless, inferred);
    const before = index.all();
    const previous = checkCompleteness(before);
    const shared = [alpha.id, beta.id];
    assert.deepEqual(hits(before, { task: "convert PDF" }), shared);
    assert.deepEqual(hits(before, { category }), shared);
    assert.ok(!index.shareable().some(({ id }) => id === personal.id));

    const bytes = await file.read();
    const writeCount = writes.callCount();
    const lockCount = locks.callCount();
    const preview = previewIndexScopeWithdrawal(index, scope);
    assert.equal(await file.read(), bytes);
    assert.equal(writes.callCount(), writeCount);
    assert.equal(locks.callCount(), lockCount);
    assert.deepEqual(index.all(), before);
    assert.equal(JSON.stringify(preview).includes(personal.description), false);
    assert.deepEqual(preview.removedIds, [personal.id]);
    assert.deepEqual(preview.changedIds, shared);
    assert.equal(preview.unchangedCount, 1);
    const changes = new Map(preview.entries.map((entry) => [entry.id, entry]));
    assert.equal(preview.entries.length, 3);
    assert.equal(changes.get(personal.id).outcome, "removed");
    assert.equal(changes.get(personal.id).private, true);

    await index.replaceScope(scope, []);
    assert.equal(writes.callCount(), writeCount + 1);
    index = await openLocalIndex(file);
    const after = index.all();
    const rows = checkCompleteness(after);
    assert.deepEqual(
      [...previous.keys()].filter((id) => !rows.has(id)),
      preview.removedIds,
    );
    assert.deepEqual(
      [...rows.keys()].sort(),
      [...preview.changedIds, control.id].sort(),
    );
    assert.equal(index.get(personal.id), undefined);
    assert.deepEqual(index.get(control.id), control);

    for (const id of preview.changedIds) {
      const prior = before.find((entry) => entry.id === id);
      checkPrediction(changes.get(id), prior, index.get(id));
      assert.deepEqual(previous.get(id).suppliedByInference, ["tasks"]);
    }

    const sparse = index.get(taskless.id);
    assert.equal(sparse.version, "1.0.0");
    assert.equal(sparse.tasks, undefined);
    assert.deepEqual(sparse.category, taskless.category);
    assert.deepEqual(changes.get(taskless.id).originChanges, {});
    assert.ok(rows.get(taskless.id).absentAtSource.includes("description"));
    assert.deepEqual(rows.get(taskless.id).suppliedByInference, []);

    const retained = index.get(inferred.id);
    assert.equal(retained.version, "2.0.0");
    assert.deepEqual(retained.tasks, inferred.tasks);
    assert.deepEqual(retained.category, {
      value: category,
      origin: "worked-out",
    });
    assert.deepEqual(changes.get(inferred.id).originChanges, {
      category: { from: "stated", to: "worked-out" },
    });
    assert.deepEqual(rows.get(inferred.id).suppliedByInference, [
      "tasks",
      "category",
    ]);
    assert.deepEqual(hits(after, { task: "convert PDF" }), [inferred.id]);
    assert.deepEqual(hits(after, { category }), shared);
  }
});

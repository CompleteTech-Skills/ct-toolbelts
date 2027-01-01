import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { entriesFromSearchResults } from "../packages/core/src/index-search-batches.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const listing = (source, name, version, tag) => ({
  source,
  name,
  listingUrl: `https://${source}.example/${name}`,
  repo: `github.com/example-org/${name}`,
  path: `skills/${name}`,
  description: `${name} ${tag} workflow`,
  sourceVersion: version,
  tags: [tag],
  scores: [],
});

function entriesFor(source, items, mayBeSaved) {
  const results = combineSearchResults({
    found: [{ source, more: false, results: items }],
    skipped: [],
  });
  return entriesFromSearchResults(results, {
    mayBeSaved,
    private: false,
  });
}

const idFor = (name) =>
  `skill:${JSON.stringify(["repo", `github.com/example-org/${name}`, `skills/${name}`])}`;

test("complete scope refreshes persist only currently eligible versions per source", async (t) => {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-storage-eligibility-")),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = nodeIndexFile(path.join(folder, "local-index.json"));
  let index = await openLocalIndex(file);

  const firstScope = "search:first-source";
  const secondScope = "search:second-source";
  const unaffectedScope = "search:unaffected-source";
  const firstId = idFor("first-listing");
  const secondId = idFor("second-listing");
  const unaffectedId = idFor("unaffected-listing");

  await index.replaceScope(
    firstScope,
    entriesFor(
      "first-source",
      [listing("first-source", "first-listing", "1.0.0", "quartzoldfirst")],
      true,
    ),
  );
  await index.replaceScope(
    unaffectedScope,
    entriesFor(
      "unaffected-source",
      [
        listing(
          "unaffected-source",
          "unaffected-listing",
          "1.0.0",
          "stableunaffected",
        ),
      ],
      true,
    ),
  );
  await index.replaceScope(
    secondScope,
    entriesFor(
      "second-source",
      [listing("second-source", "second-listing", "1.0.0", "cedaroldsecond")],
      true,
    ),
  );

  const transition = async (
    scope,
    source,
    name,
    id,
    oldTag,
    newVersion,
    newTag,
  ) => {
    await index.replaceScope(
      scope,
      entriesFor(source, [listing(source, name, newVersion, newTag)], false),
    );

    assert.equal(
      index.get(id)?.version,
      newVersion,
      "memory has the refreshed version",
    );
    assert.equal(index.get(id)?.mayBeSaved, false);
    assert.deepEqual(
      searchIndex(index.all(), { text: newTag }).hits.map((hit) => hit.id),
      [id],
      "the in-memory replacement remains searchable",
    );
    assert.equal(searchIndex(index.all(), { text: oldTag }).total, 0);
    assert.ok(
      index.get(unaffectedId),
      "unaffected scope entries remain in memory",
    );

    const serialized = JSON.parse(
      await readFile(path.join(folder, "local-index.json"), "utf8"),
    );
    assert.equal(
      serialized.records.some(
        (record) => record.scope === scope && record.entry.id === id,
      ),
      false,
      "the ineligible replacement and earlier version are absent from storage",
    );
    assert.ok(
      serialized.records.some((record) => record.entry.id === unaffectedId),
      "unaffected entry remains stored",
    );
    assert.ok(
      serialized.records.some(
        (record) => record.entry.id === (id === firstId ? secondId : firstId),
      ),
      "the other independent source remains stored",
    );

    index = await openLocalIndex(file);
    assert.equal(
      index.get(id),
      undefined,
      "reopening cannot resurrect the old version",
    );
    assert.equal(searchIndex(index.all(), { text: oldTag }).total, 0);
    assert.equal(searchIndex(index.all(), { text: newTag }).total, 0);
    assert.deepEqual(
      searchIndex(index.all(), { text: "stableunaffected" }).hits.map(
        (hit) => hit.id,
      ),
      [unaffectedId],
    );
    assert.ok(index.get(id === firstId ? secondId : firstId));

    const restoredVersion = `${Number(newVersion.split(".")[0]) + 1}.0.0`;
    const restoredTag = `${name}-restored-marker`;
    await index.replaceScope(
      scope,
      entriesFor(
        source,
        [listing(source, name, restoredVersion, restoredTag)],
        true,
      ),
    );
    const restoredRecords = JSON.parse(
      await readFile(path.join(folder, "local-index.json"), "utf8"),
    );
    const restored = restoredRecords.records.filter(
      (record) => record.entry.id === id,
    );
    assert.equal(
      restored.length,
      1,
      "only this scope's current version is persisted",
    );
    assert.equal(restored[0].scope, scope);
    assert.equal(restored[0].entry.version, restoredVersion);
    assert.equal(restored[0].entry.sourceTags.includes(oldTag), false);
    assert.equal(restored[0].entry.sourceTags.includes(newTag), false);

    index = await openLocalIndex(file);
    assert.equal(index.get(id)?.version, restoredVersion);
    assert.equal(
      searchIndex(index.all(), { text: restoredTag }).hits[0]?.id,
      id,
    );
    assert.equal(searchIndex(index.all(), { text: oldTag }).total, 0);
  };

  await transition(
    firstScope,
    "first-source",
    "first-listing",
    firstId,
    "quartzoldfirst",
    "2.0.0",
    "jadecurrentfirst",
  );
  await transition(
    secondScope,
    "second-source",
    "second-listing",
    secondId,
    "cedaroldsecond",
    "2.0.0",
    "ambercurrentsecond",
  );
});

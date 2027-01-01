import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { compareQueryResultVersions } from "../packages/core/src/query-result-version-drift.ts";
import { startQueryNarrowingHistory } from "../packages/core/src/query-narrowing-history.ts";

const marked = (value) => ({ value, origin: "stated" });

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function entry(id, category) {
  return {
    id,
    name: "Quartz guide",
    kind: marked("skill"),
    sources: marked(["https://example.test/quartz"]),
    private: false,
    mayBeSaved: true,
    category: marked(category),
    description: "A guide for quartz work.",
  };
}

test("query histories retain their own snapshots across index version crossings", async () => {
  const initialEntries = [
    entry("skill:a", "security"),
    entry("skill:b", "security"),
    entry("skill:c", "security"),
    entry("skill:d", "security"),
    entry("skill:e", "documents-and-files"),
    entry("skill:f", "documents-and-files"),
  ];
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", initialEntries);
  const initialSnapshot = structuredClone(index.all());

  const history = startQueryNarrowingHistory(index, {
    text: "quartz guide",
    limit: 2,
  });
  const firstPage = history.current;
  assert.deepEqual(
    firstPage.result.hits.map((hit) => hit.id),
    ["skill:a", "skill:b"],
  );
  const secondPage = history.nextPage();
  assert.ok(secondPage);
  assert.equal(secondPage.offset, 2);
  assert.deepEqual(
    secondPage.result.hits.map((hit) => hit.id),
    ["skill:c", "skill:d"],
  );
  const retainedDetail = secondPage.details("skill:c");
  assert.equal(retainedDetail?.category.value, "security");

  const narrowed = history.query({
    text: "quartz guide",
    filters: { category: "security" },
    limit: 2,
  });
  assert.equal(narrowed.result.total, 4);
  assert.equal(narrowed.result.hidden.total, 2);
  assert.deepEqual(
    narrowed.result.hits.map((hit) => hit.id),
    ["skill:a", "skill:b"],
  );

  const revisedEntries = [
    entry("skill:a", "security"),
    entry("skill:aa", "security"),
    entry("skill:c", "documents-and-files"),
    entry("skill:d", "security"),
    entry("skill:e", "documents-and-files"),
    entry("skill:f", "documents-and-files"),
  ];
  await index.refresh("saved", revisedEntries);
  const revisedSnapshot = structuredClone(index.all());

  const revisedHistory = startQueryNarrowingHistory(index, {
    text: "quartz guide",
    limit: 2,
  });
  const revisedFirstPage = revisedHistory.current;
  assert.deepEqual(
    revisedFirstPage.result.hits.map((hit) => hit.id),
    ["skill:a", "skill:aa"],
  );
  const revisedNarrowed = revisedHistory.query({
    text: "quartz guide",
    filters: { category: "security" },
    limit: 2,
  });
  assert.equal(revisedNarrowed.result.total, 3);
  assert.equal(revisedNarrowed.result.hidden.total, 3);
  assert.deepEqual(
    revisedNarrowed.result.hits.map((hit) => hit.id),
    ["skill:a", "skill:aa"],
  );

  const broadDrift = compareQueryResultVersions(
    initialSnapshot,
    revisedSnapshot,
    {
      text: firstPage.query.text,
      limit: firstPage.query.limit,
    },
  );
  assert.deepEqual(broadDrift.beforeFirstPageIds, ["skill:a", "skill:b"]);
  assert.deepEqual(broadDrift.afterFirstPageIds, ["skill:a", "skill:aa"]);
  assert.deepEqual(
    broadDrift.departures.map(({ id, reason }) => [id, reason]),
    [["skill:b", "removed"]],
  );
  assert.deepEqual(
    broadDrift.entrants.map(({ id, reason, newRank }) => [id, reason, newRank]),
    [["skill:aa", "added", 2]],
  );
  assert.deepEqual(broadDrift.firstPageCrossings.exited, []);

  const narrowedDrift = compareQueryResultVersions(
    initialSnapshot,
    revisedSnapshot,
    {
      text: narrowed.query.text,
      filters: narrowed.query.filters,
      limit: narrowed.query.limit,
    },
  );
  assert.equal(narrowedDrift.beforeHiddenTotal, 2);
  assert.equal(narrowedDrift.afterHiddenTotal, 3);
  assert.deepEqual(narrowedDrift.beforeFirstPageIds, ["skill:a", "skill:b"]);
  assert.deepEqual(narrowedDrift.afterFirstPageIds, ["skill:a", "skill:aa"]);
  assert.deepEqual(
    narrowedDrift.departures.map(({ id, reason, hiddenBy }) => [
      id,
      reason,
      hiddenBy,
    ]),
    [
      ["skill:b", "removed", undefined],
      ["skill:c", "hidden-by-filter", ["category"]],
    ],
  );
  assert.deepEqual(
    narrowedDrift.entrants.map(({ id, reason, newRank }) => [
      id,
      reason,
      newRank,
    ]),
    [["skill:aa", "added", 2]],
  );
  assert.deepEqual(
    narrowedDrift.newlyHidden.map(({ id, source, oldRank, hiddenBy }) => [
      id,
      source,
      oldRank,
      hiddenBy,
    ]),
    [["skill:c", "was-visible", 3, ["category"]]],
  );

  // Navigation returns the original snapshots after the underlying index changes.
  assert.equal(history.back()?.offset, 2);
  assert.equal(history.back()?.offset, 0);
  assert.equal(history.forward()?.offset, 2);
  assert.equal(history.forward()?.result.hidden.total, 2);
  assert.equal(history.details("skill:c")?.category.value, "security");
  assert.equal(history.details("skill:aa"), undefined);
  assert.equal(secondPage.details("skill:c")?.category.value, "security");
  assert.equal(retainedDetail?.category.value, "security");

  assert.equal(revisedHistory.back()?.result.hits[0].id, "skill:a");
  assert.equal(
    revisedHistory.details("skill:c")?.category.value,
    "documents-and-files",
  );
  assert.equal(revisedHistory.details("skill:b"), undefined);
  assert.equal(revisedHistory.forward()?.result.hidden.total, 3);
});

import assert from "node:assert/strict";
import test from "node:test";
import { analyzeFilterLoss } from "../packages/core/src/search-choice-filter-loss.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function makeIndex(entries = SYNTHETIC_INDEX_ENTRIES) {
  return { all: () => structuredClone(entries) };
}

function sample(id) {
  const found = SEARCH_CHOICE_SAMPLES.find((item) => item.id === id);
  assert.ok(found, `Missing sample ${id}`);
  return found;
}

function queryIds(index, query) {
  return startLocalQuery(index, { ...query, limit: 50 }).result.hits.map(
    (hit) => hit.id,
  );
}

test("distinguishes baseline misses, complete loss, and choice-specific loss", async (t) => {
  const release = sample("several-release-literal");
  await t.test("reports an already missed job separately", () => {
    assert.equal(
      analyzeFilterLoss({
        sample: release,
        unfilteredIds: ["skill:unit-runner"],
        filteredIds: [],
      }).status,
      "already-missed",
    );
  });

  await t.test("reports losing every acceptable answer", () => {
    assert.equal(
      analyzeFilterLoss({
        sample: release,
        unfilteredIds: release.acceptableResultIds,
        filteredIds: ["skill:unrelated"],
      }).status,
      "all-acceptable-lost",
    );
  });

  await t.test("reports losing only the fitting belt", () => {
    assert.equal(
      analyzeFilterLoss({
        sample: release,
        unfilteredIds: release.acceptableResultIds,
        filteredIds: release.singleAlternativeIds,
      }).status,
      "fitting-belt-lost",
    );
  });

  await t.test("reports losing only the single-item options", () => {
    assert.equal(
      analyzeFilterLoss({
        sample: release,
        unfilteredIds: release.acceptableResultIds,
        filteredIds: release.fittingBeltIds,
      }).status,
      "single-options-lost",
    );
  });

  await t.test(
    "keeps gained acceptable IDs and unrelated gains visible",
    () => {
      const result = analyzeFilterLoss({
        sample: release,
        unfilteredIds: [release.fittingBeltIds[0]],
        filteredIds: [...release.acceptableResultIds, "skill:extra"],
      });
      assert.equal(result.status, "already-missed");
      assert.deepEqual(result.gainedIds, [
        ...release.singleAlternativeIds,
        "skill:extra",
      ]);
    },
  );
});

test("measures actual task, category, and type filters against local search", () => {
  const index = makeIndex();
  const multiChoice = sample("single-pdf-literal");
  const multiChoiceUnfiltered = queryIds(index, multiChoice.query);
  assert.deepEqual(
    multiChoiceUnfiltered
      .filter((id) => multiChoice.acceptableResultIds.includes(id))
      .sort(),
    [...multiChoice.acceptableResultIds].sort(),
  );

  const taskIds = queryIds(index, {
    ...multiChoice.query,
    filters: { task: "extract pdf tables" },
  });
  const taskLoss = analyzeFilterLoss({
    sample: multiChoice,
    unfilteredIds: multiChoiceUnfiltered,
    filteredIds: taskIds,
  });
  assert.equal(taskLoss.status, "no-loss");
  assert.deepEqual(taskLoss.gainedIds, []);

  const style = sample("single-house-style-literal");
  const styleUnfiltered = queryIds(index, style.query);
  const categoryIds = queryIds(index, {
    ...style.query,
    filters: { category: "writing-and-content" },
  });
  assert.equal(
    analyzeFilterLoss({
      sample: style,
      unfilteredIds: styleUnfiltered,
      filteredIds: categoryIds,
    }).status,
    "no-loss",
  );

  const typeIds = queryIds(index, {
    ...multiChoice.query,
    filters: { kind: "tool" },
  });
  const typeLoss = analyzeFilterLoss({
    sample: multiChoice,
    unfilteredIds: multiChoiceUnfiltered,
    filteredIds: typeIds,
  });
  assert.equal(typeLoss.status, "single-options-lost");
  assert.deepEqual(typeLoss.lostIds, ["skill:pdf-table-extract"]);
});

test("measures filters on belt jobs while preserving single alternatives", () => {
  const index = makeIndex();
  const release = sample("several-release-literal");
  const unfilteredIds = queryIds(index, release.query);
  assert.ok(
    release.acceptableResultIds.every((id) => unfilteredIds.includes(id)),
  );

  const taskIds = queryIds(index, {
    ...release.query,
    filters: { task: "draft release notes" },
  });
  const taskLoss = analyzeFilterLoss({
    sample: release,
    unfilteredIds,
    filteredIds: taskIds,
  });
  assert.equal(taskLoss.status, "single-options-lost");
  assert.ok(taskLoss.lostIds.includes("skill:unit-runner"));
  assert.ok(!taskLoss.lostIds.includes("belt:release-kit"));

  const typeIds = queryIds(index, {
    ...release.query,
    filters: { kind: "belt" },
  });
  assert.equal(
    analyzeFilterLoss({
      sample: release,
      unfilteredIds,
      filteredIds: typeIds,
    }).status,
    "single-options-lost",
  );
});

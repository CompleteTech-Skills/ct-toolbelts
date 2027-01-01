import assert from "node:assert/strict";
import test from "node:test";
import { comparePairedSearches } from "../packages/core/src/paired-search-report.ts";
import { compareNameLossByParaphrase } from "../packages/core/src/comparison-name-loss-by-paraphrase.ts";
import { replaceDisplayNamesWithNeutralLabels } from "../packages/core/src/search-comparison-name-removal.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function pairedJobs(pairs) {
  return pairs.flatMap(({ id, acceptable, missing = null }) => [
    ...(missing === "original"
      ? []
      : [
          {
            id: `${id}-original`,
            pairId: id,
            wording: "original",
            query: `${id}-original`,
            acceptableIds: acceptable,
          },
        ]),
    ...(missing === "paraphrase"
      ? []
      : [
          {
            id: `${id}-paraphrase`,
            pairId: id,
            wording: "paraphrase",
            query: `${id}-paraphrase`,
            acceptableIds: acceptable,
          },
        ]),
  ]);
}

function answer(ids, text = "abcd") {
  return { ids, text };
}

async function reportFor(pairs, answers) {
  return comparePairedSearches(
    pairedJobs(pairs),
    async (query) => answers.index[query],
    async (query) => answers.plain[query],
  );
}

test("compares fixture pairs before and after deterministic neutral labels", async () => {
  const { entries: neutralEntries, labels } =
    replaceDisplayNamesWithNeutralLabels(SYNTHETIC_INDEX_ENTRIES);
  assert.deepEqual(
    replaceDisplayNamesWithNeutralLabels(
      [...SYNTHETIC_INDEX_ENTRIES].reverse(),
    ),
    { entries: neutralEntries, labels },
  );
  const jobs = SEARCH_CHOICE_SAMPLES.flatMap((sample) => {
    if (!sample.query) return [];
    const acceptable = sample.acceptableResultIds;
    const pairId = sample.id;
    const query = sample.query.text;
    return [
      {
        id: `${pairId}-original`,
        pairId,
        wording: "original",
        query,
        acceptableIds: acceptable,
      },
      {
        id: `${pairId}-paraphrase`,
        pairId,
        wording: "paraphrase",
        query: `${query} paraphrased`,
        acceptableIds: acceptable,
      },
    ];
  });
  const answersFor = (condition, method) =>
    Object.fromEntries(
      jobs.map((job) => [
        job.query,
        answer(
          condition === "neutral" && method === "index"
            ? ["noise", "noise-2", "noise-3", "noise-4", "noise-5"]
            : [job.acceptableIds[0], "noise"],
          `${job.query} ${method}`,
        ),
      ]),
    );
  const makeReport = (condition) =>
    comparePairedSearches(
      jobs,
      async (query) => answersFor(condition, "index")[query],
      async (query) => answersFor(condition, "plain")[query],
    );
  const before = await makeReport("named");
  const after = await makeReport("neutral");
  const result = compareNameLossByParaphrase(before, after);
  assert.equal(result.pairs.length, jobs.length / 2);
  assert.equal(result.totals.incompletePairs, 0);
  assert.ok(result.pairs.every((pair) => pair.index.change === "lost"));
  assert.ok(result.pairs.every((pair) => pair.plain.change === "unchanged"));
  assert.ok(
    result.pairs.every((pair) => pair.index.tokenDeltas.total !== undefined),
  );
});

test("two acceptable answers can exchange ranks without losing a shared answer", async () => {
  const pairs = [{ id: "exchange", acceptable: ["a", "b"] }];
  const original = await reportFor(pairs, {
    index: {
      "exchange-original": answer(["a", "b"]),
      "exchange-paraphrase": answer(["b", "a"]),
    },
    plain: {
      "exchange-original": answer(["a"]),
      "exchange-paraphrase": answer(["a"]),
    },
  });
  const neutral = await reportFor(pairs, {
    index: {
      "exchange-original": answer(["b", "a"]),
      "exchange-paraphrase": answer(["a", "b"]),
    },
    plain: {
      "exchange-original": answer(["a"]),
      "exchange-paraphrase": answer(["a"]),
    },
  });
  const result = compareNameLossByParaphrase(original, neutral).pairs[0];
  assert.equal(result.index.change, "unchanged");
  assert.deepEqual(result.index.original.sharedAcceptableIds, ["a", "b"]);
  assert.deepEqual(result.index.neutral.sharedAcceptableIds, ["b", "a"]);
  assert.equal(result.index.rankDelta, 0);
});

test("reports shared acceptable IDs lost and gained in a swap", async () => {
  const pairs = [{ id: "swap", acceptable: ["a", "b"] }];
  const original = await reportFor(pairs, {
    index: {
      "swap-original": answer(["a"]),
      "swap-paraphrase": answer(["a"]),
    },
    plain: {
      "swap-original": answer(["a"]),
      "swap-paraphrase": answer(["a"]),
    },
  });
  const neutral = await reportFor(pairs, {
    index: {
      "swap-original": answer(["b"]),
      "swap-paraphrase": answer(["b"]),
    },
    plain: {
      "swap-original": answer(["a"]),
      "swap-paraphrase": answer(["a"]),
    },
  });

  const result = compareNameLossByParaphrase(original, neutral).pairs[0];
  assert.equal(result.index.change, "unchanged");
  assert.deepEqual(result.index.lostSharedIds, ["a"]);
  assert.deepEqual(result.index.gainedSharedIds, ["b"]);
  assert.deepEqual(result.plain.lostSharedIds, []);
  assert.deepEqual(result.plain.gainedSharedIds, []);
});

test("reports a partial loss while another shared acceptable ID remains", async () => {
  const pairs = [{ id: "partial", acceptable: ["a", "b"] }];
  const original = await reportFor(pairs, {
    index: {
      "partial-original": answer(["a", "b"]),
      "partial-paraphrase": answer(["a", "b"]),
    },
    plain: {
      "partial-original": answer(["a", "b"]),
      "partial-paraphrase": answer(["a", "b"]),
    },
  });
  const neutral = await reportFor(pairs, {
    index: {
      "partial-original": answer(["a"]),
      "partial-paraphrase": answer(["a"]),
    },
    plain: {
      "partial-original": answer(["a", "b"]),
      "partial-paraphrase": answer(["a", "b"]),
    },
  });

  const result = compareNameLossByParaphrase(original, neutral).pairs[0];
  assert.equal(result.index.change, "unchanged");
  assert.deepEqual(result.index.lostSharedIds, ["b"]);
  assert.deepEqual(result.index.gainedSharedIds, []);
});

test("reports an index stable-answer regression and keeps incomplete pairs separate", async () => {
  const pairs = [
    { id: "regression", acceptable: ["a", "b"] },
    { id: "missing", acceptable: ["a"], missing: "paraphrase" },
  ];
  const original = await reportFor(pairs, {
    index: {
      "regression-original": answer(["a", "b"]),
      "regression-paraphrase": answer(["a", "b"]),
      "missing-original": answer(["a"]),
    },
    plain: {
      "regression-original": answer(["a"]),
      "regression-paraphrase": answer(["a"]),
      "missing-original": answer(["a"]),
    },
  });
  const neutral = await reportFor(pairs, {
    index: {
      "regression-original": answer(["a"], "abcdefgh"),
      "regression-paraphrase": answer(["b"], "abcdefgh"),
      "missing-original": answer(["a"]),
    },
    plain: {
      "regression-original": answer(["a"], "abcdefgh"),
      "regression-paraphrase": answer(["a"], "abcdefgh"),
      "missing-original": answer(["a"]),
    },
  });
  const result = compareNameLossByParaphrase(original, neutral);
  assert.equal(result.totals.indexLost, 1);
  assert.equal(result.totals.indexSplitAnswers, 1);
  assert.equal(result.pairs[0].index.tokenDeltas.total, 2);
  assert.equal(result.pairs[0].plain.tokenDeltas.total, 2);
  assert.deepEqual(result.incompletePairs, [
    {
      pairId: "missing",
      originalMissing: "paraphrase",
      neutralMissing: "paraphrase",
    },
  ]);
});

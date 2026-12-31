import assert from "node:assert/strict";
import test from "node:test";
import { comparePairedSearches } from "../packages/core/src/paired-search-report.ts";
import {
  computePairedUncertainty,
  pairedUncertaintyMarkdown,
} from "../packages/core/src/comparison-paired-uncertainty.ts";

// Synthetic fixture builder for offline unit tests (not a real benchmark).
function makePair(pairId, spec) {
  const result = {
    pairId,
    acceptableIds: spec.acceptableIds ?? ["target"],
  };
  if (spec.original !== undefined) {
    result.original = {
      index: {
        id: spec.original.indexId ?? `${pairId}-orig`,
        hit: spec.original.indexHit,
        ids: spec.original.indexHit ? ["target"] : ["miss"],
        tokens: spec.original.indexTokens,
      },
      plain: {
        id: spec.original.plainId ?? `${pairId}-orig`,
        hit: spec.original.plainHit,
        ids: spec.original.plainHit ? ["target"] : ["miss"],
        tokens: spec.original.plainTokens,
      },
    };
  }
  if (spec.paraphrase !== undefined) {
    result.paraphrase = {
      index: {
        id: spec.paraphrase.indexId ?? `${pairId}-para`,
        hit: spec.paraphrase.indexHit,
        ids: spec.paraphrase.indexHit ? ["target"] : ["miss"],
        tokens: spec.paraphrase.indexTokens,
      },
      plain: {
        id: spec.paraphrase.plainId ?? `${pairId}-para`,
        hit: spec.paraphrase.plainHit,
        ids: spec.paraphrase.plainHit ? ["target"] : ["miss"],
        tokens: spec.paraphrase.plainTokens,
      },
    };
  }
  return result;
}

function makeReport(pairs) {
  return {
    pairs,
    missingPartners: [],
    totals: {
      pairs: pairs.filter((pair) => pair.original && pair.paraphrase).length,
      missingPartners: pairs.filter(
        (pair) => !pair.original || !pair.paraphrase,
      ).length,
      indexTokenDelta: 0,
      plainTokenDelta: 0,
      indexRegressions: 0,
      plainRegressions: 0,
    },
  };
}

test("synthetic all-ties report yields zero difference and zero-width interval", () => {
  const report = makeReport([
    makePair("job-a", {
      original: {
        indexHit: true,
        indexTokens: 120,
        plainHit: true,
        plainTokens: 120,
      },
      paraphrase: {
        indexHit: false,
        indexTokens: 80,
        plainHit: false,
        plainTokens: 80,
      },
    }),
    makePair("job-b", {
      original: {
        indexHit: true,
        indexTokens: 100,
        plainHit: true,
        plainTokens: 100,
      },
      paraphrase: {
        indexHit: true,
        indexTokens: 100,
        plainHit: true,
        plainTokens: 100,
      },
    }),
    makePair("job-c", {
      original: {
        indexHit: false,
        indexTokens: 60,
        plainHit: false,
        plainTokens: 60,
      },
      paraphrase: {
        indexHit: false,
        indexTokens: 60,
        plainHit: false,
        plainTokens: 60,
      },
    }),
  ]);

  const result = computePairedUncertainty(report, {
    resamples: 500,
    confidenceLevel: 0.95,
    seed: 42,
  });

  assert.equal(result.samplingUnit, "complete-job-pair");
  assert.equal(result.completePairCount, 3);
  assert.equal(result.completeWordingCount, 6);
  assert.equal(result.incompletePairCount, 0);
  assert.equal(result.sampleStatus, "small-sample");
  assert.equal(result.isSmallSample, true);
  assert.equal(result.hitRateDiff.mean, 0);
  assert.equal(result.hitRateDiff.interval.lower, 0);
  assert.equal(result.hitRateDiff.interval.upper, 0);
  assert.equal(result.tokenCostDiff.mean, 0);
  assert.equal(result.tokenCostDiff.interval.lower, 0);
  assert.equal(result.tokenCostDiff.interval.upper, 0);
  assert.deepEqual(result.regressions.indexHitRateWorsePairIds, []);
  assert.deepEqual(result.regressions.indexTokenCostHigherPairIds, []);
  assert.deepEqual(result.regressions.indexWorseThanPlainJobIds, []);
  // Both index and plain regressed on job-a paraphrase wording.
  assert.deepEqual(result.regressions.indexParaphraseRegressionPairIds, [
    "job-a",
  ]);
  assert.deepEqual(result.regressions.plainParaphraseRegressionPairIds, [
    "job-a",
  ]);
});

test("synthetic mixed wins and losses keeps wordings paired and records regression IDs", async () => {
  const jobs = [
    // win-both: index hits both (+1.0), index cheaper (-10 tokens/wording)
    {
      id: "w1-o",
      pairId: "win-both",
      wording: "original",
      query: "w1-o",
      acceptableIds: ["a"],
    },
    {
      id: "w1-p",
      pairId: "win-both",
      wording: "paraphrase",
      query: "w1-p",
      acceptableIds: ["a"],
    },
    // loss-para: index hits orig, misses paraphrase; plain hits both (-0.5), index costlier (+20 tokens/wording)
    {
      id: "l1-o",
      pairId: "loss-para",
      wording: "original",
      query: "l1-o",
      acceptableIds: ["b"],
    },
    {
      id: "l1-p",
      pairId: "loss-para",
      wording: "paraphrase",
      query: "l1-p",
      acceptableIds: ["b"],
    },
    // loss-both: index misses both, plain hits both (-1.0), index costlier (+30 tokens/wording)
    {
      id: "l2-o",
      pairId: "loss-both",
      wording: "original",
      query: "l2-o",
      acceptableIds: ["c"],
    },
    {
      id: "l2-p",
      pairId: "loss-both",
      wording: "paraphrase",
      query: "l2-p",
      acceptableIds: ["c"],
    },
    // tie-split: index hits orig only, plain hits para only (0.0), same tokens (0)
    {
      id: "t1-o",
      pairId: "tie-split",
      wording: "original",
      query: "t1-o",
      acceptableIds: ["d"],
    },
    {
      id: "t1-p",
      pairId: "tie-split",
      wording: "paraphrase",
      query: "t1-p",
      acceptableIds: ["d"],
    },
    // incomplete partner: must be excluded from paired denominator and resampling
    {
      id: "inc-o",
      pairId: "only-orig",
      wording: "original",
      query: "inc-o",
      acceptableIds: ["e"],
    },
  ];

  // estimateItemSize uses ~4 chars per token; use exact multiples of 4 chars.
  const tok = (n) => "x".repeat(n * 4);
  const indexAnswers = {
    "w1-o": { ids: ["a"], text: tok(40) },
    "w1-p": { ids: ["a"], text: tok(40) },
    "l1-o": { ids: ["b"], text: tok(70) },
    "l1-p": { ids: ["miss"], text: tok(70) },
    "l2-o": { ids: ["miss"], text: tok(80) },
    "l2-p": { ids: ["miss"], text: tok(80) },
    "t1-o": { ids: ["d"], text: tok(50) },
    "t1-p": { ids: ["miss"], text: tok(50) },
    "inc-o": { ids: ["e"], text: tok(10) },
  };
  const plainAnswers = {
    "w1-o": { ids: ["miss"], text: tok(50) },
    "w1-p": { ids: ["miss"], text: tok(50) },
    "l1-o": { ids: ["b"], text: tok(50) },
    "l1-p": { ids: ["b"], text: tok(50) },
    "l2-o": { ids: ["c"], text: tok(50) },
    "l2-p": { ids: ["c"], text: tok(50) },
    "t1-o": { ids: ["miss"], text: tok(50) },
    "t1-p": { ids: ["d"], text: tok(50) },
    "inc-o": { ids: ["miss"], text: tok(90) },
  };

  const paired = await comparePairedSearches(
    jobs,
    async (q) => indexAnswers[q],
    async (q) => plainAnswers[q],
  );
  const result = computePairedUncertainty(paired, {
    resamples: 1000,
    confidenceLevel: 0.95,
    seed: 12345,
  });

  // Mean hitRateDiff = (+1.0 + -0.5 + -1.0 + 0.0) / 4 = -0.125
  assert.equal(result.completePairCount, 4);
  assert.equal(result.completeWordingCount, 8);
  assert.equal(result.incompletePairCount, 1);
  assert.equal(result.hitRateDiff.mean, -0.125);
  assert.equal(result.hitRateDiff.min, -1);
  assert.equal(result.hitRateDiff.max, 1);
  assert.ok(result.hitRateDiff.interval.lower <= result.hitRateDiff.mean);
  assert.ok(result.hitRateDiff.interval.upper >= result.hitRateDiff.mean);
  assert.ok(result.hitRateDiff.interval.lower >= -1);
  assert.ok(result.hitRateDiff.interval.upper <= 1);

  // Mean tokenCostDiff = (-10 + 20 + 30 + 0) / 4 = +10
  assert.equal(result.tokenCostDiff.mean, 10);
  assert.equal(result.tokenCostDiff.min, -10);
  assert.equal(result.tokenCostDiff.max, 30);
  assert.ok(result.tokenCostDiff.interval.lower <= result.tokenCostDiff.mean);
  assert.ok(result.tokenCostDiff.interval.upper >= result.tokenCostDiff.mean);

  // Regressions are sorted and omit incomplete pair only-orig.
  assert.deepEqual(result.regressions.indexHitRateWorsePairIds, [
    "loss-both",
    "loss-para",
  ]);
  assert.deepEqual(result.regressions.indexTokenCostHigherPairIds, [
    "loss-both",
    "loss-para",
  ]);
  assert.deepEqual(result.regressions.indexParaphraseRegressionPairIds, [
    "loss-para",
    "tie-split",
  ]);
  assert.deepEqual(result.regressions.plainParaphraseRegressionPairIds, []);
  assert.deepEqual(result.regressions.indexWorseThanPlainJobIds, [
    "l1-p",
    "l2-o",
    "l2-p",
    "t1-p",
  ]);
  assert.deepEqual(result.incompletePairs, [
    { pairId: "only-orig", missing: "paraphrase" },
  ]);
  assert.ok(
    result.warnings.some((line) => line.includes("1 incomplete pair(s)")),
  );
  assert.ok(result.warnings.some((line) => line.includes("Small sample")));

  const md = pairedUncertaintyMarkdown(result);
  assert.match(md, /HOLD pending #186, #83/);
  assert.match(md, /Synthetic or small-sample intervals/);
  assert.match(md, /`"loss-both"`, `"loss-para"`/);
  assert.match(md, /`"l1-p"`, `"l2-o"`, `"l2-p"`, `"t1-p"`/);
  assert.match(md, /`"only-orig"`: missing paraphrase/);
});

test("no complete pairs omits intervals and reports incomplete pairs separately", () => {
  const empty = computePairedUncertainty(makeReport([]), { resamples: 2 });
  assert.doesNotMatch(empty.warnings.join("\n"), /Too few bootstrap resamples/);
  assert.equal(empty.completePairCount, 0);
  assert.equal(empty.completeWordingCount, 0);
  assert.equal(empty.incompletePairCount, 0);
  assert.equal(empty.sampleStatus, "no-complete-pairs");
  assert.equal(empty.isSmallSample, true);
  assert.equal(empty.hitRateDiff.mean, null);
  assert.equal(empty.hitRateDiff.interval, null);
  assert.equal(empty.tokenCostDiff.mean, null);
  assert.equal(empty.tokenCostDiff.interval, null);

  const onlyIncomplete = computePairedUncertainty(
    makeReport([
      makePair("miss-para", {
        original: {
          indexHit: true,
          indexTokens: 10,
          plainHit: false,
          plainTokens: 20,
        },
      }),
      makePair("miss-orig", {
        paraphrase: {
          indexHit: false,
          indexTokens: 30,
          plainHit: true,
          plainTokens: 15,
        },
      }),
      makePair("miss-both", {}),
    ]),
  );

  assert.equal(onlyIncomplete.completePairCount, 0);
  assert.equal(onlyIncomplete.incompletePairCount, 3);
  assert.equal(onlyIncomplete.sampleStatus, "no-complete-pairs");
  assert.equal(onlyIncomplete.hitRateDiff.interval, null);
  assert.equal(onlyIncomplete.tokenCostDiff.interval, null);
  assert.deepEqual(onlyIncomplete.incompletePairs, [
    { pairId: "miss-both", missing: "both" },
    { pairId: "miss-orig", missing: "original" },
    { pairId: "miss-para", missing: "paraphrase" },
  ]);
  assert.deepEqual(onlyIncomplete.regressions.indexWorseThanPlainJobIds, []);
  const md = pairedUncertaintyMarkdown(onlyIncomplete);
  assert.match(md, /no-complete-pairs/);
  assert.match(md, /`"miss-both"`: missing both/);
  assert.match(md, /`"miss-orig"`: missing original/);
  assert.match(md, /`"miss-para"`: missing paraphrase/);
});

test("single complete pair produces degenerate interval and explicit warning", () => {
  const report = makeReport([
    makePair("only-one", {
      original: {
        indexHit: true,
        indexTokens: 40,
        plainHit: false,
        plainTokens: 60,
      },
      paraphrase: {
        indexHit: true,
        indexTokens: 50,
        plainHit: false,
        plainTokens: 70,
      },
    }),
  ]);

  const result = computePairedUncertainty(report, {
    resamples: 300,
    seed: 7,
  });

  assert.equal(result.completePairCount, 1);
  assert.equal(result.sampleStatus, "single-pair");
  assert.equal(result.isSmallSample, true);
  assert.equal(result.hitRateDiff.mean, 1);
  assert.equal(result.hitRateDiff.interval.lower, 1);
  assert.equal(result.hitRateDiff.interval.upper, 1);
  assert.equal(result.tokenCostDiff.mean, -20);
  assert.equal(result.tokenCostDiff.interval.lower, -20);
  assert.equal(result.tokenCostDiff.interval.upper, -20);
  assert.ok(result.warnings.some((w) => w.includes("degenerate interval")));
});

function balancedReport() {
  const jobs = Array.from({ length: 10 }, (_, i) =>
    ["original", "paraphrase"].map((wording) => ({
      id: `${i}-${wording}`,
      pairId: String(i),
      wording,
      query: `${i}-${wording}`,
      acceptableIds: [i < 5 ? "index" : "plain"],
    })),
  ).flat();
  return comparePairedSearches(
    jobs,
    async () => ({ ids: ["index"], text: "hit" }),
    async () => ({ ids: ["plain"], text: "hit" }),
  );
}

test("one resample cannot define an interval for ten balanced pairs", async () => {
  const report = await balancedReport();
  for (const seed of [1, 3]) {
    assert.throws(
      () => computePairedUncertainty(report, { resamples: 1, seed }),
      { name: "RangeError", message: /resamples.*at least 2/ },
    );
  }
});

test("two draws warn in the report and Markdown even for ten balanced pairs", async () => {
  const report = await balancedReport();
  for (const seed of [undefined, 3, 5]) {
    const result = computePairedUncertainty(report, { resamples: 2, seed });
    assert.equal(result.sampleStatus, "ok");
    assert.equal(result.hitRateDiff.mean, 0);
    const { lower, upper, resamples } = result.hitRateDiff.interval;
    assert.equal(resamples, 2);
    // Preserve the actual percentiles, even when both fall on one side of zero.
    assert.ok(seed === 3 ? lower > 0 : upper < 0);
    assert.equal(result.warnings.length, 1);
    assert.match(
      result.warnings[0],
      /Too few bootstrap resamples.*2.*95%.*tail/,
    );
    const markdown = pairedUncertaintyMarkdown(result);
    assert.ok(markdown.includes(`- ${result.warnings[0]}`));
    assert.match(markdown, /\| Interval \| Sample status \|/);
  }
});

test("the warning threshold is one expected draw per tail at the requested confidence", async () => {
  const report = await balancedReport();
  for (const [confidenceLevel, minimum] of [
    [0.33333333333333337, 4], // Three draws fall just short of one per tail.
    [0.9, 20],
    [0.95, 40],
    [0.99, 200],
  ]) {
    const below = computePairedUncertainty(report, {
      confidenceLevel,
      resamples: minimum - 1,
    });
    assert.match(below.warnings.join("\n"), /Too few bootstrap resamples/);
    const at = computePairedUncertainty(report, {
      confidenceLevel,
      resamples: minimum,
    });
    assert.deepEqual(at.warnings, []);
  }
});

function hitsReport(
  pairCount,
  hits,
  indexWins,
  { idWidth = 1, bothWordings = false } = {},
) {
  const jobs = Array.from({ length: pairCount }, (_, i) => {
    const pairId = String(i).padStart(idWidth, "0");
    return ["original", "paraphrase"].map((wording) => ({
      id: `${pairId}-${wording}`,
      pairId,
      wording,
      query:
        i < hits && (bothWordings || wording === "original")
          ? "target"
          : "miss",
      acceptableIds: ["target"],
    }));
  }).flat();
  // Make the token difference track the hit difference for both metrics.
  const search = async (query) => ({
    ids: [query],
    text: query === "target" ? "two hits" : "text",
  });
  const miss = async () => ({ ids: [], text: "text" });
  return indexWins
    ? comparePairedSearches(jobs, search, miss)
    : comparePairedSearches(jobs, miss, search);
}

test("integer percentile ranks retain a zero observation in both search directions", async () => {
  for (const indexWins of [true, false]) {
    const report = await hitsReport(10, 3, indexWins, { bothWordings: true });
    // In order from the tie end, draws 0 through 25 are zero and draw 26 has magnitude 0.1.
    const result = computePairedUncertainty(report, {
      seed: 11,
      resamples: 1001,
      confidenceLevel: 0.95,
    });
    assert.deepEqual(result.warnings, []);
    const bounds = indexWins ? [0, 0.6] : [-0.6, 0];
    const markdown = pairedUncertaintyMarkdown(result);
    for (const [label, metric] of [
      ["Hit rate", result.hitRateDiff],
      ["Estimated tokens per wording", result.tokenCostDiff],
    ]) {
      const { lower, upper } = metric.interval;
      assert.deepEqual([lower, upper], bounds);
      const row = markdown
        .split("\n")
        .find((line) => line.startsWith(`| ${label} |`));
      assert.ok(row.endsWith(`| [${bounds.join(", ")}] | ok |`), row);
    }
  }
});

for (const swapped of [false, true]) {
  const bounds = swapped ? [-239, 0] : [0, 239];
  test(`interpolating across zero gives token bounds [${bounds.join(", ")}] in the report and Markdown`, async () => {
    const jobs = Array.from({ length: 10 }, (_, i) =>
      ["original", "paraphrase"].map((wording) => ({
        id: `${i}-${wording}`,
        pairId: String(i),
        wording,
        query: String(i),
        acceptableIds: ["target"],
      })),
    ).flat();
    const answer = (tokens) => ({
      ids: ["target"],
      text: "x".repeat(4 * tokens),
    });
    const variable = async (query) => answer(Number(query) < 3 ? 401 : 1);
    const constant = async () => answer(2);
    const report = swapped
      ? await comparePairedSearches(jobs, constant, variable)
      : await comparePairedSearches(jobs, variable, constant);

    // Rank 25.025 gives (-1 * 975 + 39 * 25) / 1000, exactly zero.
    const result = computePairedUncertainty(report, {
      seed: 11,
      resamples: 1002,
      confidenceLevel: 0.95,
    });
    assert.deepEqual(result.warnings, []);
    const { lower, upper } = result.tokenCostDiff.interval;
    assert.deepEqual([lower, upper], bounds);
    const row = pairedUncertaintyMarkdown(result)
      .split("\n")
      .find((line) => line.startsWith("| Estimated tokens per wording |"));
    assert.ok(row.endsWith(`| [${bounds.join(", ")}] | ok |`), row);
  });
}

function threePairReport(tokenDeltas) {
  const tie = {
    indexHit: false,
    plainHit: false,
    indexTokens: 1,
    plainTokens: 1,
  };
  const pairs = tokenDeltas.map((delta, i) =>
    makePair(String(i), {
      original: {
        indexHit: delta > 0,
        plainHit: delta < 0,
        indexTokens: 1 + Math.max(0, delta),
        plainTokens: 1 + Math.max(0, -delta),
      },
      paraphrase: tie,
    }),
  );
  return makeReport(pairs);
}

test("fractional draw means cancel before division by the wording count", () => {
  // Seed 6 draws totals of -2 and 23 across six wordings. With rank 0.08
  // the lower numerator is -2 * 92 + 23 * 8, exactly zero.
  const report = threePairReport([-9, 16, 16]);
  const result = computePairedUncertainty(report, {
    seed: 6,
    resamples: 2,
    confidenceLevel: 0.84,
  });
  const { lower, upper } = result.tokenCostDiff.interval;
  assert.deepEqual([lower, upper], [0, 3.5]);
});

test("interpolation across zero preserves tiny nonzero bounds for both metrics", () => {
  // Seed 6 draws totals of -1 and 1 across six wordings.
  const report = threePairReport([-1, 1, 1]);
  const result = computePairedUncertainty(report, {
    seed: 6,
    resamples: 2,
    confidenceLevel: 3e-17,
  });
  for (const metric of [result.hitRateDiff, result.tokenCostDiff]) {
    const { lower, upper } = metric.interval;
    assert.deepEqual([lower, upper], [-5e-18, 5e-18]);
  }
});

test("fractional ranks interpolate symmetrically even just past a zero observation", async () => {
  for (const indexWins of [true, false]) {
    const report = await hitsReport(10, 3, indexWins, { bothWordings: true });
    for (const [confidenceLevel, weight] of [
      [0.949, 0.5], // Rank 25.5
      [0.9499999999999998, 1e-13], // Rank 25.0000000000001
    ]) {
      const result = computePairedUncertainty(report, {
        seed: 11,
        resamples: 1001,
        confidenceLevel,
      });
      for (const metric of [result.hitRateDiff, result.tokenCostDiff]) {
        const { lower, upper } = metric.interval;
        assert.equal(indexWins ? lower : -upper, 0.1 * weight);
      }
    }
  }
});

test("Markdown preserves hit-rate intervals just above and below zero", async () => {
  for (const indexWins of [true, false]) {
    const report = await hitsReport(100, 5, indexWins, { idWidth: 4 });
    const result = computePairedUncertainty(report, {
      resamples: 202,
      confidenceLevel: 0.99,
    });
    assert.deepEqual(result.warnings, []);
    const { lower, upper } = result.hitRateDiff.interval;
    const nearZero = indexWins ? lower : -upper;
    assert.ok(Math.abs(nearZero - 0.000025) < 1e-15);
    const row = pairedUncertaintyMarkdown(result)
      .split("\n")
      .find((line) => line.startsWith("| Hit rate |"));
    assert.ok(row.endsWith(`| [${lower}, ${upper}] | ok |`), row);
  }
});

test("Markdown preserves small nonzero token means, ranges and bounds", () => {
  for (const delta of [0.000025, -0.000025]) {
    const wording = {
      indexHit: true,
      plainHit: true,
      indexTokens: Math.max(delta, 0),
      plainTokens: Math.max(-delta, 0),
    };
    const pair = makePair("a", { original: wording, paraphrase: wording });
    const result = computePairedUncertainty(makeReport([pair]));
    const range = `[${delta}, ${delta}]`;
    assert.ok(
      pairedUncertaintyMarkdown(result).includes(
        `| Estimated tokens per wording | ${delta} | ${range} | ${range} | single-pair |`,
      ),
    );
  }
});

test("nearby percentiles stay ordered between distinct bootstrap means", async () => {
  for (const indexWins of [false, true]) {
    const report = await hitsReport(10, 2, indexWins);
    const result = computePairedUncertainty(report, {
      resamples: 2,
      confidenceLevel: 1e-16,
    });
    const { lower, upper } = result.hitRateDiff.interval;
    // The two draws have one and two hits across twenty wordings.
    const midpoint = indexWins ? 0.075 : -0.075;
    assert.ok(Math.abs(lower - midpoint) < 1e-15);
    assert.ok(Math.abs(upper - midpoint) < 1e-15);
    assert.ok(lower <= upper, `${lower} > ${upper}`);
  }
});

test("percentiles approaching the middle draw stay on their own side of it", async () => {
  for (const indexWins of [true, false]) {
    const report = await hitsReport(9, 4, indexWins, { bothWordings: true });
    const result = computePairedUncertainty(report, {
      resamples: 3,
      seed: 449,
      confidenceLevel: 1e-17,
    });
    // The median has six hits. Interpolation from one hit must not overshoot it.
    const median = (indexWins ? 6 : -6) / 9;
    const { lower, upper } = result.hitRateDiff.interval;
    assert.ok(lower <= median && median <= upper, `[${lower}, ${upper}]`);
  }
});

test("tied bootstrap means preserve exact token bounds at 90% confidence", () => {
  const wording = (indexTokens) => ({
    indexHit: true,
    plainHit: true,
    indexTokens,
    plainTokens: 1,
  });
  const pair = makePair("a", { original: wording(4), paraphrase: wording(5) });
  const options = { resamples: 4, confidenceLevel: 0.9, seed: 10 };
  const single = computePairedUncertainty(makeReport([pair]), options);
  assert.equal(single.tokenCostDiff.mean, 3.5);
  assert.equal(single.tokenCostDiff.interval.lower, 3.5);
  assert.equal(single.tokenCostDiff.interval.upper, 3.5);

  // This seed draws each extreme twice, so both quantiles fall on ties.
  const other = makePair("b", { original: wording(6), paraphrase: wording(7) });
  const mixed = computePairedUncertainty(makeReport([pair, other]), options);
  assert.match(mixed.warnings.join("\n"), /Small sample/);
  assert.match(mixed.warnings.join("\n"), /Too few bootstrap resamples/);
  assert.equal(mixed.tokenCostDiff.interval.lower, 3.5);
  assert.equal(mixed.tokenCostDiff.interval.upper, 5.5);
});

test("results are deterministic under input reordering and seed changes", () => {
  const pairA = makePair("alpha", {
    original: {
      indexHit: true,
      indexTokens: 30,
      plainHit: false,
      plainTokens: 40,
    },
    paraphrase: {
      indexHit: false,
      indexTokens: 50,
      plainHit: true,
      plainTokens: 45,
    },
  });
  const pairB = makePair("beta", {
    original: {
      indexHit: false,
      indexTokens: 80,
      plainHit: true,
      plainTokens: 60,
    },
    paraphrase: {
      indexHit: false,
      indexTokens: 70,
      plainHit: false,
      plainTokens: 60,
    },
  });
  const pairC = makePair("gamma", {
    original: {
      indexHit: true,
      indexTokens: 20,
      plainHit: true,
      plainTokens: 50,
    },
    paraphrase: {
      indexHit: true,
      indexTokens: 25,
      plainHit: false,
      plainTokens: 55,
    },
  });
  const incomplete = makePair("delta", {
    original: {
      indexHit: true,
      indexTokens: 10,
      plainHit: true,
      plainTokens: 10,
    },
  });

  const order1 = [pairA, pairB, pairC, incomplete];
  const order2 = [incomplete, pairC, pairA, pairB];
  const snapshotBefore = structuredClone(order2);

  const opts = { resamples: 400, confidenceLevel: 0.9, seed: 99 };
  const r1 = computePairedUncertainty(makeReport(order1), opts);
  const r2 = computePairedUncertainty(makeReport(order2), opts);
  assert.deepEqual(r1, r2);
  // Input array and nested objects are not mutated.
  assert.deepEqual(order2, snapshotBefore);

  // Larger synthetic sample meeting smallSampleThreshold reports ok status.
  const largePairs = Array.from({ length: 10 }, (_, idx) =>
    makePair(`p-${String(idx).padStart(2, "0")}`, {
      original: {
        indexHit: idx % 2 === 0,
        indexTokens: 40 + idx,
        plainHit: idx % 3 === 0,
        plainTokens: 50,
      },
      paraphrase: {
        indexHit: idx % 2 === 0,
        indexTokens: 45 + idx,
        plainHit: idx % 4 === 0,
        plainTokens: 55,
      },
    }),
  );
  const large = computePairedUncertainty(makeReport(largePairs), {
    resamples: 200,
    seed: 1,
    smallSampleThreshold: 10,
  });
  assert.equal(large.sampleStatus, "ok");
  assert.equal(large.isSmallSample, false);
  assert.deepEqual(large.warnings, []);
});

test("rejects invalid report shapes and invalid resampling options", () => {
  const valid = makeReport([
    makePair("p1", {
      original: {
        indexHit: true,
        indexTokens: 10,
        plainHit: true,
        plainTokens: 10,
      },
      paraphrase: {
        indexHit: true,
        indexTokens: 10,
        plainHit: true,
        plainTokens: 10,
      },
    }),
  ]);

  assert.throws(() => computePairedUncertainty(null), TypeError);
  assert.throws(() => computePairedUncertainty({ pairs: "bad" }), TypeError);
  assert.throws(
    () =>
      computePairedUncertainty(
        makeReport([valid.pairs[0], structuredClone(valid.pairs[0])]),
      ),
    /repeated pairId/,
  );
  assert.throws(
    () => computePairedUncertainty(valid, { resamples: 0 }),
    RangeError,
  );
  assert.throws(
    () => computePairedUncertainty(valid, { confidenceLevel: 1 }),
    RangeError,
  );
  assert.throws(
    () => computePairedUncertainty(valid, { confidenceLevel: 0 }),
    RangeError,
  );
  assert.throws(
    () => computePairedUncertainty(valid, { seed: 1.5 }),
    RangeError,
  );
  assert.throws(
    () => computePairedUncertainty(valid, { smallSampleThreshold: 0 }),
    RangeError,
  );
  assert.throws(
    () =>
      computePairedUncertainty(
        makeReport([
          makePair("bad-tokens", {
            original: {
              indexHit: true,
              indexTokens: -1,
              plainHit: true,
              plainTokens: 10,
            },
          }),
        ]),
      ),
    RangeError,
  );
});

test("Markdown distinguishes a pair named None, comma-containing job IDs and empty lists", async () => {
  const jobs = ["original", "paraphrase"].map((wording, i) => ({
    id: i === 0 ? "a, b" : "c",
    pairId: "None",
    wording,
    query: wording,
    acceptableIds: ["target"],
  }));
  const paired = await comparePairedSearches(
    jobs,
    async () => ({ ids: [], text: "miss" }),
    async () => ({ ids: ["target"], text: "hit" }),
  );
  const result = computePairedUncertainty(paired);
  assert.equal(result.hitRateDiff.mean, -1);
  const lines = pairedUncertaintyMarkdown(result).split("\n");
  assert.ok(
    lines.includes(
      '- Pairs where index hit rate is worse than plain: `"None"`',
    ),
  );
  assert.ok(
    lines.includes(
      '- Complete-pair wording job IDs where plain hit and index missed: `"a, b"`, `"c"`',
    ),
  );
  assert.ok(
    lines.includes("- Pairs where index regressed on paraphrase: None"),
  );
});

test("Markdown keeps special characters literal and IDs on one line even for incomplete pairs", () => {
  const id = 'a, "b"\r\n**bold** [x](y) `` | <tag>\u2028end';
  const loss = {
    indexHit: false,
    plainHit: true,
    indexTokens: 2,
    plainTokens: 1,
  };
  const result = computePairedUncertainty(
    makeReport([
      makePair(id, { original: loss, paraphrase: loss }),
      makePair(id + "?", { original: loss }),
    ]),
  );
  const lines = pairedUncertaintyMarkdown(result).split("\n");
  assert.ok(
    lines.includes(
      '- Pairs where index token cost is higher than plain: ```"a, \\"b\\"\\r\\n**bold** [x](y) `` | <tag>\\u2028end"```',
    ),
  );
  assert.ok(
    lines.includes(
      '- ```"a, \\"b\\"\\r\\n**bold** [x](y) `` | <tag>\\u2028end?"```: missing paraphrase',
    ),
  );
});

test("Markdown preserves confidence percentages near both excluded endpoints", () => {
  const hit = {
    indexHit: true,
    plainHit: true,
    indexTokens: 1,
    plainTokens: 1,
  };
  const report = makeReport([
    makePair("p", { original: hit, paraphrase: hit }),
  ]);
  for (const [confidenceLevel, expected] of [
    [0.9999, "99.99%"],
    [0.0001, "0.01%"],
    [0.9999999999999999, "99.99999999999999%"],
    [1e-10, "0.00000001%"],
    [0.29, "29%"],
  ]) {
    const result = computePairedUncertainty(report, { confidenceLevel });
    assert.ok(
      pairedUncertaintyMarkdown(result).includes(`, ${expected} interval,`),
      expected,
    );
  }
});

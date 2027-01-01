import assert from "node:assert/strict";
import test from "node:test";
import { compareItemEstimateSelection } from "../packages/core/src/estimate-measurement-selection.ts";

function referenceEstimateTokens(context) {
  return Math.ceil(Array.from(context).length / 4);
}

function referenceDistribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianEstimatedTokens =
    sorted.length === 0
      ? null
      : sorted.length % 2 === 1
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2;
  return {
    itemCount: sorted.length,
    estimatedTokens: sorted.reduce((sum, value) => sum + value, 0),
    medianEstimatedTokens,
    maximumEstimatedTokens: sorted.length === 0 ? null : sorted.at(-1),
  };
}

function referenceSelection(observations, bandEdges) {
  const bySourceMap = new Map();
  for (const obs of observations) {
    const list = bySourceMap.get(obs.source) ?? [];
    list.push({
      estimatedTokens: referenceEstimateTokens(obs.context),
      measured: obs.measuredTokens !== null && obs.measuredTokens !== undefined,
    });
    bySourceMap.set(obs.source, list);
  }

  const boundaries = [0, ...bandEdges];
  const bySource = [...bySourceMap.keys()].sort().map((source) => {
    const items = bySourceMap.get(source);
    const measuredValues = items
      .filter((item) => item.measured)
      .map((item) => item.estimatedTokens);
    const unmeasuredValues = items
      .filter((item) => !item.measured)
      .map((item) => item.estimatedTokens);
    const measured = referenceDistribution(measuredValues);
    const unmeasured = referenceDistribution(unmeasuredValues);
    const totalEstimatedTokens =
      measured.estimatedTokens + unmeasured.estimatedTokens;
    const bands = boundaries.map((lowerInclusive, index) => {
      const upperExclusive = bandEdges[index] ?? null;
      let measuredCount = 0;
      let unmeasuredCount = 0;
      for (const value of measuredValues) {
        if (
          value >= lowerInclusive &&
          (upperExclusive === null || value < upperExclusive)
        ) {
          measuredCount += 1;
        }
      }
      for (const value of unmeasuredValues) {
        if (
          value >= lowerInclusive &&
          (upperExclusive === null || value < upperExclusive)
        ) {
          unmeasuredCount += 1;
        }
      }
      return {
        lowerInclusive,
        upperExclusive,
        measuredCount,
        unmeasuredCount,
        hasMeasuredExample: measuredCount > 0,
      };
    });
    return {
      source,
      measured,
      unmeasured,
      estimatedTokenMeasurementShare:
        totalEstimatedTokens === 0
          ? null
          : measured.estimatedTokens / totalEstimatedTokens,
      bands,
    };
  });
  return { bySource };
}

function assertReconcilesAndNoLeak(report, observations) {
  const serialized = JSON.stringify(report);
  for (const obs of observations) {
    assert.equal(serialized.includes(obs.id), false);
    if (obs.context.length > 0) {
      assert.equal(serialized.includes(obs.context), false);
    }
  }
  for (const group of report.bySource) {
    let measuredSum = 0;
    let unmeasuredSum = 0;
    for (const band of group.bands) {
      measuredSum += band.measuredCount;
      unmeasuredSum += band.unmeasuredCount;
      assert.equal(band.hasMeasuredExample, band.measuredCount > 0);
    }
    assert.equal(measuredSum, group.measured.itemCount);
    assert.equal(unmeasuredSum, group.unmeasured.itemCount);
  }
}

test("matches reference on a large series of mostly empty bands with edge ties and an explicit zero edge", () => {
  const bandCount = 4000;
  const bandEdges = Array.from({ length: bandCount }, (_, index) => index);
  const edgeTies = [0, 1, 2, 128, 1000, 3999, 4000, 4500];
  const observations = [];

  for (const [index, tokens] of edgeTies.entries()) {
    const pad = tokens === 0 ? "" : "a".repeat(tokens * 4);
    observations.push({
      id: `obs-alpha-measured-${index}`,
      source: "synthetic:alpha",
      context: pad,
      measuredTokens: tokens === 0 ? 0 : tokens,
    });
    observations.push({
      id: `obs-alpha-tie-zero-${index}`,
      source: "synthetic:alpha",
      context: pad,
      measuredTokens: 0,
    });
    observations.push({
      id: `obs-alpha-missing-${index}`,
      source: "synthetic:alpha",
      context: pad,
      measuredTokens: index % 2 === 0 ? null : undefined,
    });
  }

  // Mostly empty second source with ties only at zero and above the final edge
  observations.push(
    {
      id: "obs-beta-zero-measured",
      source: "synthetic:beta",
      context: "",
      measuredTokens: 0,
    },
    {
      id: "obs-beta-zero-missing",
      source: "synthetic:beta",
      context: "",
      measuredTokens: null,
    },
    {
      id: "obs-beta-open-tail-1",
      source: "synthetic:beta",
      context: "b".repeat(4200 * 4),
      measuredTokens: 4200,
    },
    {
      id: "obs-beta-open-tail-2",
      source: "synthetic:beta",
      context: "c".repeat(4200 * 4),
      measuredTokens: undefined,
    },
  );

  // Source with only missing observations whose estimate is zero
  observations.push({
    id: "obs-gamma-only-missing-zero",
    source: "synthetic:gamma",
    context: "",
    measuredTokens: null,
  });

  const actual = compareItemEstimateSelection(observations, bandEdges);
  const expected = referenceSelection(observations, bandEdges);

  assert.deepEqual(actual, expected);
  assertReconcilesAndNoLeak(actual, observations);

  // Explicit zero edge yields an empty [0, 0) leading band in every source
  for (const group of actual.bySource) {
    assert.deepEqual(group.bands[0], {
      lowerInclusive: 0,
      upperExclusive: 0,
      measuredCount: 0,
      unmeasuredCount: 0,
      hasMeasuredExample: false,
    });
    assert.equal(group.bands.at(-1).upperExclusive, null);
  }
});

test("reconciles revised observations of the same item, Unicode code-point boundaries, and separate sources", () => {
  const secretToken = "synthetic-secret-unicode-marker";
  const observations = [
    // Inserted out of source order to verify deterministic sorting
    {
      id: "shared-item-zeta",
      source: "synthetic:source-z",
      context: "😀".repeat(4), // 4 code points, 8 UTF-16 code units -> 1 token
      measuredTokens: null,
    },
    {
      id: "shared-item-zeta",
      source: "synthetic:source-z",
      context: "😀".repeat(4) + "é", // 5 code points -> 2 tokens
      measuredTokens: 0, // measured zero must remain distinct from missing
    },
    {
      id: "shared-item-zeta",
      source: "synthetic:source-z",
      context: "😀".repeat(8), // 8 code points -> 2 tokens
      measuredTokens: 2,
    },
    {
      id: "shared-item-alpha",
      source: "synthetic:source-a",
      context: "中".repeat(4), // 4 code points -> 1 token
      measuredTokens: undefined,
    },
    {
      id: "shared-item-alpha",
      source: "synthetic:source-a",
      context: "中".repeat(5), // 5 code points -> 2 tokens
      measuredTokens: 3,
    },
    {
      id: "shared-item-alpha-secret",
      source: "synthetic:source-a",
      context: secretToken,
      measuredTokens: 5,
    },
    {
      id: "shared-item-zero-edge",
      source: "synthetic:source-m",
      context: "", // 0 code points -> 0 tokens
      measuredTokens: 0,
    },
    {
      id: "shared-item-zero-edge",
      source: "synthetic:source-m",
      context: "",
      measuredTokens: null,
    },
    {
      id: "shared-item-zero-edge",
      source: "synthetic:source-m",
      context: "e".repeat(12), // 12 code points -> 3 tokens
      measuredTokens: 1,
    },
  ];

  const bandEdges = [0, 1, 2, 3, 8, 100];
  const actual = compareItemEstimateSelection(observations, bandEdges);
  const expected = referenceSelection(observations, bandEdges);

  assert.deepEqual(
    actual.bySource.map((group) => group.source),
    ["synthetic:source-a", "synthetic:source-m", "synthetic:source-z"],
  );
  assert.deepEqual(actual, expected);
  assertReconcilesAndNoLeak(actual, observations);

  // Verify measured-zero vs missing distinction on source-z
  const sourceZ = actual.bySource[2];
  assert.equal(sourceZ.measured.itemCount, 2);
  assert.equal(sourceZ.measured.estimatedTokens, 4);
  assert.equal(sourceZ.measured.medianEstimatedTokens, 2);
  assert.equal(sourceZ.unmeasured.itemCount, 1);
  assert.equal(sourceZ.unmeasured.estimatedTokens, 1);
  assert.equal(sourceZ.estimatedTokenMeasurementShare, 4 / 5);

  // Verify Unicode 4-character boundary placement on source-z: [1, 2) has 1 missing, [2, 3) has 2 measured
  assert.equal(sourceZ.bands[2].lowerInclusive, 1);
  assert.equal(sourceZ.bands[2].upperExclusive, 2);
  assert.equal(sourceZ.bands[2].measuredCount, 0);
  assert.equal(sourceZ.bands[2].unmeasuredCount, 1);
  assert.equal(sourceZ.bands[3].lowerInclusive, 2);
  assert.equal(sourceZ.bands[3].upperExclusive, 3);
  assert.equal(sourceZ.bands[3].measuredCount, 2);
  assert.equal(sourceZ.bands[3].unmeasuredCount, 0);
});

test("handles a very large sparse band series in one forward pass", () => {
  const bandEdges = Array.from({ length: 20000 }, (_, index) => index);
  const observations = [
    {
      id: "sparse-low",
      source: "synthetic:sparse",
      context: "",
      measuredTokens: 0,
    },
    {
      id: "sparse-mid-measured",
      source: "synthetic:sparse",
      context: "x".repeat(12345 * 4),
      measuredTokens: 12345,
    },
    {
      id: "sparse-mid-missing",
      source: "synthetic:sparse",
      context: "y".repeat(12345 * 4),
      measuredTokens: null,
    },
    {
      id: "sparse-tail",
      source: "synthetic:sparse",
      context: "z".repeat(25000 * 4),
      measuredTokens: undefined,
    },
  ];

  const report = compareItemEstimateSelection(observations, bandEdges);
  assert.equal(report.bySource.length, 1);
  const group = report.bySource[0];
  assert.equal(group.bands.length, bandEdges.length + 1);
  assert.equal(group.bands[0].measuredCount, 0);
  assert.equal(group.bands[0].unmeasuredCount, 0);
  assert.equal(group.bands[1].measuredCount, 1);
  assert.equal(group.bands[12346].lowerInclusive, 12345);
  assert.equal(group.bands[12346].upperExclusive, 12346);
  assert.equal(group.bands[12346].measuredCount, 1);
  assert.equal(group.bands[12346].unmeasuredCount, 1);
  assert.equal(group.bands.at(-1).lowerInclusive, 19999);
  assert.equal(group.bands.at(-1).upperExclusive, null);
  assert.equal(group.bands.at(-1).unmeasuredCount, 1);
  assertReconcilesAndNoLeak(report, observations);
});

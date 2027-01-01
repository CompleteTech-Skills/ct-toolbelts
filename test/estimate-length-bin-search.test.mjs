import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateLengthCalibration } from "../packages/core/src/estimate-length-calibration.ts";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

function normalizeZero(value) {
  return value === 0 ? 0 : value;
}

function compareSources(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function linearReferenceReport(observations, cutPoints) {
  if (!Array.isArray(cutPoints)) {
    throw new TypeError("Cut points must be an array");
  }

  let previous = 0;
  for (const cutPoint of cutPoints) {
    if (
      typeof cutPoint !== "number" ||
      !Number.isSafeInteger(cutPoint) ||
      cutPoint <= previous
    ) {
      throw new RangeError(
        "Cut points must be strictly increasing positive safe integers",
      );
    }
    previous = cutPoint;
  }

  const intervals = [];
  let startInclusive = 0;
  for (const endExclusive of cutPoints) {
    intervals.push({ startInclusive, endExclusive });
    startInclusive = endExclusive;
  }
  intervals.push({ startInclusive, endExclusive: null });

  const comparison = compareItemEstimates(observations);
  const sourceGroups = new Map();

  for (const item of comparison.items) {
    let groups = sourceGroups.get(item.source);
    if (!groups) {
      groups = intervals.map(() => ({
        measuredCount: 0,
        missingCount: 0,
        estimatedTotal: 0,
        measuredTotal: 0,
      }));
      sourceGroups.set(item.source, groups);
    }

    let intervalIndex = 0;
    while (
      intervalIndex < cutPoints.length &&
      item.estimatedTokens >= cutPoints[intervalIndex]
    ) {
      intervalIndex += 1;
    }
    const group = groups[intervalIndex];

    if (item.status === "unknown") {
      group.missingCount += 1;
      continue;
    }

    group.measuredCount += 1;
    group.estimatedTotal += item.estimatedTokens;
    group.measuredTotal += item.measuredTokens;
  }

  const sources = [...sourceGroups.entries()]
    .sort(([left], [right]) => compareSources(left, right))
    .map(([source, groups]) => ({
      source,
      intervals: groups.map((group, index) => {
        const interval = intervals[index];
        if (group.measuredCount === 0) {
          return {
            ...interval,
            measuredCount: 0,
            missingCount: group.missingCount,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          };
        }

        const averageEstimatedTokens =
          group.estimatedTotal / group.measuredCount;
        const averageMeasuredTokens = group.measuredTotal / group.measuredCount;
        return {
          ...interval,
          measuredCount: group.measuredCount,
          missingCount: group.missingCount,
          averageEstimatedTokens: normalizeZero(averageEstimatedTokens),
          averageMeasuredTokens: normalizeZero(averageMeasuredTokens),
          signedBias: normalizeZero(
            averageEstimatedTokens - averageMeasuredTokens,
          ),
        };
      }),
    }));

  return {
    cutPoints: [...cutPoints],
    intervals,
    sources,
  };
}

function isArrayIndexProperty(prop) {
  if (typeof prop !== "string" || prop.length === 0) return false;
  const index = Number(prop);
  return Number.isInteger(index) && index >= 0 && String(index) === prop;
}

function instrumentCutPoints(cutPoints) {
  let elementReads = 0;
  const proxy = new Proxy(cutPoints, {
    get(target, prop, receiver) {
      if (isArrayIndexProperty(prop)) {
        elementReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    proxy,
    getElementReads: () => elementReads,
  };
}

test("matches linear reference across Unicode rounding boundaries and repeated sources", () => {
  // Synthetic observations spanning 0..17 code points, including surrogate
  // pairs (𐐷, 😀) and combining marks (e\u0301).
  const observations = [
    { id: "cp-0-zero", context: "", measuredTokens: 0, source: "synthetic:z" },
    {
      id: "cp-0-null",
      context: "",
      measuredTokens: null,
      source: "synthetic:z",
    },
    { id: "cp-0-omitted", context: "", source: "synthetic:z" },
    {
      id: "cp-1-ascii",
      context: "a",
      measuredTokens: 2,
      source: "synthetic:a",
    },
    {
      id: "cp-2-surrogate-ascii",
      context: "𐐷a",
      measuredTokens: 1,
      source: "synthetic:a",
    },
    {
      id: "cp-3-combining",
      context: "ae\u0301",
      measuredTokens: 0,
      source: "synthetic:m",
    },
    {
      id: "cp-4-surrogates",
      context: "𐐷😀a𐐷",
      measuredTokens: 3,
      source: "synthetic:a",
    },
    {
      id: "cp-5-over-boundary",
      context: "𐐷😀abc",
      measuredTokens: 2,
      source: "synthetic:a",
    },
    {
      id: "cp-5-missing",
      context: "e\u0301e\u0301a",
      measuredTokens: undefined,
      source: "synthetic:m",
    },
    {
      id: "cp-8-exact-2",
      context: "𐐷😀𐐷😀abcd",
      measuredTokens: 0,
      source: "synthetic:m",
    },
    {
      id: "cp-9-boundary-3",
      context: "𐐷😀𐐷😀abcde",
      measuredTokens: 5,
      source: "synthetic:z",
    },
    {
      id: "cp-12-exact-3",
      context: "a".repeat(12),
      measuredTokens: 3,
      source: "synthetic:z",
    },
    {
      id: "cp-13-open-tail",
      context: "😀".repeat(13),
      measuredTokens: 2,
      source: "synthetic:a",
    },
    {
      id: "cp-16-open-tail-zero",
      context: "e\u0301".repeat(8),
      measuredTokens: 0,
      source: "synthetic:a",
    },
    {
      id: "cp-17-open-tail-missing",
      context: "𐐷".repeat(17),
      measuredTokens: null,
      source: "synthetic:m",
    },
  ];

  const cutPoints = [1, 2, 3, 4];
  const actual = reportEstimateLengthCalibration(observations, cutPoints);
  const expected = linearReferenceReport(observations, cutPoints);

  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.sources.map((entry) => entry.source),
    ["synthetic:a", "synthetic:m", "synthetic:z"],
  );
  assert.equal(actual.intervals.at(-1)?.endExclusive, null);
  assert.equal(actual.sources[2].intervals[0].measuredCount, 1);
  assert.equal(actual.sources[2].intervals[0].missingCount, 2);
  assert.equal(actual.sources[2].intervals[0].averageMeasuredTokens, 0);
  assert.equal(actual.sources[2].intervals[0].signedBias, 0);
});

test("matches linear reference with empty cut points, empty observations, and sparse bins", () => {
  const sparseCutPoints = Array.from({ length: 500 }, (_, i) => (i + 1) * 3);
  const sparseObservations = [
    { id: "hit-0", context: "", measuredTokens: 0, source: "synthetic:b" },
    {
      id: "hit-first-cut",
      context: "a".repeat(12),
      measuredTokens: 1,
      source: "synthetic:a",
    },
    {
      id: "hit-mid-minus-1",
      context: "a".repeat(250 * 3 * 4 - 4),
      measuredTokens: 749,
      source: "synthetic:a",
    },
    {
      id: "hit-mid-exact",
      context: "a".repeat(250 * 3 * 4),
      measuredTokens: 750,
      source: "synthetic:b",
    },
    {
      id: "hit-last-cut",
      context: "a".repeat(500 * 3 * 4),
      measuredTokens: 1490,
      source: "synthetic:a",
    },
    {
      id: "hit-beyond-last",
      context: "😀".repeat(505 * 3 * 4),
      measuredTokens: 1520,
      source: "synthetic:b",
    },
    {
      id: "hit-beyond-missing",
      context: "𐐷".repeat(510 * 3 * 4),
      measuredTokens: null,
      source: "synthetic:b",
    },
  ];

  assert.deepEqual(
    reportEstimateLengthCalibration(sparseObservations, sparseCutPoints),
    linearReferenceReport(sparseObservations, sparseCutPoints),
  );
  assert.deepEqual(
    reportEstimateLengthCalibration(sparseObservations, []),
    linearReferenceReport(sparseObservations, []),
  );
  assert.deepEqual(
    reportEstimateLengthCalibration([], sparseCutPoints),
    linearReferenceReport([], sparseCutPoints),
  );
});

test("rejects invalid cut points including sparse arrays without side effects", () => {
  const sparse = [1, , 3];
  const invalidCases = [
    null,
    undefined,
    "2",
    {},
    [0],
    [-1],
    [2, 2],
    [3, 2],
    [1.5],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [Number.MAX_SAFE_INTEGER + 1],
    ["2"],
    sparse,
  ];

  for (const cutPoints of invalidCases) {
    assert.throws(() => reportEstimateLengthCalibration([], cutPoints));
  }
});

test("validates boundaries once and drastically reduces boundary reads versus linear walk", () => {
  const binCount = 256;
  const cutPoints = Array.from({ length: binCount }, (_, i) => i + 1);
  const observations = Array.from({ length: 128 }, (_, i) => {
    const estimatedTarget = (i * 7) % (binCount + 2);
    return {
      id: `obs-${i}`,
      context: "a".repeat(estimatedTarget * 4),
      measuredTokens: i % 5 === 0 ? null : i % 4 === 0 ? 0 : estimatedTarget,
      source: i % 2 === 0 ? "synthetic:even" : "synthetic:odd",
    };
  });

  const binaryInstrumented = instrumentCutPoints(cutPoints);
  const linearInstrumented = instrumentCutPoints(cutPoints);

  const actual = reportEstimateLengthCalibration(
    observations,
    binaryInstrumented.proxy,
  );
  const expected = linearReferenceReport(
    observations,
    linearInstrumented.proxy,
  );

  assert.deepEqual(actual, expected);

  const binaryReads = binaryInstrumented.getElementReads();
  const linearReads = linearInstrumented.getElementReads();

  assert.equal(
    binaryReads,
    cutPoints.length,
    `expected each boundary to be read once (${cutPoints.length}), got ${binaryReads}`,
  );
  assert.ok(
    linearReads > binaryReads * 10,
    `expected large read reduction: linear=${linearReads}, binary=${binaryReads}`,
  );
});

test("snapshots validated cut points so later mutation cannot change classification", () => {
  const backing = [1, 2, 3];
  let reads = 0;
  const proxy = new Proxy(backing, {
    get(target, prop, receiver) {
      if (isArrayIndexProperty(prop)) {
        reads += 1;
        const value = Reflect.get(target, prop, receiver);
        // Attempt to mutate after the initial read.
        if (reads === backing.length) {
          target[0] = 100;
          target[1] = 200;
          target[2] = 300;
        }
        return value;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const observations = [
    {
      id: "at-1",
      context: "abcd",
      measuredTokens: 1,
      source: "synthetic:snap",
    },
    {
      id: "at-2",
      context: "abcdefgh",
      measuredTokens: 2,
      source: "synthetic:snap",
    },
  ];

  const report = reportEstimateLengthCalibration(observations, proxy);
  assert.deepEqual(report.cutPoints, [1, 2, 3]);
  assert.equal(report.sources[0].intervals[0].measuredCount, 0);
  assert.equal(report.sources[0].intervals[1].measuredCount, 1);
  assert.equal(report.sources[0].intervals[2].measuredCount, 1);
  assert.equal(report.sources[0].intervals[3].measuredCount, 0);
  assert.equal(reads, 3);
});

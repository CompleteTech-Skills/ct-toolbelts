import test from "node:test";
import assert from "node:assert/strict";
import { comparePairedIncrementErrors } from "../packages/core/src/estimate-paired-increment-error.ts";

function endpoint(trial, stage, context, measuredTokens, changes = {}) {
  return {
    trial,
    stage,
    id: "skill:example",
    revision: "rev-1",
    source: "synthetic:example",
    context,
    measuredTokens,
    ...changes,
  };
}

test("empty observations return empty paired, unknown, and incomplete groups", () => {
  assert.deepEqual(comparePairedIncrementErrors([]), {
    measured: [],
    unknownMeasurements: [],
    incomplete: [],
    sampleCount: 0,
    unknownMeasurementCount: 0,
    incompleteCount: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
  });
});

test("compares whole item estimate growth with measured growth and handles zero growth", () => {
  const result = comparePairedIncrementErrors([
    endpoint("same", "before", "abcd", 3),
    endpoint("same", "after", "abcd", 3),
    endpoint("cross-boundary", "before", "abcd", 2),
    endpoint("cross-boundary", "after", "abcde", 4),
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.totalAbsoluteError, 1);
  assert.deepEqual(
    result.measured.map(
      ({ estimatedDeltaTokens, measuredDeltaTokens, signedError }) => ({
        estimatedDeltaTokens,
        measuredDeltaTokens,
        signedError,
      }),
    ),
    [
      { estimatedDeltaTokens: 0, measuredDeltaTokens: 0, signedError: 0 },
      { estimatedDeltaTokens: 1, measuredDeltaTokens: 2, signedError: -1 },
    ],
  );
});

test("keeps multiple references and incomplete pairs separate", () => {
  const result = comparePairedIncrementErrors([
    endpoint("trial-a", "before", "one", 0, { id: "skill:one" }),
    endpoint("trial-a", "after", "two", 1, { id: "skill:one" }),
    endpoint("trial-b", "after", "orphan", 2, { id: "skill:two" }),
    endpoint("trial-c", "before", "waiting", 2, { id: "skill:three" }),
  ]);

  assert.equal(result.sampleCount, 1);
  assert.deepEqual(
    result.measured.map((pair) => pair.trial),
    ["trial-a"],
  );
  assert.deepEqual(
    result.incomplete.map(({ trial, missingStage }) => ({
      trial,
      missingStage,
    })),
    [
      { trial: "trial-b", missingStage: "before" },
      { trial: "trial-c", missingStage: "after" },
    ],
  );
});

test("keeps missing counts distinct from measured zero and returns signed and absolute errors", () => {
  const result = comparePairedIncrementErrors([
    endpoint("unknown", "before", "abcd", null),
    endpoint("unknown", "after", "abcde", 0),
    endpoint("measured", "before", "abcdefghijkl", 5),
    endpoint("measured", "after", "abcd", 0),
  ]);

  assert.equal(result.unknownMeasurementCount, 1);
  assert.equal(result.unknownMeasurements[0].trial, "unknown");
  assert.equal(result.measured[0].signedError, 3);
  assert.equal(result.measured[0].absoluteError, 3);
});

test("uses Unicode code points and does not return supplied text", () => {
  const before = "a\u{10437}bc"; // 4 code points -> 1
  const after = "a\u{10437}bc工具"; // 6 code points -> 2
  const result = comparePairedIncrementErrors([
    endpoint("unicode", "before", before, 2),
    endpoint("unicode", "after", after, 3),
  ]);

  assert.equal(result.measured[0].estimatedDeltaTokens, 1);
  assert.equal(result.measured[0].signedError, 0);
  assert.equal(JSON.stringify(result).includes(before), false);
  assert.equal(JSON.stringify(result).includes(after), false);
});

test("rejects duplicate endpoints and endpoints with mismatched identity, revision, or source", () => {
  const before = endpoint("trial", "before", "abcd", 1);
  for (const mismatched of [
    endpoint("trial", "after", "abcde", 2, { id: "skill:other" }),
    endpoint("trial", "after", "abcde", 2, { revision: "rev-2" }),
    endpoint("trial", "after", "abcde", 2, { source: "synthetic:other" }),
  ]) {
    assert.throws(
      () => comparePairedIncrementErrors([before, mismatched]),
      RangeError,
    );
  }
  assert.throws(
    () => comparePairedIncrementErrors([before, before]),
    /Duplicate "before" endpoint/,
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { attributeLoadEstimateErrors } from "../packages/core/src/estimate-load-error-attribution.ts";

test("empty load returns empty status with no contributions or unmeasured items", () => {
  const result = attributeLoadEstimateErrors([]);

  assert.deepEqual(result, {
    status: "empty",
    sampleCount: 0,
    unknownCount: 0,
    measuredEstimatedTokens: 0,
    measuredTokensTotal: 0,
    unknownEstimatedTokens: 0,
    netSignedError: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
    contributions: [],
    unmeasured: [],
  });
});

test("distinguishes an entirely unmeasured load from exact agreement", () => {
  const unmeasured = attributeLoadEstimateErrors([
    {
      id: "synthetic-unknown-a",
      context: "abcdefgh", // 2
      measuredTokens: null,
      source: "synthetic:unmeasured",
    },
    {
      id: "synthetic-unknown-b",
      context: "abcd", // 1
      source: "synthetic:unmeasured",
    },
  ]);

  assert.equal(unmeasured.status, "unmeasured");
  assert.equal(unmeasured.sampleCount, 0);
  assert.equal(unmeasured.unknownCount, 2);
  assert.equal(unmeasured.measuredEstimatedTokens, 0);
  assert.equal(unmeasured.measuredTokensTotal, 0);
  assert.equal(unmeasured.unknownEstimatedTokens, 3);
  assert.equal(unmeasured.totalAbsoluteError, 0);
  assert.equal(unmeasured.meanAbsoluteError, null);
  assert.deepEqual(unmeasured.contributions, []);
  assert.deepEqual(unmeasured.unmeasured, [
    {
      id: "synthetic-unknown-a",
      source: "synthetic:unmeasured",
      estimatedTokens: 2,
    },
    {
      id: "synthetic-unknown-b",
      source: "synthetic:unmeasured",
      estimatedTokens: 1,
    },
  ]);

  const exact = attributeLoadEstimateErrors([
    {
      id: "synthetic-exact-a",
      context: "abcdefgh", // 2
      measuredTokens: 2,
      source: "synthetic:exact",
    },
    {
      id: "synthetic-exact-zero",
      context: "", // 0
      measuredTokens: 0,
      source: "synthetic:exact",
    },
  ]);

  assert.equal(exact.status, "exact-agreement");
  assert.equal(exact.sampleCount, 2);
  assert.equal(exact.unknownCount, 0);
  assert.equal(exact.totalAbsoluteError, 0);
  assert.equal(exact.meanAbsoluteError, 0);
  assert.equal(Object.is(exact.netSignedError, 0), true);
  assert.deepEqual(exact.unmeasured, []);
  assert.deepEqual(exact.contributions, [
    {
      id: "synthetic-exact-a",
      source: "synthetic:exact",
      estimatedTokens: 2,
      measuredTokens: 2,
      signedError: 0,
      absoluteError: 0,
      absoluteErrorShare: null,
      cumulativeAbsoluteErrorShare: null,
    },
    {
      id: "synthetic-exact-zero",
      source: "synthetic:exact",
      estimatedTokens: 0,
      measuredTokens: 0,
      signedError: 0,
      absoluteError: 0,
      absoluteErrorShare: null,
      cumulativeAbsoluteErrorShare: null,
    },
  ]);
});

test("attributes most of the error to a dominant expanded skill", () => {
  const result = attributeLoadEstimateErrors([
    {
      id: "synthetic-small-tool-1",
      context: "abcdefgh", // 2
      measuredTokens: 1, // +1, abs 1
      source: "synthetic:expanded-skill",
    },
    {
      id: "synthetic-expanded-skill",
      context: "a".repeat(80), // 20
      measuredTokens: 4, // +16, abs 16
      source: "synthetic:expanded-skill",
    },
    {
      id: "synthetic-small-tool-2",
      context: "abcd", // 1
      measuredTokens: 4, // -3, abs 3
      source: "synthetic:expanded-skill",
    },
  ]);

  assert.equal(result.status, "attributed");
  assert.equal(result.sampleCount, 3);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.measuredEstimatedTokens, 23);
  assert.equal(result.measuredTokensTotal, 9);
  assert.equal(result.netSignedError, 14);
  assert.equal(result.totalAbsoluteError, 20);
  assert.equal(result.meanAbsoluteError, 20 / 3);
  assert.deepEqual(result.contributions, [
    {
      id: "synthetic-expanded-skill",
      source: "synthetic:expanded-skill",
      estimatedTokens: 20,
      measuredTokens: 4,
      signedError: 16,
      absoluteError: 16,
      absoluteErrorShare: 0.8,
      cumulativeAbsoluteErrorShare: 0.8,
    },
    {
      id: "synthetic-small-tool-2",
      source: "synthetic:expanded-skill",
      estimatedTokens: 1,
      measuredTokens: 4,
      signedError: -3,
      absoluteError: 3,
      absoluteErrorShare: 0.15,
      cumulativeAbsoluteErrorShare: 0.95,
    },
    {
      id: "synthetic-small-tool-1",
      source: "synthetic:expanded-skill",
      estimatedTokens: 2,
      measuredTokens: 1,
      signedError: 1,
      absoluteError: 1,
      absoluteErrorShare: 0.05,
      cumulativeAbsoluteErrorShare: 1,
    },
  ]);
});

test("accumulates many small tools cleanly to an exact cumulative share of 1", () => {
  const observations = Array.from({ length: 10 }, (_, index) => ({
    id: `synthetic-tool-${String(index).padStart(2, "0")}`,
    context: "abcd", // 1
    measuredTokens: 2, // -1, abs 1
    source: "synthetic:many-small-tools",
  }));

  const result = attributeLoadEstimateErrors(observations);

  assert.equal(result.status, "attributed");
  assert.equal(result.sampleCount, 10);
  assert.equal(result.totalAbsoluteError, 10);
  assert.equal(result.netSignedError, -10);
  assert.equal(result.meanAbsoluteError, 1);
  assert.equal(result.contributions.length, 10);
  assert.equal(result.contributions[0].absoluteErrorShare, 0.1);
  assert.equal(result.contributions[0].cumulativeAbsoluteErrorShare, 0.1);
  assert.equal(result.contributions[4].cumulativeAbsoluteErrorShare, 0.5);
  assert.equal(result.contributions[9].cumulativeAbsoluteErrorShare, 1);
});

test("keeps cancelling signed errors visible through absolute error shares", () => {
  const result = attributeLoadEstimateErrors([
    {
      id: "synthetic-over",
      context: "abcdefghijkl", // 3
      measuredTokens: 1, // +2, abs 2
      source: "synthetic:cancelling",
    },
    {
      id: "synthetic-under",
      context: "abcd", // 1
      measuredTokens: 3, // -2, abs 2
      source: "synthetic:cancelling",
    },
  ]);

  assert.equal(result.status, "attributed");
  assert.equal(Object.is(result.netSignedError, 0), true);
  assert.equal(result.totalAbsoluteError, 4);
  assert.equal(result.meanAbsoluteError, 2);
  assert.deepEqual(
    result.contributions.map((item) => ({
      id: item.id,
      signedError: item.signedError,
      absoluteErrorShare: item.absoluteErrorShare,
      cumulativeAbsoluteErrorShare: item.cumulativeAbsoluteErrorShare,
    })),
    [
      {
        id: "synthetic-over",
        signedError: 2,
        absoluteErrorShare: 0.5,
        cumulativeAbsoluteErrorShare: 0.5,
      },
      {
        id: "synthetic-under",
        signedError: -2,
        absoluteErrorShare: 0.5,
        cumulativeAbsoluteErrorShare: 1,
      },
    ],
  );
});

test("treats measured zero tokens as measured while keeping unknowns outside the denominator", () => {
  const result = attributeLoadEstimateErrors([
    {
      id: "synthetic-measured-zero",
      context: "abcd", // 1 (rounded up from 4/4)
      measuredTokens: 0, // +1, abs 1
      source: "synthetic:zero-measured",
    },
    {
      id: "synthetic-negative-zero",
      context: "", // 0
      measuredTokens: -0, // 0, abs 0
      source: "synthetic:zero-measured",
    },
    {
      id: "synthetic-unknown",
      context: "a".repeat(40), // 10, excluded from error denominator
      measuredTokens: null,
      source: "synthetic:unknown",
    },
  ]);

  assert.equal(result.status, "attributed");
  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.measuredEstimatedTokens, 1);
  assert.equal(result.measuredTokensTotal, 0);
  assert.equal(result.unknownEstimatedTokens, 10);
  assert.equal(result.netSignedError, 1);
  assert.equal(result.totalAbsoluteError, 1);
  assert.equal(result.meanAbsoluteError, 0.5);
  assert.deepEqual(result.contributions, [
    {
      id: "synthetic-measured-zero",
      source: "synthetic:zero-measured",
      estimatedTokens: 1,
      measuredTokens: 0,
      signedError: 1,
      absoluteError: 1,
      absoluteErrorShare: 1,
      cumulativeAbsoluteErrorShare: 1,
    },
    {
      id: "synthetic-negative-zero",
      source: "synthetic:zero-measured",
      estimatedTokens: 0,
      measuredTokens: 0,
      signedError: 0,
      absoluteError: 0,
      absoluteErrorShare: 0,
      cumulativeAbsoluteErrorShare: 1,
    },
  ]);
  assert.deepEqual(result.unmeasured, [
    {
      id: "synthetic-unknown",
      source: "synthetic:unknown",
      estimatedTokens: 10,
    },
  ]);
});

test("breaks ties deterministically and produces identical output for permuted inputs", () => {
  const a = Object.freeze({
    id: "synthetic-tie-alpha",
    context: "abcdefgh", // 2
    measuredTokens: 0, // +2, abs 2
    source: "synthetic:tie-b",
  });
  const b = Object.freeze({
    id: "synthetic-tie-alpha",
    context: "abcd", // 1
    measuredTokens: 3, // -2, abs 2
    source: "synthetic:tie-a",
  });
  const c = Object.freeze({
    id: "synthetic-tie-alpha",
    context: "abcdefgh", // 2
    measuredTokens: 4, // -2, abs 2
    source: "synthetic:tie-b",
  });
  const d = Object.freeze({
    id: "synthetic-tie-beta",
    context: "a", // 1 (rounded up)
    measuredTokens: 3, // -2, abs 2
    source: "synthetic:tie-a",
  });
  const u1 = Object.freeze({
    id: "synthetic-unknown-z",
    context: "abcd", // 1
    measuredTokens: null,
    source: "synthetic:unknown",
  });
  const u2 = Object.freeze({
    id: "synthetic-unknown-a",
    context: "abcd", // 1
    measuredTokens: undefined,
    source: "synthetic:unknown",
  });

  const forward = attributeLoadEstimateErrors(
    Object.freeze([a, b, c, d, u1, u2]),
  );
  const reverse = attributeLoadEstimateErrors(
    Object.freeze([u2, d, c, u1, b, a]),
  );
  const shuffled = attributeLoadEstimateErrors(
    Object.freeze([c, u1, a, u2, d, b]),
  );

  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward, shuffled);

  assert.deepEqual(
    forward.contributions.map((item) => ({
      id: item.id,
      source: item.source,
      signedError: item.signedError,
      cumulativeAbsoluteErrorShare: item.cumulativeAbsoluteErrorShare,
    })),
    [
      {
        id: "synthetic-tie-alpha",
        source: "synthetic:tie-a",
        signedError: -2,
        cumulativeAbsoluteErrorShare: 0.25,
      },
      {
        id: "synthetic-tie-alpha",
        source: "synthetic:tie-b",
        signedError: -2,
        cumulativeAbsoluteErrorShare: 0.5,
      },
      {
        id: "synthetic-tie-alpha",
        source: "synthetic:tie-b",
        signedError: 2,
        cumulativeAbsoluteErrorShare: 0.75,
      },
      {
        id: "synthetic-tie-beta",
        source: "synthetic:tie-a",
        signedError: -2,
        cumulativeAbsoluteErrorShare: 1,
      },
    ],
  );
  assert.deepEqual(
    forward.unmeasured.map((item) => item.id),
    ["synthetic-unknown-a", "synthetic-unknown-z"],
  );
});

test("never returns supplied context text and rejects invalid inputs without echoing it", () => {
  const secretContext = "synthetic-do-not-return-this-context";
  const result = attributeLoadEstimateErrors([
    {
      id: "synthetic-secret",
      context: secretContext,
      measuredTokens: 1,
      source: "synthetic:redaction",
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretContext), false);
  assert.equal(serialized.includes("context"), false);

  assert.throws(
    () =>
      attributeLoadEstimateErrors([
        {
          id: "synthetic-invalid",
          context: secretContext,
          measuredTokens: -1,
          source: "synthetic:invalid",
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secretContext), false);
      return true;
    },
  );
});

test("rejects aggregate absolute errors beyond safe integer precision in either order", () => {
  const observations = [2, 4, Number.MAX_SAFE_INTEGER].map(
    (measuredTokens, index) => ({
      id: `synthetic-overflow-${index}`,
      context: "",
      measuredTokens,
      source: "synthetic:overflow",
    }),
  );

  assert.throws(
    () => attributeLoadEstimateErrors(observations),
    /Aggregate absolute error exceeds safe integer precision/,
  );
  assert.throws(
    () => attributeLoadEstimateErrors([...observations].reverse()),
    /Aggregate absolute error exceeds safe integer precision/,
  );
});

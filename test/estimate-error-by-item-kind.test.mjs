import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateErrorByItemKind } from "../packages/core/src/estimate-error-by-item-kind.ts";

function emptyKindGroup(kind) {
  return {
    kind,
    sampleCount: 0,
    unknownCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    cancellationGap: 0,
    overestimatedTokens: 0,
    underestimatedTokens: 0,
    meanSignedError: null,
    meanAbsoluteError: null,
  };
}

test("empty input returns zero totals, null means, and no source groups", () => {
  const result = reportEstimateErrorByItemKind([]);

  assert.deepEqual(result, {
    items: [],
    sampleCount: 0,
    unknownCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    cancellationGap: 0,
    crossKindCancellation: 0,
    poolsOppositeKindErrors: false,
    overestimatedTokens: 0,
    underestimatedTokens: 0,
    meanSignedError: null,
    meanAbsoluteError: null,
    kinds: {
      skill: emptyKindGroup("skill"),
      tool: emptyKindGroup("tool"),
    },
    sources: [],
  });
});

test("detects opposite skill and tool errors hidden by pooling with uneven group sizes", () => {
  // Synthetic fixture verifying arithmetic only, not empirical tokenizer accuracy.
  const result = reportEstimateErrorByItemKind([
    {
      id: "synthetic:skill-1",
      kind: "skill",
      context: "abcd", // 4 code points -> 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:tokenizer-a",
    },
    {
      id: "synthetic:skill-2",
      kind: "skill",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:tokenizer-a",
    },
    {
      id: "synthetic:skill-3",
      kind: "skill",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:tokenizer-a",
    },
    {
      id: "synthetic:tool-1",
      kind: "tool",
      context: "a".repeat(32), // 32 code points -> 8
      measuredTokens: 2, // signed +6, abs 6
      source: "synthetic:tokenizer-a",
    },
  ]);

  assert.equal(result.sampleCount, 4);
  assert.equal(result.unknownCount, 0);
  assert.equal(Object.is(result.totalSignedError, 0), true);
  assert.equal(Object.is(result.meanSignedError, 0), true);
  assert.equal(result.totalAbsoluteError, 12);
  assert.equal(result.meanAbsoluteError, 3);
  assert.equal(result.overestimatedTokens, 6);
  assert.equal(result.underestimatedTokens, 6);
  assert.equal(result.cancellationGap, 12);
  assert.equal(result.crossKindCancellation, 12);
  assert.equal(result.poolsOppositeKindErrors, true);

  assert.deepEqual(result.kinds.skill, {
    kind: "skill",
    sampleCount: 3,
    unknownCount: 0,
    totalSignedError: -6,
    totalAbsoluteError: 6,
    cancellationGap: 0,
    overestimatedTokens: 0,
    underestimatedTokens: 6,
    meanSignedError: -2,
    meanAbsoluteError: 2,
  });

  assert.deepEqual(result.kinds.tool, {
    kind: "tool",
    sampleCount: 1,
    unknownCount: 0,
    totalSignedError: 6,
    totalAbsoluteError: 6,
    cancellationGap: 0,
    overestimatedTokens: 6,
    underestimatedTokens: 0,
    meanSignedError: 6,
    meanAbsoluteError: 6,
  });

  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].source, "synthetic:tokenizer-a");
  assert.equal(result.sources[0].crossKindCancellation, 12);
  assert.equal(result.sources[0].poolsOppositeKindErrors, true);
  assert.deepEqual(result.sources[0].kinds, result.kinds);
});

test("separates within-kind cancellation from cross-kind cancellation", () => {
  // Synthetic fixture verifying exact additive decomposition of cancellationGap.
  const result = reportEstimateErrorByItemKind([
    {
      id: "synthetic:skill-over",
      kind: "skill",
      context: "a".repeat(12), // 3
      measuredTokens: 1, // signed +2, abs 2
      source: "synthetic:mixed",
    },
    {
      id: "synthetic:skill-under",
      kind: "skill",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:mixed",
    },
    {
      id: "synthetic:tool-over",
      kind: "tool",
      context: "a".repeat(12), // 3
      measuredTokens: 1, // signed +2, abs 2
      source: "synthetic:mixed",
    },
  ]);

  assert.equal(result.kinds.skill.totalSignedError, 0);
  assert.equal(result.kinds.skill.totalAbsoluteError, 4);
  assert.equal(result.kinds.skill.cancellationGap, 4);
  assert.equal(result.kinds.tool.totalSignedError, 2);
  assert.equal(result.kinds.tool.totalAbsoluteError, 2);
  assert.equal(result.kinds.tool.cancellationGap, 0);

  // Overall cancellation comes solely from skills cancelling each other, not skill vs tool.
  assert.equal(result.totalSignedError, 2);
  assert.equal(result.totalAbsoluteError, 6);
  assert.equal(result.cancellationGap, 4);
  assert.equal(result.crossKindCancellation, 0);
  assert.equal(result.poolsOppositeKindErrors, false);
});

test("preserves measured zero and excludes missing measurements from counts and means", () => {
  // Synthetic fixture verifying zero vs null/undefined handling.
  const result = reportEstimateErrorByItemKind([
    {
      id: "synthetic:zero-empty",
      kind: "skill",
      context: "", // 0
      measuredTokens: -0, // normalized 0 -> signed 0, abs 0
      source: "synthetic:zeros",
    },
    {
      id: "synthetic:zero-nonempty",
      kind: "skill",
      context: "abcd", // 1
      measuredTokens: 0, // signed +1, abs 1
      source: "synthetic:zeros",
    },
    {
      id: "synthetic:missing-null",
      kind: "skill",
      context: "abcdefgh", // 2
      measuredTokens: null,
      source: "synthetic:zeros",
    },
    {
      id: "synthetic:missing-omitted",
      kind: "tool",
      context: "abcdefghijkl", // 3
      source: "synthetic:zeros",
    },
    {
      id: "synthetic:missing-undefined",
      kind: "tool",
      context: "abcd", // 1
      measuredTokens: undefined,
      source: "synthetic:zeros",
    },
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 3);
  assert.equal(result.totalSignedError, 1);
  assert.equal(result.totalAbsoluteError, 1);
  assert.equal(result.cancellationGap, 0);
  assert.equal(result.crossKindCancellation, 0);
  assert.equal(result.poolsOppositeKindErrors, false);
  assert.equal(result.meanSignedError, 0.5);
  assert.equal(result.meanAbsoluteError, 0.5);

  assert.deepEqual(result.kinds.skill, {
    kind: "skill",
    sampleCount: 2,
    unknownCount: 1,
    totalSignedError: 1,
    totalAbsoluteError: 1,
    cancellationGap: 0,
    overestimatedTokens: 1,
    underestimatedTokens: 0,
    meanSignedError: 0.5,
    meanAbsoluteError: 0.5,
  });

  // Entirely unmeasured tool group reports null means and zero error totals.
  assert.deepEqual(result.kinds.tool, {
    kind: "tool",
    sampleCount: 0,
    unknownCount: 2,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    cancellationGap: 0,
    overestimatedTokens: 0,
    underestimatedTokens: 0,
    meanSignedError: null,
    meanAbsoluteError: null,
  });

  assert.equal(Object.is(result.items[0].measuredTokens, 0), true);
  assert.equal(Object.is(result.items[0].signedError, 0), true);
  assert.equal(result.items[0].status, "measured");
  assert.equal(result.items[2].status, "unknown");
  assert.equal(result.items[2].measuredTokens, null);
  assert.equal(result.items[3].status, "unknown");
  assert.equal(result.items[4].status, "unknown");
});

test("handles entirely unmeasured source groups without fabricating zero errors", () => {
  const result = reportEstimateErrorByItemKind([
    {
      id: "synthetic:unmeasured-skill",
      kind: "skill",
      context: "hello world",
      measuredTokens: null,
      source: "synthetic:unmeasured",
    },
    {
      id: "synthetic:unmeasured-tool",
      kind: "tool",
      context: '{"tool":"search"}',
      source: "synthetic:unmeasured",
    },
  ]);

  assert.equal(result.sampleCount, 0);
  assert.equal(result.unknownCount, 2);
  assert.equal(result.meanSignedError, null);
  assert.equal(result.meanAbsoluteError, null);
  assert.equal(result.cancellationGap, 0);
  assert.equal(result.crossKindCancellation, 0);
  assert.equal(result.poolsOppositeKindErrors, false);

  const source = result.sources[0];
  assert.equal(source.source, "synthetic:unmeasured");
  assert.equal(source.sampleCount, 0);
  assert.equal(source.unknownCount, 2);
  assert.equal(source.meanSignedError, null);
  assert.equal(source.meanAbsoluteError, null);
  assert.equal(source.kinds.skill.unknownCount, 1);
  assert.equal(source.kinds.skill.meanAbsoluteError, null);
  assert.equal(source.kinds.tool.unknownCount, 1);
  assert.equal(source.kinds.tool.meanAbsoluteError, null);
});

test("keeps repeated item names separate across kinds and counts Unicode code points", () => {
  // Synthetic fixture: same id across skill and tool, with multi-byte Unicode text.
  const result = reportEstimateErrorByItemKind([
    {
      id: "shared-name",
      kind: "skill",
      context: "😀😀😀😀", // 4 code points (8 UTF-16 code units) -> 1 token estimate
      measuredTokens: 4, // signed -3, abs 3
      source: "synthetic:unicode",
    },
    {
      id: "shared-name",
      kind: "tool",
      context: "héllo🚀!", // 7 code points -> ceil(7/4) = 2 token estimate
      measuredTokens: 1, // signed +1, abs 1
      source: "synthetic:unicode",
    },
  ]);

  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].id, "shared-name");
  assert.equal(result.items[0].kind, "skill");
  assert.equal(result.items[0].estimatedTokens, 1);
  assert.equal(result.items[0].signedError, -3);

  assert.equal(result.items[1].id, "shared-name");
  assert.equal(result.items[1].kind, "tool");
  assert.equal(result.items[1].estimatedTokens, 2);
  assert.equal(result.items[1].signedError, 1);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.kinds.skill.sampleCount, 1);
  assert.equal(result.kinds.tool.sampleCount, 1);
  assert.equal(result.totalSignedError, -2);
  assert.equal(result.totalAbsoluteError, 4);
  assert.equal(result.cancellationGap, 2);
  assert.equal(result.crossKindCancellation, 2);
  assert.equal(result.poolsOppositeKindErrors, true);
});

test("sorts source groups deterministically and handles cross-source cancellation", () => {
  // Synthetic fixture: source B overestimates skills, source A underestimates tools.
  const result = reportEstimateErrorByItemKind([
    {
      id: "synthetic:z-skill",
      kind: "skill",
      context: "a".repeat(20), // 5
      measuredTokens: 2, // signed +3, abs 3
      source: "synthetic:source-b",
    },
    {
      id: "synthetic:a-tool",
      kind: "tool",
      context: "abcd", // 1
      measuredTokens: 4, // signed -3, abs 3
      source: "synthetic:source-a",
    },
  ]);

  assert.deepEqual(
    result.sources.map((s) => s.source),
    ["synthetic:source-a", "synthetic:source-b"],
  );

  // Within each source only one kind is measured, so no per-source cross-kind cancellation.
  assert.equal(result.sources[0].poolsOppositeKindErrors, false);
  assert.equal(result.sources[0].crossKindCancellation, 0);
  assert.equal(result.sources[0].kinds.skill.sampleCount, 0);
  assert.equal(result.sources[0].kinds.tool.sampleCount, 1);

  assert.equal(result.sources[1].poolsOppositeKindErrors, false);
  assert.equal(result.sources[1].crossKindCancellation, 0);
  assert.equal(result.sources[1].kinds.skill.sampleCount, 1);
  assert.equal(result.sources[1].kinds.tool.sampleCount, 0);

  // Overall pooling cancels skill (+3) against tool (-3).
  assert.equal(result.totalSignedError, 0);
  assert.equal(result.totalAbsoluteError, 6);
  assert.equal(result.cancellationGap, 6);
  assert.equal(result.crossKindCancellation, 6);
  assert.equal(result.poolsOppositeKindErrors, true);
});

test("returns no context text in report items or validation errors", () => {
  const secret = "PRIVATE_CONTEXT_TEXT_SHOULD_NOT_APPEAR";
  const result = reportEstimateErrorByItemKind([
    {
      id: "synthetic:privacy-check",
      kind: "skill",
      context: secret,
      measuredTokens: 5,
      source: "synthetic:privacy",
    },
  ]);

  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.equal("context" in result.items[0], false);

  assert.throws(
    () =>
      reportEstimateErrorByItemKind([
        {
          id: "synthetic:invalid-kind",
          kind: "belt",
          context: secret,
          measuredTokens: 5,
          source: "synthetic:privacy",
        },
      ]),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
});

test("rejects malformed inputs and does not mutate supplied observations", () => {
  assert.throws(() => reportEstimateErrorByItemKind(null), TypeError);
  assert.throws(() => reportEstimateErrorByItemKind([null]), TypeError);
  assert.throws(
    () =>
      reportEstimateErrorByItemKind([
        {
          id: "synthetic:bad-kind",
          kind: "prompt",
          context: "abcd",
          measuredTokens: 1,
          source: "synthetic:test",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      reportEstimateErrorByItemKind([
        {
          id: "synthetic:neg-measured",
          kind: "tool",
          context: "abcd",
          measuredTokens: -1,
          source: "synthetic:test",
        },
      ]),
    RangeError,
  );

  const observations = Object.freeze([
    Object.freeze({
      id: "synthetic:frozen",
      kind: "skill",
      context: "abcd",
      measuredTokens: 2,
      source: "synthetic:test",
    }),
  ]);

  const result = reportEstimateErrorByItemKind(observations);
  assert.equal(result.sampleCount, 1);
  assert.equal(result.totalSignedError, -1);
});

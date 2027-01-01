import test from "node:test";
import assert from "node:assert/strict";
import { compareNormalizationPairs } from "../packages/core/src/estimate-normalization-pairs.ts";

test("empty observations return zero counts and null real error metrics", () => {
  const result = compareNormalizationPairs([]);

  assert.deepEqual(result, {
    pairs: [],
    pairCount: 0,
    missingCount: 0,
    ambiguousCount: 0,
    nonEquivalentCount: 0,
    compatibilityOnlyCount: 0,
    boundaryCrossingCount: 0,
    roundingOnlyCount: 0,
    measuredOnlyCount: 0,
    bothChangedCount: 0,
    syntheticPairCount: 0,
    syntheticMeasuredPairCount: 0,
    realMeasuredPairCount: 0,
    realMeanAbsoluteErrorDifference: null,
    realMaxAbsoluteErrorDifference: null,
  });
});

test("synthetic: pairs composed accents and separates boundary expansion from measured counts", () => {
  const nfcAccent = "caf\u00e9"; // 4 code points -> est 1, overhead 0
  const nfdAccent = "cafe\u0301"; // 5 code points -> est 2, overhead 0.75
  const nfcSameBucket = "\u00e9a"; // 2 code points -> est 1, overhead 0.5
  const nfdSameBucket = "e\u0301a"; // 3 code points -> est 1, overhead 0.25

  const result = compareNormalizationPairs([
    {
      source: "synthetic:accent-boundary",
      item: "skill-summary",
      deliveryStage: "summary",
      form: "NFC",
      context: nfcAccent,
      measuredTokens: 2,
    },
    {
      source: "synthetic:accent-boundary",
      item: "skill-summary",
      deliveryStage: "summary",
      form: "NFD",
      context: nfdAccent,
      measuredTokens: 2,
    },
    {
      source: "synthetic:accent-same-bucket",
      item: "skill-name",
      deliveryStage: "summary",
      form: "NFC",
      context: nfcSameBucket,
      measuredTokens: 1,
    },
    {
      source: "synthetic:accent-same-bucket",
      item: "skill-name",
      deliveryStage: "summary",
      form: "NFD",
      context: nfdSameBucket,
      measuredTokens: 2,
    },
  ]);

  assert.equal(result.pairCount, 2);
  assert.equal(result.boundaryCrossingCount, 1);
  assert.equal(result.roundingOnlyCount, 1);
  assert.equal(result.measuredOnlyCount, 1);
  assert.equal(result.bothChangedCount, 0);
  assert.equal(result.syntheticPairCount, 2);
  assert.equal(result.syntheticMeasuredPairCount, 2);
  assert.equal(result.realMeasuredPairCount, 0);
  assert.equal(result.realMeanAbsoluteErrorDifference, null);
  assert.equal(result.realMaxAbsoluteErrorDifference, null);

  const [boundary, sameBucket] = result.pairs;
  assert.equal(boundary.status, "paired");
  assert.equal(boundary.evidence, "synthetic");
  assert.equal(boundary.nfc.codePoints, 4);
  assert.equal(boundary.nfd.codePoints, 5);
  assert.equal(boundary.nfc.estimatedTokens, 1);
  assert.equal(boundary.nfd.estimatedTokens, 2);
  assert.equal(boundary.codePointDifference, 1);
  assert.equal(boundary.estimatedDifference, 1);
  assert.equal(boundary.crossesFourCharBoundary, true);
  assert.equal(boundary.roundingDifference, 0.75);
  assert.equal(
    boundary.estimatedDifference,
    boundary.codePointDifference / 4 + boundary.roundingDifference,
  );
  assert.equal(boundary.measuredDifference, 0);
  assert.equal(boundary.signedErrorDifference, 1);
  assert.equal(boundary.absoluteErrorDifference, -1);
  assert.equal(boundary.errorDifferenceCause, "rounding-only");

  assert.equal(sameBucket.status, "paired");
  assert.equal(sameBucket.evidence, "synthetic");
  assert.equal(sameBucket.codePointDifference, 1);
  assert.equal(sameBucket.estimatedDifference, 0);
  assert.equal(sameBucket.crossesFourCharBoundary, false);
  assert.equal(sameBucket.roundingDifference, -0.25);
  assert.equal(sameBucket.measuredDifference, 1);
  assert.equal(sameBucket.signedErrorDifference, -1);
  assert.equal(sameBucket.absoluteErrorDifference, 1);
  assert.equal(sameBucket.errorDifferenceCause, "measured-only");

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(nfcAccent), false);
  assert.equal(serialized.includes(nfdAccent), false);
  assert.equal(serialized.includes(nfcSameBucket), false);
  assert.equal(serialized.includes(nfdSameBucket), false);
  assert.equal(serialized.includes("context"), false);
});

test("synthetic: handles Hangul decomposition across a four-character boundary", () => {
  const nfcHangul = "\ud55c\uae00"; // "한글" -> 2 code points -> est 1
  const nfdHangul = nfcHangul.normalize("NFD"); // 6 code points -> est 2

  const result = compareNormalizationPairs([
    {
      source: "synthetic:hangul",
      item: "tool-doc",
      deliveryStage: "full",
      form: "NFC",
      context: nfcHangul,
      measuredTokens: 2,
    },
    {
      source: "synthetic:hangul",
      item: "tool-doc",
      deliveryStage: "full",
      form: "NFD",
      context: nfdHangul,
      measuredTokens: 3,
    },
  ]);

  assert.equal(result.pairCount, 1);
  assert.equal(result.boundaryCrossingCount, 1);
  assert.equal(result.bothChangedCount, 1);

  const [pair] = result.pairs;
  assert.equal(pair.status, "paired");
  assert.equal(pair.nfc.codePoints, 2);
  assert.equal(pair.nfd.codePoints, 6);
  assert.equal(pair.codePointDifference, 4);
  assert.equal(pair.nfc.estimatedTokens, 1);
  assert.equal(pair.nfd.estimatedTokens, 2);
  assert.equal(pair.estimatedDifference, 1);
  assert.equal(pair.roundingDifference, 0);
  assert.equal(pair.crossesFourCharBoundary, true);
  assert.equal(pair.measuredDifference, 1);
  assert.equal(pair.signedErrorDifference, 0);
  assert.equal(pair.absoluteErrorDifference, 0);
  assert.equal(pair.errorDifferenceCause, "both");

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(nfcHangul), false);
  assert.equal(serialized.includes(nfdHangul), false);
});

test("synthetic: pairs unchanged emoji with zero code point, rounding, and estimate difference", () => {
  const emojiText = "a\u{1f600}b"; // 3 code points, identical in NFC and NFD

  const result = compareNormalizationPairs([
    {
      source: "synthetic:emoji",
      item: "skill-icon",
      deliveryStage: "summary",
      form: "NFC",
      context: emojiText,
      measuredTokens: 2,
    },
    {
      source: "synthetic:emoji",
      item: "skill-icon",
      deliveryStage: "summary",
      form: "NFD",
      context: emojiText,
      measuredTokens: 2,
    },
  ]);

  assert.equal(result.pairCount, 1);
  assert.equal(result.boundaryCrossingCount, 0);

  const [pair] = result.pairs;
  assert.equal(pair.status, "paired");
  assert.equal(pair.nfc.codePoints, 3);
  assert.equal(pair.nfd.codePoints, 3);
  assert.equal(pair.codePointDifference, 0);
  assert.equal(pair.estimatedDifference, 0);
  assert.equal(pair.roundingDifference, 0);
  assert.equal(pair.crossesFourCharBoundary, false);
  assert.equal(pair.measuredDifference, 0);
  assert.equal(pair.signedErrorDifference, 0);
  assert.equal(pair.absoluteErrorDifference, 0);
  assert.equal(pair.errorDifferenceCause, "none");
  assert.equal(JSON.stringify(result).includes(emojiText), false);
});

test("synthetic: rejects pairing compatibility-only matches and unrelated text", () => {
  const compatLigature = "\ufb01"; // "ﬁ"
  const compatExpanded = "fi";

  const result = compareNormalizationPairs([
    {
      source: "synthetic:compat",
      item: "tool-arg",
      deliveryStage: "lookup",
      form: "NFC",
      context: compatLigature,
      measuredTokens: 1,
    },
    {
      source: "synthetic:compat",
      item: "tool-arg",
      deliveryStage: "lookup",
      form: "NFD",
      context: compatExpanded,
      measuredTokens: 1,
    },
    {
      source: "synthetic:unrelated",
      item: "tool-other",
      deliveryStage: "lookup",
      form: "NFC",
      context: "alpha",
      measuredTokens: 1,
    },
    {
      source: "synthetic:unrelated",
      item: "tool-other",
      deliveryStage: "lookup",
      form: "NFD",
      context: "beta",
      measuredTokens: 1,
    },
  ]);

  assert.equal(result.pairCount, 0);
  assert.equal(result.nonEquivalentCount, 2);
  assert.equal(result.compatibilityOnlyCount, 1);

  const [compat, unrelated] = result.pairs;
  assert.equal(compat.status, "non-equivalent");
  assert.equal(compat.compatibilityOnly, true);
  assert.equal(compat.estimatedDifference, null);
  assert.equal(compat.measuredDifference, null);
  assert.equal(compat.errorDifferenceCause, null);

  assert.equal(unrelated.status, "non-equivalent");
  assert.equal(unrelated.compatibilityOnly, false);
  assert.equal(unrelated.estimatedDifference, null);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(compatLigature), false);
  assert.equal(serialized.includes("alpha"), false);
  assert.equal(serialized.includes("beta"), false);
});

test("synthetic: reports repeated observations as ambiguous without inventing measurements", () => {
  const nfc = "caf\u00e9";
  const nfd = "cafe\u0301";

  const result = compareNormalizationPairs([
    {
      source: "synthetic:repeat",
      item: "skill-1",
      deliveryStage: "full",
      form: "NFC",
      context: nfc,
      measuredTokens: 2,
    },
    {
      source: "synthetic:repeat",
      item: "skill-1",
      deliveryStage: "full",
      form: "NFC",
      context: nfc,
      measuredTokens: 3,
    },
    {
      source: "synthetic:repeat",
      item: "skill-1",
      deliveryStage: "full",
      form: "NFD",
      context: nfd,
      measuredTokens: 2,
    },
  ]);

  assert.equal(result.pairCount, 0);
  assert.equal(result.ambiguousCount, 1);
  assert.deepEqual(result.pairs[0], {
    source: "synthetic:repeat",
    item: "skill-1",
    deliveryStage: "full",
    status: "ambiguous",
    evidence: "synthetic",
    compatibilityOnly: false,
    missingForm: null,
    nfcCount: 2,
    nfdCount: 1,
    nfc: null,
    nfd: null,
    codePointDifference: null,
    estimatedDifference: null,
    crossesFourCharBoundary: null,
    roundingDifference: null,
    measuredDifference: null,
    signedErrorDifference: null,
    absoluteErrorDifference: null,
    errorDifferenceCause: null,
  });
});

test("synthetic: does not pair across source, item, or deliveryStage and reports missing sides", () => {
  const nfc = "\u00e9";
  const nfd = "e\u0301";

  const result = compareNormalizationPairs([
    {
      source: "synthetic:a",
      item: "skill-1",
      deliveryStage: "summary",
      form: "NFC",
      context: nfc,
    },
    {
      source: "synthetic:b",
      item: "skill-1",
      deliveryStage: "summary",
      form: "NFD",
      context: nfd,
      measuredTokens: 1,
    },
    {
      source: "synthetic:a",
      item: "skill-1",
      deliveryStage: "full",
      form: "NFD",
      context: nfd,
      measuredTokens: 0,
    },
  ]);

  assert.equal(result.pairCount, 0);
  assert.equal(result.missingCount, 3);
  assert.equal(result.pairs[0].missingForm, "NFD");
  assert.equal(result.pairs[0].nfc.measuredTokens, null);
  assert.equal(result.pairs[1].missingForm, "NFC");
  assert.equal(result.pairs[1].nfd.measuredTokens, 1);
  assert.equal(result.pairs[2].missingForm, "NFC");
  assert.equal(result.pairs[2].nfd.measuredTokens, 0);
});

test("reports real error metrics only from genuine supplied evidence", () => {
  const nfc = "caf\u00e9"; // est 1
  const nfd = "cafe\u0301"; // est 2

  const result = compareNormalizationPairs([
    // Synthetic pair should not affect real error metrics
    {
      source: "synthetic:noise",
      item: "s1",
      deliveryStage: "summary",
      form: "NFC",
      context: nfc,
      measuredTokens: 10,
    },
    {
      source: "synthetic:noise",
      item: "s1",
      deliveryStage: "summary",
      form: "NFD",
      context: nfd,
      measuredTokens: 1,
    },
    // Supplied pair 1: NFC abs err |1 - 2| = 1, NFD abs err |2 - 2| = 0 -> diff -1 (mag 1)
    {
      source: "tokenizer:example-a",
      item: "real-1",
      deliveryStage: "summary",
      form: "NFC",
      context: nfc,
      measuredTokens: 2,
      evidence: "supplied",
    },
    {
      source: "tokenizer:example-a",
      item: "real-1",
      deliveryStage: "summary",
      form: "NFD",
      context: nfd,
      measuredTokens: 2,
      evidence: "supplied",
    },
    // Supplied pair 2: NFC abs err |1 - 0| = 1, NFD abs err |2 - 0| = 2 -> diff 1 (mag 1)
    {
      source: "tokenizer:example-b",
      item: "real-2",
      deliveryStage: "full",
      form: "NFC",
      context: nfc,
      measuredTokens: 0,
    },
    {
      source: "tokenizer:example-b",
      item: "real-2",
      deliveryStage: "full",
      form: "NFD",
      context: nfd,
      measuredTokens: 0,
    },
    // Supplied pair 3 with unknown NFD measurement -> excluded from real error metrics
    {
      source: "tokenizer:example-c",
      item: "real-3",
      deliveryStage: "full",
      form: "NFC",
      context: nfc,
      measuredTokens: 1,
    },
    {
      source: "tokenizer:example-c",
      item: "real-3",
      deliveryStage: "full",
      form: "NFD",
      context: nfd,
      measuredTokens: null,
    },
  ]);

  assert.equal(result.pairCount, 4);
  assert.equal(result.syntheticPairCount, 1);
  assert.equal(result.syntheticMeasuredPairCount, 1);
  assert.equal(result.realMeasuredPairCount, 2);
  assert.equal(result.realMeanAbsoluteErrorDifference, 1);
  assert.equal(result.realMaxAbsoluteErrorDifference, 1);

  const unknownPair = result.pairs.find((p) => p.item === "real-3");
  assert.equal(unknownPair.status, "paired");
  assert.equal(unknownPair.evidence, "supplied");
  assert.equal(unknownPair.estimatedDifference, 1);
  assert.equal(unknownPair.measuredDifference, null);
  assert.equal(unknownPair.errorDifferenceCause, null);
});

test("rejects unnormalized or invalid inputs without echoing context text", () => {
  const secretNfd = "secret-e\u0301-text";
  assert.throws(
    () =>
      compareNormalizationPairs([
        {
          source: "synthetic:bad-form",
          item: "i1",
          deliveryStage: "full",
          form: "NFC",
          context: secretNfd,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secretNfd), false);
      return true;
    },
  );

  assert.throws(() => compareNormalizationPairs(null), TypeError);
  assert.throws(() => compareNormalizationPairs([null]), TypeError);
  assert.throws(
    () =>
      compareNormalizationPairs([
        {
          source: "synthetic:bad",
          item: "i1",
          deliveryStage: "full",
          form: "NFKC",
          context: "abc",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareNormalizationPairs([
        {
          source: "synthetic:bad",
          item: "i1",
          deliveryStage: "full",
          form: "NFC",
          context: "abc",
          evidence: "guessed",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareNormalizationPairs([
        {
          source: "   ",
          item: "i1",
          deliveryStage: "full",
          form: "NFC",
          context: "abc",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareNormalizationPairs([
        {
          source: "synthetic:bad",
          item: "i1",
          deliveryStage: "full",
          form: "NFC",
          context: "abc",
          measuredTokens: -1,
        },
      ]),
    RangeError,
  );
});

test("does not mutate frozen input arrays or entries", () => {
  const entryA = Object.freeze({
    source: "synthetic:frozen",
    item: "frozen-item",
    deliveryStage: "summary",
    form: "NFC",
    context: "caf\u00e9",
    measuredTokens: -0,
  });
  const entryB = Object.freeze({
    source: "synthetic:frozen",
    item: "frozen-item",
    deliveryStage: "summary",
    form: "NFD",
    context: "cafe\u0301",
    measuredTokens: 0,
  });
  const input = Object.freeze([entryA, entryB]);

  const result = compareNormalizationPairs(input);
  assert.equal(result.pairCount, 1);
  assert.equal(Object.is(result.pairs[0].nfc.measuredTokens, 0), true);
  assert.equal(Object.is(result.pairs[0].measuredDifference, 0), true);
});

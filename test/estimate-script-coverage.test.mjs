import test from "node:test";
import assert from "node:assert/strict";
import {
  SCRIPT_BUCKET_ORDER,
  classifyScriptBucket,
  reportEstimateScriptCoverage,
} from "../packages/core/src/estimate-script-coverage.ts";

test("empty observations return absent evidence totals and no sources", () => {
  const report = reportEstimateScriptCoverage([]);

  assert.equal(report.totalCount, 0);
  assert.equal(report.measuredCount, 0);
  assert.equal(report.missingCount, 0);
  assert.deepEqual(report.items, []);
  assert.deepEqual(report.sources, []);
  assert.match(report.groupingBasis, /Unicode script/i);
  assert.doesNotMatch(report.groupingBasis, /detect(?:s|ing)? language/i);
  assert.match(report.evidenceNote, /no real accuracy claim/i);
});

test("classifies Latin, Han, mixed, and other script buckets while ignoring neutral punctuation", () => {
  assert.equal(classifyScriptBucket("hello, world! (2026) — test."), "latin");
  assert.equal(classifyScriptBucket("你好，世界！。"), "han");
  assert.equal(classifyScriptBucket("cafe\u0301"), "latin");
  assert.equal(classifyScriptBucket("hello 你好"), "mixed");
  assert.equal(classifyScriptBucket("hello Привет"), "mixed");
  assert.equal(classifyScriptBucket("你好 あ"), "mixed");
  assert.equal(classifyScriptBucket("Привет"), "other");
  assert.equal(classifyScriptBucket("こんにちは"), "other");
  assert.equal(classifyScriptBucket("... !? , ; : () [] {}"), "other");
  assert.equal(classifyScriptBucket("   \t\r\n  "), "other");
  assert.equal(classifyScriptBucket("12345 67890"), "other");
  assert.equal(classifyScriptBucket(""), "other");
  assert.equal(classifyScriptBucket("😀🔥✅"), "other");
  assert.equal(classifyScriptBucket("hello 😀"), "latin");
});

test("handles supplementary Unicode code points in both classification and estimation", () => {
  // U+20000 is CJK Unified Ideograph Extension B (Script=Han, surrogate pair).
  const supplementaryHan = "\u{20000}\u{20001}\u{20002}\u{20003}";
  // U+10437 is Deseret Small Letter Yee (supplementary non-Latin, non-Han script).
  const supplementaryDeseret = "\u{10437}";
  const supplementaryMixed = `a\u{20000}b\u{1F600}`;

  assert.equal(classifyScriptBucket(supplementaryHan), "han");
  assert.equal(classifyScriptBucket(supplementaryDeseret), "other");
  assert.equal(classifyScriptBucket(supplementaryMixed), "mixed");
  assert.equal(classifyScriptBucket(`a${supplementaryDeseret}`), "mixed");

  const report = reportEstimateScriptCoverage([
    {
      id: "synthetic-supp-han",
      context: supplementaryHan, // 4 code points -> estimate 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:unicode",
    },
    {
      id: "synthetic-supp-deseret",
      context: supplementaryDeseret, // 1 code point -> estimate 1
      measuredTokens: 1, // signed 0, abs 0
      source: "synthetic:unicode",
    },
    {
      id: "synthetic-supp-mixed",
      context: supplementaryMixed, // 4 code points -> estimate 1
      measuredTokens: 2, // signed -1, abs 1
      source: "synthetic:unicode",
    },
  ]);

  assert.equal(report.totalCount, 3);
  assert.equal(report.measuredCount, 3);
  assert.equal(report.missingCount, 0);

  const byId = new Map(report.items.map((item) => [item.id, item]));
  assert.equal(byId.get("synthetic-supp-han")?.script, "han");
  assert.equal(byId.get("synthetic-supp-han")?.estimatedTokens, 1);
  assert.equal(byId.get("synthetic-supp-han")?.signedError, -2);
  assert.equal(byId.get("synthetic-supp-han")?.absoluteError, 2);

  assert.equal(byId.get("synthetic-supp-deseret")?.script, "other");
  assert.equal(byId.get("synthetic-supp-deseret")?.estimatedTokens, 1);
  assert.equal(byId.get("synthetic-supp-deseret")?.signedError, 0);

  assert.equal(byId.get("synthetic-supp-mixed")?.script, "mixed");
  assert.equal(byId.get("synthetic-supp-mixed")?.estimatedTokens, 1);
  assert.equal(byId.get("synthetic-supp-mixed")?.signedError, -1);

  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(supplementaryHan), false);
  assert.equal(serialized.includes(supplementaryDeseret), false);
  assert.equal(serialized.includes(supplementaryMixed), false);
  assert.equal(serialized.includes("context"), false);
});

test("keeps sources separate and reports comparable, unbalanced, insufficient, and absent coverage", () => {
  const report = reportEstimateScriptCoverage([
    // source: comparable (latin & han both measured)
    {
      id: "synthetic-comp-latin",
      context: "abcd", // 4 code points -> 1
      measuredTokens: 1, // signed 0, abs 0
      source: "synthetic:comparable",
    },
    {
      id: "synthetic-comp-han",
      context: "工具定義", // 4 code points -> 1
      measuredTokens: 4, // signed -3, abs 3
      source: "synthetic:comparable",
    },
    // source: unbalanced (latin & han measured, mixed present but missing)
    {
      id: "synthetic-unbal-latin",
      context: "abcdefgh", // 2
      measuredTokens: 1, // signed +1, abs 1
      source: "synthetic:unbalanced",
    },
    {
      id: "synthetic-unbal-han",
      context: "中文測試", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:unbalanced",
    },
    {
      id: "synthetic-unbal-mixed",
      context: "test 中文", // 7 code points -> 2
      measuredTokens: null,
      source: "synthetic:unbalanced",
    },
    // source: insufficient (only latin measured)
    {
      id: "synthetic-insuff-latin",
      context: "abcd", // 1
      measuredTokens: 2, // signed -1, abs 1
      source: "synthetic:insufficient",
    },
    // source: absent (punctuation alone, no measured tokens)
    {
      id: "synthetic-absent-punct",
      context: "..., !!! ---", // 12 code points -> 3
      measuredTokens: undefined,
      source: "synthetic:absent",
    },
  ]);

  assert.deepEqual(
    report.sources.map((s) => s.source),
    [
      "synthetic:absent",
      "synthetic:comparable",
      "synthetic:insufficient",
      "synthetic:unbalanced",
    ],
  );

  const bySource = new Map(report.sources.map((s) => [s.source, s]));

  const absent = bySource.get("synthetic:absent");
  assert.equal(absent?.coverageStatus, "absent");
  assert.equal(absent?.measuredCount, 0);
  assert.equal(absent?.missingCount, 1);
  assert.deepEqual(absent?.measuredScripts, []);
  assert.deepEqual(absent?.unmeasuredScripts, ["other"]);
  assert.deepEqual(absent?.absentScripts, ["latin", "han", "mixed"]);
  const absentOther = absent?.buckets.find((b) => b.script === "other");
  assert.equal(absentOther?.meanSignedError, null);
  assert.equal(absentOther?.meanAbsoluteError, null);
  assert.equal(absentOther?.measuredShare, 0);

  const comparable = bySource.get("synthetic:comparable");
  assert.equal(comparable?.coverageStatus, "comparable");
  assert.deepEqual(comparable?.measuredScripts, ["latin", "han"]);
  assert.deepEqual(comparable?.unmeasuredScripts, []);
  assert.deepEqual(comparable?.absentScripts, ["mixed", "other"]);
  assert.deepEqual(
    comparable?.buckets.map((b) => b.script),
    SCRIPT_BUCKET_ORDER,
  );
  const compMixed = comparable?.buckets.find((b) => b.script === "mixed");
  assert.equal(compMixed?.totalCount, 0);
  assert.equal(compMixed?.measuredShare, null);
  assert.equal(compMixed?.meanSignedError, null);
  assert.equal(compMixed?.meanAbsoluteError, null);

  const insufficient = bySource.get("synthetic:insufficient");
  assert.equal(insufficient?.coverageStatus, "insufficient");
  assert.deepEqual(insufficient?.measuredScripts, ["latin"]);
  assert.deepEqual(insufficient?.unmeasuredScripts, []);
  assert.deepEqual(insufficient?.absentScripts, ["han", "mixed", "other"]);

  const unbalanced = bySource.get("synthetic:unbalanced");
  assert.equal(unbalanced?.coverageStatus, "unbalanced");
  assert.equal(unbalanced?.measuredCount, 2);
  assert.equal(unbalanced?.missingCount, 1);
  assert.deepEqual(unbalanced?.measuredScripts, ["latin", "han"]);
  assert.deepEqual(unbalanced?.unmeasuredScripts, ["mixed"]);
  assert.deepEqual(unbalanced?.absentScripts, ["other"]);
});

test("distinguishes measured zero from missing observations and normalizes negative zero", () => {
  const report = reportEstimateScriptCoverage([
    {
      id: "synthetic-measured-zero",
      context: "", // 0 code points -> 0
      measuredTokens: -0, // signed 0, abs 0
      source: "synthetic:zero",
    },
    {
      id: "synthetic-missing-null",
      context: "....", // 4 code points -> 1
      measuredTokens: null,
      source: "synthetic:zero",
    },
    {
      id: "synthetic-cancelling-plus",
      context: "a".repeat(12), // 3
      measuredTokens: 1, // signed +2, abs 2
      source: "synthetic:zero",
    },
    {
      id: "synthetic-cancelling-minus",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:zero",
    },
  ]);

  const source = report.sources[0];
  assert.equal(source.measuredCount, 3);
  assert.equal(source.missingCount, 1);

  const otherBucket = source.buckets.find((b) => b.script === "other");
  assert.equal(otherBucket?.totalCount, 2);
  assert.equal(otherBucket?.measuredCount, 1);
  assert.equal(otherBucket?.missingCount, 1);
  assert.equal(otherBucket?.measuredShare, 0.5);
  assert.equal(Object.is(otherBucket?.totalSignedError, 0), true);
  assert.equal(Object.is(otherBucket?.meanSignedError, 0), true);
  assert.equal(otherBucket?.meanAbsoluteError, 0);

  const latinBucket = source.buckets.find((b) => b.script === "latin");
  assert.equal(latinBucket?.measuredCount, 2);
  assert.equal(latinBucket?.missingCount, 0);
  assert.equal(Object.is(latinBucket?.totalSignedError, 0), true);
  assert.equal(Object.is(latinBucket?.meanSignedError, 0), true);
  assert.equal(latinBucket?.totalAbsoluteError, 4);
  assert.equal(latinBucket?.meanAbsoluteError, 2);
});

test("rejects invalid observations without echoing context text", () => {
  const privateContext = "synthetic-private-text-do-not-echo";

  assert.throws(
    () =>
      reportEstimateScriptCoverage([
        {
          id: "synthetic-bad",
          context: privateContext,
          measuredTokens: -1,
          source: "synthetic:invalid",
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(privateContext), false);
      return true;
    },
  );
});

test("produces deterministic source ordering independent of input order", () => {
  const records = Object.freeze([
    Object.freeze({
      id: "synthetic-z",
      context: "abcd",
      measuredTokens: 1,
      source: "synthetic:z",
    }),
    Object.freeze({
      id: "synthetic-a",
      context: "中文測試",
      measuredTokens: 2,
      source: "synthetic:a",
    }),
  ]);

  const forward = reportEstimateScriptCoverage(records);
  const reverse = reportEstimateScriptCoverage([...records].reverse());

  assert.deepEqual(forward.sources, reverse.sources);
  assert.deepEqual(
    forward.sources.map((s) => s.source),
    ["synthetic:a", "synthetic:z"],
  );
});

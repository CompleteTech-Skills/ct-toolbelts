import assert from "node:assert/strict";
import test from "node:test";
import {
  CONDITIONAL_EXCEPTION_PAIRS,
  STATED_CONDITIONAL_EXCEPTION_CONTROLS,
  classifyConditionalExceptionOutcome,
  evaluateConditionalExceptionAccuracy,
} from "../packages/core/src/inference-conditional-exception-accuracy.ts";
import {
  MAX_USE_CASE_LENGTH,
  inferFields,
} from "../packages/core/src/infer-fields.ts";

test("synthetic pairs are explicitly labelled and report makes no real-accuracy claim", () => {
  const report = evaluateConditionalExceptionAccuracy();

  assert.equal(report.validationBasis, "synthetic-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.maxUseCaseLength, MAX_USE_CASE_LENGTH);
  assert.equal(report.counts.pairs, CONDITIONAL_EXCEPTION_PAIRS.length);
  assert.equal(
    report.counts.statedControls,
    STATED_CONDITIONAL_EXCEPTION_CONTROLS.length,
  );
  for (const pair of report.pairs) {
    assert.equal(pair.synthetic, true);
  }
  for (const control of report.statedControls) {
    assert.equal(control.synthetic, true);
  }
});

test("evaluates real inferFields output across paired descriptions", () => {
  const report = evaluateConditionalExceptionAccuracy();
  const byId = new Map(report.pairs.map((pair) => [pair.id, pair]));

  // All baseline without-exception descriptions match exactly
  assert.equal(report.counts.withoutExceptionExact, report.counts.pairs);
  assert.equal(report.counts.withoutExceptionMissed, 0);

  // Plain inline, comma, semicolon, parenthetical, unrelated-next-sentence,
  // repeated, distinct-repeated, and overlong-then-short preserve the exception
  for (const id of [
    "synthetic-plain-inline",
    "synthetic-comma-before-exception",
    "synthetic-semicolon-before-exception",
    "synthetic-parenthetical-exception",
    "synthetic-unrelated-next-sentence",
    "synthetic-repeated-condition",
    "synthetic-distinct-repeated-conditions",
    "synthetic-overlong-then-short",
  ]) {
    const pair = byId.get(id);
    assert.ok(pair, `missing pair ${id}`);
    assert.equal(pair.withException.outcome, "preserved", id);
    assert.equal(pair.withException.origin, "worked-out", id);
    assert.equal(pair.withException.baseConditionPresent, true, id);
    assert.equal(pair.withException.exceptionQualifierPresent, true, id);
  }

  // Unrelated next sentence must not leak into the inferred use case
  const unrelated = byId.get("synthetic-unrelated-next-sentence");
  assert.equal(unrelated.withException.unrelatedSentenceLeaked, false);

  // Sentence period before Unless splits the clause under current inferFields
  const period = byId.get("synthetic-period-before-exception");
  assert.equal(period.withException.outcome, "omitted-qualifier");
  assert.equal(period.withException.baseConditionPresent, true);
  assert.equal(period.withException.exceptionQualifierPresent, false);

  // Double-check against direct inferFields call
  const direct = inferFields({
    id: "skill:direct-period-check",
    name: "synthetic-config-checker",
    description:
      "Use this skill when checking staging configs. Unless the cluster is read-only.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  });
  assert.deepEqual(direct.useCases, {
    value: ["checking staging configs"],
    origin: "worked-out",
  });

  // Aggregate counts add up to total pairs
  assert.equal(report.counts.preserved, 8);
  assert.equal(report.counts.omittedQualifier, 1);
  assert.equal(report.counts.abstained, 0);
  assert.equal(report.counts.attachedToOther, 0);
  assert.equal(report.counts.unexpected, 0);
});

test("repeated conditions deduplicate and overlong phrase falls through to shorter valid phrase", () => {
  const report = evaluateConditionalExceptionAccuracy();
  const byId = new Map(report.pairs.map((pair) => [pair.id, pair]));

  const repeated = byId.get("synthetic-repeated-condition");
  assert.deepEqual(repeated.withException.actual, [
    "reviewing draft budgets unless the ledger is locked",
  ]);

  const distinct = byId.get("synthetic-distinct-repeated-conditions");
  assert.deepEqual(distinct.withException.actual, [
    "reviewing draft budgets unless the ledger is locked",
    "exporting quarterly reports unless archived",
  ]);

  const overlongPair = CONDITIONAL_EXCEPTION_PAIRS.find(
    (pair) => pair.id === "synthetic-overlong-then-short",
  );
  const firstSentence = overlongPair.withException.description.split(".")[0];
  const firstPhrase = firstSentence.replace(/^Use when\s+/iu, "");
  assert.ok(
    firstPhrase.length > MAX_USE_CASE_LENGTH,
    `expected overlong first phrase > ${MAX_USE_CASE_LENGTH}, got ${firstPhrase.length}`,
  );

  const overlong = byId.get("synthetic-overlong-then-short");
  assert.deepEqual(overlong.withException.actual, [
    "auditing receipts unless the charge is waived",
  ]);
});

test("source-stated control preserves labels verbatim and is counted separately", () => {
  const report = evaluateConditionalExceptionAccuracy();

  assert.equal(report.counts.statedControls, 1);
  assert.equal(report.counts.statedPreserved, 1);
  assert.equal(report.counts.statedChanged, 0);
  assert.equal(report.statedControls[0].origin, "stated");
  assert.equal(report.statedControls[0].preserved, true);
  assert.deepEqual(report.statedControls[0].actual, [
    "owner-stated staging check unless read-only",
  ]);
});

test("classifier distinguishes preserved, omitted-qualifier, abstained, attached-to-other, and unexpected", () => {
  assert.equal(
    classifyConditionalExceptionOutcome({
      actual: ["checking staging configs unless frozen"],
      expected: ["checking staging configs unless frozen"],
      baseCondition: "checking staging configs",
      exceptionQualifier: "frozen",
    }),
    "preserved",
  );

  assert.equal(
    classifyConditionalExceptionOutcome({
      actual: ["checking staging configs"],
      expected: ["checking staging configs unless frozen"],
      baseCondition: "checking staging configs",
      exceptionQualifier: "frozen",
    }),
    "omitted-qualifier",
  );

  assert.equal(
    classifyConditionalExceptionOutcome({
      actual: [],
      expected: ["checking staging configs unless frozen"],
      baseCondition: "checking staging configs",
      exceptionQualifier: "frozen",
    }),
    "abstained",
  );

  assert.equal(
    classifyConditionalExceptionOutcome({
      actual: ["checking staging configs", "exporting logs unless frozen"],
      expected: ["checking staging configs unless frozen", "exporting logs"],
      baseCondition: "checking staging configs",
      exceptionQualifier: "frozen",
    }),
    "attached-to-other",
  );

  assert.equal(
    classifyConditionalExceptionOutcome({
      actual: ["something unrelated"],
      expected: ["checking staging configs unless frozen"],
      baseCondition: "checking staging configs",
      exceptionQualifier: "frozen",
    }),
    "unexpected",
  );
});

test("rejects duplicate pair ids and non-synthetic pairs without side effects", () => {
  const sample = CONDITIONAL_EXCEPTION_PAIRS[0];
  assert.throws(
    () => evaluateConditionalExceptionAccuracy([sample, sample], []),
    /duplicate pair id/,
  );
  assert.throws(
    () =>
      evaluateConditionalExceptionAccuracy(
        [{ ...sample, id: "unmarked", synthetic: false }],
        [],
      ),
    /must be explicitly marked synthetic/,
  );
});

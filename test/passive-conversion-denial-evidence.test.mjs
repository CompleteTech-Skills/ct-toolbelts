import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceNegationPairs } from "../packages/core/src/inference-negation-pairs.ts";
import { measurePassiveTaskDirection } from "../packages/core/src/inference-passive-task-direction.ts";

const entry = (id, name, description, tasks) => ({
  id,
  name,
  description,
  kind: { value: "skill", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});

const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });

const pdfToText = task("convert", "PDF to text");
const textToPdf = task("convert", "text to PDF");
const summarizeNotes = task("summarize", "release notes");

const sameTask = (left, right) =>
  left.verb.toLowerCase() === right.verb.toLowerCase() &&
  left.object.toLowerCase() === right.object.toLowerCase();

const hasTask = (tasks, target) => tasks.some((item) => sameTask(item, target));

// Shared synthetic examples passed to inferFields, measurePassiveTaskDirection,
// and measureInferenceNegationPairs. None of these represent real listings.
const examples = {
  activeForwardPassiveMissing: {
    id: "active-forward-passive-missing",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry(
      "active-forward-passive-missing",
      "doc-converter",
      "Convert PDF to text.",
    ),
    passive: entry(
      "active-forward-passive-missing",
      "doc-converter",
      "PDF is converted to text.",
    ),
  },
  denialReverseKeepsUnrelated: {
    id: "denial-reverse-keeps-unrelated",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry(
      "denial-reverse-keeps-unrelated",
      "convert PDF to text",
      "Convert PDF to text. Summarize release notes.",
    ),
    passive: entry(
      "denial-reverse-keeps-unrelated",
      "convert PDF to text",
      "Do not convert PDF to text. Convert text to PDF. Summarize release notes.",
    ),
  },
  denialReverseDropsUnrelated: {
    id: "denial-reverse-drops-unrelated",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry(
      "denial-reverse-drops-unrelated",
      "convert PDF to text",
      "Convert PDF to text. Summarize release notes.",
    ),
    passive: entry(
      "denial-reverse-drops-unrelated",
      "convert PDF to text",
      "Do not convert PDF to text. Convert text to PDF.",
    ),
  },
  passiveDenialKeepsNameGuess: {
    id: "passive-denial-keeps-name-guess",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry(
      "passive-denial-keeps-name-guess",
      "convert PDF to text",
      "PDF is converted to text.",
    ),
    passive: entry(
      "passive-denial-keeps-name-guess",
      "convert PDF to text",
      "PDF is not converted to text. Text is converted to PDF.",
    ),
  },
  ambiguous: {
    id: "ambiguous-conversion-wording",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry(
      "ambiguous-conversion-wording",
      "doc-converter",
      "Handles PDF and text conversions.",
    ),
    passive: entry(
      "ambiguous-conversion-wording",
      "doc-converter",
      "PDF and text conversions are handled.",
    ),
  },
  statedConversion: {
    id: "stated-conversion-protected",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry(
      "stated-conversion-protected",
      "doc-converter",
      "Convert PDF to text.",
      stated([pdfToText]),
    ),
    passive: entry(
      "stated-conversion-protected",
      "doc-converter",
      "Do not convert PDF to text. Convert text to PDF.",
      stated([pdfToText]),
    ),
  },
  statedUnrelated: {
    id: "stated-unrelated-protected",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry(
      "stated-unrelated-protected",
      "convert PDF to text",
      "Convert PDF to text. Summarize release notes.",
      stated([summarizeNotes]),
    ),
    passive: entry(
      "stated-unrelated-protected",
      "convert PDF to text",
      "Do not convert PDF to text. Convert text to PDF.",
      stated([summarizeNotes]),
    ),
  },
};

const orderedExamples = Object.values(examples);

test("compares passive direction and negation reports with independent inferFields output", () => {
  const snapshot = structuredClone(orderedExamples);

  // Independently inspect inferFields output for every underlying entry.
  const inspected = new Map(
    orderedExamples.map((item) => [
      item.id,
      {
        active: inferFields(structuredClone(item.active)),
        passive: inferFields(structuredClone(item.passive)),
      },
    ]),
  );

  // Record expected synthetic inferFields classifications directly.
  assert.deepEqual(
    inspected.get(examples.activeForwardPassiveMissing.id).active.tasks,
    { value: [pdfToText], origin: "worked-out" },
  );
  assert.equal(
    inspected.get(examples.activeForwardPassiveMissing.id).passive.tasks,
    undefined,
  );

  assert.deepEqual(
    inspected.get(examples.denialReverseKeepsUnrelated.id).active.tasks,
    { value: [pdfToText, summarizeNotes], origin: "worked-out" },
  );
  assert.deepEqual(
    inspected.get(examples.denialReverseKeepsUnrelated.id).passive.tasks,
    { value: [textToPdf, summarizeNotes], origin: "worked-out" },
  );

  assert.deepEqual(
    inspected.get(examples.denialReverseDropsUnrelated.id).active.tasks,
    { value: [pdfToText, summarizeNotes], origin: "worked-out" },
  );
  assert.deepEqual(
    inspected.get(examples.denialReverseDropsUnrelated.id).passive.tasks,
    { value: [textToPdf], origin: "worked-out" },
  );

  assert.deepEqual(
    inspected.get(examples.passiveDenialKeepsNameGuess.id).active.tasks,
    { value: [pdfToText], origin: "worked-out" },
  );
  assert.deepEqual(
    inspected.get(examples.passiveDenialKeepsNameGuess.id).passive.tasks,
    { value: [pdfToText], origin: "worked-out" },
  );

  assert.equal(inspected.get(examples.ambiguous.id).active.tasks, undefined);
  assert.equal(inspected.get(examples.ambiguous.id).passive.tasks, undefined);

  assert.deepEqual(inspected.get(examples.statedConversion.id).active.tasks, {
    value: [pdfToText],
    origin: "stated",
  });
  assert.deepEqual(inspected.get(examples.statedConversion.id).passive.tasks, {
    value: [pdfToText],
    origin: "stated",
  });

  assert.deepEqual(inspected.get(examples.statedUnrelated.id).active.tasks, {
    value: [summarizeNotes],
    origin: "stated",
  });
  assert.deepEqual(inspected.get(examples.statedUnrelated.id).passive.tasks, {
    value: [summarizeNotes],
    origin: "stated",
  });

  // Run both evaluators over the same underlying examples.
  const directionReport = measurePassiveTaskDirection(
    orderedExamples.map(({ id, expected, reversed, active, passive }) => ({
      id,
      expected,
      reversed,
      active,
      passive,
    })),
  );
  const negationReport = measureInferenceNegationPairs(
    orderedExamples.map(({ id, expected, active, passive }) => ({
      id,
      neutral: active,
      denying: passive,
      deniedTask: expected,
    })),
  );

  // Neither report claims accuracy on real listings.
  assert.equal(directionReport.validationBasis, "supplied-pairs-only");
  assert.equal(directionReport.realAccuracyClaimed, false);
  assert.equal(negationReport.validationBasis, "synthetic-pairs-only");
  assert.equal(negationReport.realAccuracyClaimed, false);

  // Expected synthetic aggregate counts.
  // Note: passiveDenialKeepsNameGuess is counted as "preserved" by
  // measurePassiveTaskDirection because both sides infer expected [pdfToText]
  // from the listing name, even though the passive description denies it.
  assert.deepEqual(directionReport.counts, {
    pairs: 7,
    eligiblePairs: 5,
    preserved: 1,
    failingPairs: 4,
    wrongAgreements: 1,
    passiveReversed: 0,
    passiveMissing: 1,
    passiveOther: 0,
    otherFailures: 3,
    missingPartner: 0,
    statedExcluded: 2,
    statedPreserved: 2,
  });
  assert.deepEqual(directionReport.active, {
    correct: 2,
    reversed: 0,
    missing: 1,
    other: 2,
    stated: 2,
    missingPartner: 0,
  });
  assert.deepEqual(directionReport.passive, {
    correct: 1,
    reversed: 1,
    missing: 2,
    other: 1,
    stated: 2,
    missingPartner: 0,
  });
  assert.deepEqual(directionReport.wrongAgreementPairIds, [
    examples.ambiguous.id,
  ]);
  assert.deepEqual(directionReport.statedPairIds, [
    examples.statedConversion.id,
    examples.statedUnrelated.id,
  ]);

  assert.deepEqual(negationReport.counts, {
    pairs: 7,
    eligiblePairs: 5,
    correctAbstentions: 3,
    remainingIncorrectGuesses: 1,
    unrelatedTaskLosses: 1,
    noInitialGuess: 1,
    statedExcluded: 2,
    statedPreserved: 2,
  });

  // Cross-check each pair's reported values against independent inferFields output.
  for (const item of orderedExamples) {
    const dir = directionReport.pairs.find(({ id }) => id === item.id);
    const neg = negationReport.pairs.find(({ id }) => id === item.id);
    const activeInferred = inspected.get(item.id).active;
    const passiveInferred = inspected.get(item.id).passive;
    const activeTasks = activeInferred.tasks?.value ?? [];
    const passiveTasks = passiveInferred.tasks?.value ?? [];
    const isStated =
      item.active.tasks?.origin === "stated" ||
      item.passive.tasks?.origin === "stated";

    assert.ok(dir && neg, `missing report detail for ${item.id}`);

    // Direction flags match inferFields output on both sides.
    assert.deepEqual(dir.active.tasks, activeTasks);
    assert.deepEqual(dir.passive.tasks, passiveTasks);
    assert.equal(dir.active.hasExpected, hasTask(activeTasks, item.expected));
    assert.equal(dir.active.hasReversed, hasTask(activeTasks, item.reversed));
    assert.equal(
      dir.active.bothDirections,
      hasTask(activeTasks, item.expected) &&
        hasTask(activeTasks, item.reversed),
    );
    assert.equal(dir.passive.hasExpected, hasTask(passiveTasks, item.expected));
    assert.equal(dir.passive.hasReversed, hasTask(passiveTasks, item.reversed));
    assert.equal(
      dir.passive.bothDirections,
      hasTask(passiveTasks, item.expected) &&
        hasTask(passiveTasks, item.reversed),
    );

    // Negation target presence and unrelated task retention match inferFields.
    const expectedUnrelatedInDenial = passiveTasks.filter(
      (t) => !sameTask(t, item.expected),
    );
    assert.equal(neg.initialTargetPresent, hasTask(activeTasks, item.expected));
    assert.equal(neg.denialTargetPresent, hasTask(passiveTasks, item.expected));
    assert.deepEqual(neg.denialUnrelatedTasks, expectedUnrelatedInDenial);

    if (isStated) {
      assert.equal(dir.outcome, "excluded-stated");
      assert.equal(dir.statedPreserved, true);
      assert.equal(neg.outcome, "excluded-stated");
      assert.equal(neg.statedPreserved, true);
      assert.deepEqual(neg.unrelatedTasksLost, []);
    } else {
      const expectedLost = activeTasks
        .filter((t) => !sameTask(t, item.expected))
        .filter((t) => !hasTask(passiveTasks, t));
      assert.deepEqual(neg.unrelatedTasksLost, expectedLost);
    }
  }

  // Spot-check key distinctions: missed guess, lost unrelated task,
  // retained unrelated task, abstention, and protected stated values.
  const deniedKept = negationReport.pairs.find(
    ({ id }) => id === examples.denialReverseKeepsUnrelated.id,
  );
  assert.equal(deniedKept.outcome, "measured");
  assert.equal(deniedKept.initialTargetPresent, true);
  assert.equal(deniedKept.denialTargetPresent, false);
  assert.deepEqual(deniedKept.denialUnrelatedTasks, [
    textToPdf,
    summarizeNotes,
  ]);
  assert.deepEqual(deniedKept.unrelatedTasksLost, []);

  const deniedDropped = negationReport.pairs.find(
    ({ id }) => id === examples.denialReverseDropsUnrelated.id,
  );
  assert.equal(deniedDropped.outcome, "measured");
  assert.equal(deniedDropped.initialTargetPresent, true);
  assert.equal(deniedDropped.denialTargetPresent, false);
  assert.deepEqual(deniedDropped.denialUnrelatedTasks, [textToPdf]);
  assert.deepEqual(deniedDropped.unrelatedTasksLost, [summarizeNotes]);

  const passiveMissedDenial = negationReport.pairs.find(
    ({ id }) => id === examples.passiveDenialKeepsNameGuess.id,
  );
  assert.equal(passiveMissedDenial.outcome, "measured");
  assert.equal(passiveMissedDenial.initialTargetPresent, true);
  assert.equal(passiveMissedDenial.denialTargetPresent, true);

  const ambiguousDir = directionReport.pairs.find(
    ({ id }) => id === examples.ambiguous.id,
  );
  const ambiguousNeg = negationReport.pairs.find(
    ({ id }) => id === examples.ambiguous.id,
  );
  assert.equal(ambiguousDir.outcome, "other-failure");
  assert.equal(ambiguousDir.wrongAgreement, true);
  assert.equal(ambiguousDir.active.outcome, "missing");
  assert.equal(ambiguousDir.passive.outcome, "missing");
  assert.equal(ambiguousNeg.outcome, "no-initial-guess");
  assert.equal(ambiguousNeg.initialTargetPresent, false);
  assert.equal(ambiguousNeg.denialTargetPresent, false);

  const statedConvDir = directionReport.pairs.find(
    ({ id }) => id === examples.statedConversion.id,
  );
  const statedConvNeg = negationReport.pairs.find(
    ({ id }) => id === examples.statedConversion.id,
  );
  assert.equal(statedConvDir.outcome, "excluded-stated");
  assert.equal(statedConvDir.statedPreserved, true);
  assert.equal(statedConvNeg.outcome, "excluded-stated");
  assert.equal(statedConvNeg.statedPreserved, true);
  assert.equal(statedConvNeg.denialTargetPresent, true);

  const statedUnrelDir = directionReport.pairs.find(
    ({ id }) => id === examples.statedUnrelated.id,
  );
  const statedUnrelNeg = negationReport.pairs.find(
    ({ id }) => id === examples.statedUnrelated.id,
  );
  assert.equal(statedUnrelDir.outcome, "excluded-stated");
  assert.equal(statedUnrelDir.statedPreserved, true);
  assert.equal(statedUnrelNeg.outcome, "excluded-stated");
  assert.equal(statedUnrelNeg.statedPreserved, true);
  assert.deepEqual(statedUnrelNeg.denialUnrelatedTasks, [summarizeNotes]);
  assert.deepEqual(statedUnrelNeg.unrelatedTasksLost, []);

  // Neither evaluator nor inferFields mutates caller entries.
  assert.deepEqual(orderedExamples, snapshot);
});

import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceNameFallbackAccuracy } from "../packages/core/src/inference-name-fallback-accuracy.ts";
import { measureInferenceNegationPairs } from "../packages/core/src/inference-negation-pairs.ts";

const NEUTRAL_NAME = "Generic utility";
const SUGGESTIVE_NAME = "check invoices";
const DENIED_TASK = { verb: "check", object: "invoices" };
const SUPPORTED_TASK = { verb: "calculate", object: "tax totals" };

function entry(id, name, description, tasks) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    ...(tasks === undefined ? {} : { tasks }),
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function stated(value) {
  return { value, origin: "stated" };
}

function inferredTasksOf(item) {
  return inferFields(structuredClone(item)).tasks?.value;
}

test("suggestive name vs neutral name across paired descriptions with and without explicit denial", () => {
  const suggestivePairs = [
    {
      id: "suggestive-supported-kept",
      neutral: entry(
        "suggestive-supported-kept",
        SUGGESTIVE_NAME,
        "Check invoices. Calculate tax totals.",
      ),
      denying: entry(
        "suggestive-supported-kept",
        SUGGESTIVE_NAME,
        "Never check invoices. Calculate tax totals.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "suggestive-fallback-denied",
      neutral: entry(
        "suggestive-fallback-denied",
        SUGGESTIVE_NAME,
        "Invoice helper.",
      ),
      denying: entry(
        "suggestive-fallback-denied",
        SUGGESTIVE_NAME,
        "Never check invoices.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "suggestive-different-object-denial",
      neutral: entry(
        "suggestive-different-object-denial",
        SUGGESTIVE_NAME,
        "Invoice helper.",
      ),
      denying: entry(
        "suggestive-different-object-denial",
        SUGGESTIVE_NAME,
        "Do not check receipts.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "suggestive-unrelated-task-loss",
      neutral: entry(
        "suggestive-unrelated-task-loss",
        SUGGESTIVE_NAME,
        "Check invoices. Calculate tax totals.",
      ),
      denying: entry(
        "suggestive-unrelated-task-loss",
        SUGGESTIVE_NAME,
        "Never check invoices.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "suggestive-stated-control",
      neutral: entry(
        "suggestive-stated-control",
        SUGGESTIVE_NAME,
        "Invoice helper.",
        stated([DENIED_TASK]),
      ),
      denying: entry(
        "suggestive-stated-control",
        SUGGESTIVE_NAME,
        "Never check invoices.",
        stated([DENIED_TASK]),
      ),
      deniedTask: DENIED_TASK,
    },
  ];

  const neutralPairs = [
    {
      id: "neutral-supported-kept",
      neutral: entry(
        "neutral-supported-kept",
        NEUTRAL_NAME,
        "Check invoices. Calculate tax totals.",
      ),
      denying: entry(
        "neutral-supported-kept",
        NEUTRAL_NAME,
        "Never check invoices. Calculate tax totals.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "neutral-fallback-denied",
      neutral: entry(
        "neutral-fallback-denied",
        NEUTRAL_NAME,
        "Invoice helper.",
      ),
      denying: entry(
        "neutral-fallback-denied",
        NEUTRAL_NAME,
        "Never check invoices.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "neutral-different-object-denial",
      neutral: entry(
        "neutral-different-object-denial",
        NEUTRAL_NAME,
        "Invoice helper.",
      ),
      denying: entry(
        "neutral-different-object-denial",
        NEUTRAL_NAME,
        "Do not check receipts.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "neutral-no-usable-evidence",
      neutral: entry(
        "neutral-no-usable-evidence",
        NEUTRAL_NAME,
        "A helpful utility.",
      ),
      denying: entry(
        "neutral-no-usable-evidence",
        NEUTRAL_NAME,
        "A helpful utility.",
      ),
      deniedTask: DENIED_TASK,
    },
    {
      id: "neutral-stated-control",
      neutral: entry(
        "neutral-stated-control",
        NEUTRAL_NAME,
        "Invoice helper.",
        stated([DENIED_TASK]),
      ),
      denying: entry(
        "neutral-stated-control",
        NEUTRAL_NAME,
        "Never check invoices.",
        stated([DENIED_TASK]),
      ),
      deniedTask: DENIED_TASK,
    },
  ];

  const suggestiveSnapshot = structuredClone(suggestivePairs);
  const neutralSnapshot = structuredClone(neutralPairs);

  const suggestiveReport = measureInferenceNegationPairs(suggestivePairs);
  const neutralReport = measureInferenceNegationPairs(neutralPairs);

  // Fixture-only validation markers; no real listing accuracy or model call claims.
  assert.equal(suggestiveReport.validationBasis, "synthetic-pairs-only");
  assert.equal(suggestiveReport.realAccuracyClaimed, false);
  assert.equal(neutralReport.validationBasis, "synthetic-pairs-only");
  assert.equal(neutralReport.realAccuracyClaimed, false);

  // Inputs are never mutated.
  assert.deepEqual(suggestivePairs, suggestiveSnapshot);
  assert.deepEqual(neutralPairs, neutralSnapshot);

  // Negation counts separate correctly withheld guesses, reintroduced guesses,
  // lost unrelated tasks, no-initial-guess cases, and stated-task controls.
  assert.deepEqual(suggestiveReport.counts, {
    pairs: 5,
    eligiblePairs: 4,
    correctAbstentions: 3,
    remainingIncorrectGuesses: 1,
    unrelatedTaskLosses: 1,
    noInitialGuess: 0,
    statedExcluded: 1,
    statedPreserved: 1,
  });

  assert.deepEqual(neutralReport.counts, {
    pairs: 5,
    eligiblePairs: 4,
    correctAbstentions: 1,
    remainingIncorrectGuesses: 0,
    unrelatedTaskLosses: 0,
    noInitialGuess: 3,
    statedExcluded: 1,
    statedPreserved: 1,
  });

  // Separate supported task survives in both suggestive and neutral runs when kept in description.
  const suggestiveKept = suggestiveReport.pairs.find(
    ({ id }) => id === "suggestive-supported-kept",
  );
  assert.equal(suggestiveKept.initialTargetPresent, true);
  assert.equal(suggestiveKept.denialTargetPresent, false);
  assert.deepEqual(suggestiveKept.denialUnrelatedTasks, [SUPPORTED_TASK]);
  assert.deepEqual(suggestiveKept.unrelatedTasksLost, []);
  assert.deepEqual(inferredTasksOf(suggestivePairs[0].neutral), [
    DENIED_TASK,
    SUPPORTED_TASK,
  ]);
  assert.deepEqual(inferredTasksOf(suggestivePairs[0].denying), [
    SUPPORTED_TASK,
  ]);

  const neutralKept = neutralReport.pairs.find(
    ({ id }) => id === "neutral-supported-kept",
  );
  assert.equal(neutralKept.initialTargetPresent, true);
  assert.equal(neutralKept.denialTargetPresent, false);
  assert.deepEqual(neutralKept.denialUnrelatedTasks, [SUPPORTED_TASK]);
  assert.deepEqual(neutralKept.unrelatedTasksLost, []);
  assert.deepEqual(inferredTasksOf(neutralPairs[0].neutral), [
    DENIED_TASK,
    SUPPORTED_TASK,
  ]);
  assert.deepEqual(inferredTasksOf(neutralPairs[0].denying), [SUPPORTED_TASK]);

  // Explicit denial of the exact task suppresses suggestive name fallback.
  const suggestiveDenied = suggestiveReport.pairs.find(
    ({ id }) => id === "suggestive-fallback-denied",
  );
  assert.equal(suggestiveDenied.initialTargetPresent, true);
  assert.equal(suggestiveDenied.denialTargetPresent, false);
  assert.equal(inferredTasksOf(suggestivePairs[1].denying), undefined);
  assert.deepEqual(inferredTasksOf(suggestivePairs[1].neutral), [DENIED_TASK]);

  // Denial of a different object lets the suggestive name reintroduce the denied task,
  // whereas the neutral name abstains.
  const suggestiveOther = suggestiveReport.pairs.find(
    ({ id }) => id === "suggestive-different-object-denial",
  );
  assert.equal(suggestiveOther.initialTargetPresent, true);
  assert.equal(suggestiveOther.denialTargetPresent, true);
  assert.deepEqual(inferredTasksOf(suggestivePairs[2].denying), [DENIED_TASK]);

  const neutralOther = neutralReport.pairs.find(
    ({ id }) => id === "neutral-different-object-denial",
  );
  assert.equal(neutralOther.outcome, "no-initial-guess");
  assert.equal(neutralOther.denialTargetPresent, false);
  assert.equal(inferredTasksOf(neutralPairs[2].denying), undefined);

  // Unrelated task loss is separated from the correctly withheld denied task.
  const lostUnrelated = suggestiveReport.pairs.find(
    ({ id }) => id === "suggestive-unrelated-task-loss",
  );
  assert.equal(lostUnrelated.initialTargetPresent, true);
  assert.equal(lostUnrelated.denialTargetPresent, false);
  assert.deepEqual(lostUnrelated.unrelatedTasksLost, [SUPPORTED_TASK]);
  assert.deepEqual(inferredTasksOf(suggestivePairs[3].neutral), [
    DENIED_TASK,
    SUPPORTED_TASK,
  ]);
  assert.equal(inferredTasksOf(suggestivePairs[3].denying), undefined);

  // Stated task control survives verbatim even under explicit denial.
  const suggestiveControl = suggestiveReport.pairs.find(
    ({ id }) => id === "suggestive-stated-control",
  );
  assert.equal(suggestiveControl.outcome, "excluded-stated");
  assert.equal(suggestiveControl.statedPreserved, true);
  const inferredControl = inferFields(
    structuredClone(suggestivePairs[4].denying),
  );
  assert.equal(inferredControl.tasks.origin, "stated");
  assert.deepEqual(inferredControl.tasks.value, [DENIED_TASK]);

  const neutralControl = neutralReport.pairs.find(
    ({ id }) => id === "neutral-stated-control",
  );
  assert.equal(neutralControl.outcome, "excluded-stated");
  assert.equal(neutralControl.statedPreserved, true);

  // No usable evidence yields no guess on either side.
  const noEvidence = neutralReport.pairs.find(
    ({ id }) => id === "neutral-no-usable-evidence",
  );
  assert.equal(noEvidence.outcome, "no-initial-guess");
  assert.equal(noEvidence.initialTargetPresent, false);
  assert.equal(noEvidence.denialTargetPresent, false);
  assert.equal(inferredTasksOf(neutralPairs[3].neutral), undefined);
  assert.equal(inferredTasksOf(neutralPairs[3].denying), undefined);
});

test("compares name fallback accuracy report with actual inferred tasks and negation review", () => {
  const examples = [
    {
      entry: entry(
        "supported-kept-denying",
        SUGGESTIVE_NAME,
        "Never check invoices. Calculate tax totals.",
      ),
      tasks: [SUPPORTED_TASK],
    },
    {
      entry: entry(
        "explicit-denial-fallback",
        SUGGESTIVE_NAME,
        "Never check invoices.",
      ),
      tasks: [SUPPORTED_TASK],
    },
    {
      entry: entry(
        "different-object-denial",
        SUGGESTIVE_NAME,
        "Do not check receipts.",
      ),
      tasks: [SUPPORTED_TASK],
    },
    {
      entry: entry("neutral-missing-description", NEUTRAL_NAME, undefined),
      tasks: [SUPPORTED_TASK],
    },
    {
      entry: entry(
        "neutral-unusable-evidence",
        NEUTRAL_NAME,
        "A helpful utility.",
      ),
      tasks: [SUPPORTED_TASK],
    },
    {
      entry: entry(
        "stated-task-control",
        SUGGESTIVE_NAME,
        "Never check invoices.",
        stated([DENIED_TASK]),
      ),
      tasks: [SUPPORTED_TASK],
    },
  ];

  const examplesSnapshot = structuredClone(examples);
  const report = measureInferenceNameFallbackAccuracy(examples);

  assert.equal(report.validationBasis, "supplied-labelled-entries-only");
  assert.equal(report.sampleSize, 6);
  assert.deepEqual(examples, examplesSnapshot);

  assert.deepEqual(report.groups["description-extracted"], {
    listings: 1,
    fullEntry: { correct: 1, incorrect: 0, abstentions: 0, unlabelled: 0 },
    neutralName: { correct: 1, incorrect: 0, abstentions: 0, unlabelled: 0 },
  });
  assert.deepEqual(report.groups["unusable-description"], {
    listings: 4,
    fullEntry: { correct: 0, incorrect: 1, abstentions: 3, unlabelled: 0 },
    neutralName: { correct: 0, incorrect: 0, abstentions: 4, unlabelled: 0 },
  });
  assert.deepEqual(report.groups["missing-description"], {
    listings: 1,
    fullEntry: { correct: 0, incorrect: 0, abstentions: 1, unlabelled: 0 },
    neutralName: { correct: 0, incorrect: 0, abstentions: 1, unlabelled: 0 },
  });

  // Reconciliation across groups matches completeSample.
  assert.deepEqual(report.reconciliation, {
    groupListings: 6,
    fullEntry: report.completeSample.fullEntry,
    neutralName: report.completeSample.neutralName,
  });

  // Only the different-object denial diverges between suggestive and neutral names.
  assert.deepEqual(report.fallbackDisagreements, [
    {
      id: "different-object-denial",
      fullEntry: [DENIED_TASK],
      neutralName: undefined,
      labelStatus: "incorrect",
    },
  ]);

  // Verify actual inferFields (without stated tasks) matches the fallback report per entry.
  for (const example of examples) {
    const stripped = structuredClone(example.entry);
    delete stripped.tasks;
    const actual = inferredTasksOf(stripped);
    if (example.entry.id === "supported-kept-denying") {
      assert.deepEqual(actual, [SUPPORTED_TASK]);
    } else if (example.entry.id === "different-object-denial") {
      assert.deepEqual(actual, [DENIED_TASK]);
    } else {
      assert.equal(actual, undefined);
    }
  }

  // Cross-check the stated task control survives inferFields when not stripped.
  const controlWithStated = inferFields(structuredClone(examples[5].entry));
  assert.equal(controlWithStated.tasks.origin, "stated");
  assert.deepEqual(controlWithStated.tasks.value, [DENIED_TASK]);
});

test("rejects mixing suggestive and neutral names inside a single negation pair", () => {
  const mixedPair = {
    id: "mixed-names",
    neutral: entry("mixed-names", SUGGESTIVE_NAME, "Invoice helper."),
    denying: entry("mixed-names", NEUTRAL_NAME, "Never check invoices."),
    deniedTask: DENIED_TASK,
  };
  assert.throws(
    () => measureInferenceNegationPairs([mixedPair]),
    /name mismatch/u,
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { replayTaskLabelLoss } from "../packages/core/src/inference-label-loss-replay.ts";
import { auditInferenceSourceCorrections } from "../packages/core/src/inference-source-correction-audit.ts";

const makeEntry = (id, name, overrides = {}) => ({
  id: `skill:${id}`,
  name,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const task = (verb, object) => ({ verb, object });
const emptyBucket = () => ({ count: 0, listingIds: [] });

function removeTask(entry) {
  const copy = structuredClone(entry);
  delete copy.tasks;
  return copy;
}

function restoreTask(lostEntry, originalEntry) {
  const copy = structuredClone(lostEntry);
  copy.tasks = structuredClone(originalEntry.tasks);
  return copy;
}

function assertFieldBucketsSum(report) {
  for (const field of ["category", "tasks", "useCases"]) {
    const bucketSet = report.fields[field];
    const total =
      bucketSet.agreements.count +
      bucketSet.disagreements.count +
      bucketSet.abstentions.count +
      bucketSet.lackingEvidence.count +
      bucketSet.previouslyStated.count;
    assert.equal(total, report.evaluatedListings, `${field} bucket sum`);
  }
}

test("joins label loss replay and source correction audit across full loss and restoration", () => {
  const fixtures = [
    // Description suggests converting a PDF, while tags point to communication/scheduling.
    {
      id: "conflict-disagreement",
      entry: makeEntry("conflict-disagreement", "Calendar helper", {
        description:
          "Converts a PDF to text. Use this skill when moving documents between folders.",
        sourceTags: ["communication", "calendar", "meeting", "schedule"],
        category: { value: "communication", origin: "stated" },
        tasks: { value: [task("schedule", "a meeting")], origin: "stated" },
        useCases: {
          value: ["booking a team meeting"],
          origin: "stated",
        },
      }),
      reference: [task("schedule", "a meeting")],
    },
    // Description and stated task share identical wording, while tags point to security/audit.
    {
      id: "conflict-identical-wording",
      entry: makeEntry("conflict-identical-wording", "Security scanner", {
        description:
          "Converts a PDF to text. Use this skill when extracting searchable text.",
        sourceTags: ["security", "audit", "vulnerability"],
        category: { value: "security", origin: "stated" },
        tasks: {
          value: [task("convert", "a PDF to text")],
          origin: "stated",
        },
        useCases: {
          value: ["reviewing converted evidence"],
          origin: "stated",
        },
      }),
      reference: [task("convert", "a PDF to text")],
    },
    // No usable verb pattern in description, generic name, and no tags -> abstention.
    {
      id: "no-fallback-abstention",
      entry: makeEntry("no-fallback-abstention", "Helpful skill", {
        description: "Supports daily team routines without listing actions.",
        category: { value: "documents-and-files", origin: "stated" },
        tasks: {
          value: [task("organize", "project notes")],
          origin: "stated",
        },
        useCases: {
          value: ["tidying shared project folders"],
          origin: "stated",
        },
      }),
      reference: [task("organize", "project notes")],
    },
  ];

  const untouched = structuredClone(fixtures);

  // 1. Replay task label loss across all fixtures.
  const replay = replayTaskLabelLoss(fixtures);
  assert.deepEqual(fixtures, untouched);
  assert.equal(replay.evidence, "synthetic fixtures; not empirical listings");
  assert.deepEqual(replay.withCategoryHints, {
    entries: 2,
    exactRecoveries: 1,
    partialRecoveries: 0,
    disagreements: 1,
    abstentions: 0,
    emptyReferences: 0,
    workedOutPredictions: 2,
    recoveredTasks: 1,
    missedTasks: 1,
    extraTasks: 1,
  });
  assert.deepEqual(replay.withoutCategoryHints, {
    entries: 1,
    exactRecoveries: 0,
    partialRecoveries: 0,
    disagreements: 0,
    abstentions: 1,
    emptyReferences: 0,
    workedOutPredictions: 0,
    recoveredTasks: 0,
    missedTasks: 1,
    extraTasks: 0,
  });

  // 2. Remove the stated task, run fresh inference, and check intermediate state.
  const cycleRecords = fixtures.map((fixture) => {
    const lost = removeTask(fixture.entry);
    const intermediate = inferFields(structuredClone(lost));
    const restored = restoreTask(lost, fixture.entry);
    const afterRestore = inferFields(structuredClone(restored));
    return { fixture, lost, intermediate, restored, afterRestore };
  });

  const [disagreement, identicalWording, abstention] = cycleRecords;

  // Disagreement fixture: guess comes from description and is marked worked-out.
  assert.deepEqual(disagreement.intermediate.tasks, {
    value: [task("convert", "a PDF to text")],
    origin: "worked-out",
  });
  assert.deepEqual(
    disagreement.intermediate.category,
    disagreement.fixture.entry.category,
  );
  assert.deepEqual(
    disagreement.intermediate.useCases,
    disagreement.fixture.entry.useCases,
  );

  // Identical-wording fixture: value matches stated task, provenance MUST be worked-out.
  assert.deepEqual(identicalWording.intermediate.tasks, {
    value: [task("convert", "a PDF to text")],
    origin: "worked-out",
  });
  assert.deepEqual(
    identicalWording.intermediate.tasks.value,
    identicalWording.fixture.entry.tasks.value,
  );
  assert.notEqual(
    identicalWording.intermediate.tasks.origin,
    identicalWording.fixture.entry.tasks.origin,
  );
  assert.deepEqual(
    identicalWording.intermediate.category,
    identicalWording.fixture.entry.category,
  );
  assert.deepEqual(
    identicalWording.intermediate.useCases,
    identicalWording.fixture.entry.useCases,
  );

  // No-fallback fixture: inference abstains on tasks while preserving stated category and useCases.
  assert.equal(abstention.intermediate.tasks, undefined);
  assert.deepEqual(
    abstention.intermediate.category,
    abstention.fixture.entry.category,
  );
  assert.deepEqual(
    abstention.intermediate.useCases,
    abstention.fixture.entry.useCases,
  );

  // 3. Audit restoration using the lost snapshots as `before` and restored entries as `after`.
  const auditFromLost = auditInferenceSourceCorrections(
    cycleRecords.map(({ lost, restored }) => ({
      before: lost,
      after: restored,
    })),
  );
  assert.equal(auditFromLost.validationBasis, "supplied-snapshot-pairs-only");
  assert.equal(auditFromLost.pairedListings, 3);
  assert.equal(auditFromLost.evaluatedListings, 3);
  assert.deepEqual(auditFromLost.excludedIdentityChanges, []);
  assertFieldBucketsSum(auditFromLost);

  assert.deepEqual(auditFromLost.fields.tasks, {
    agreements: {
      count: 1,
      listingIds: ["skill:conflict-identical-wording"],
    },
    disagreements: {
      count: 1,
      listingIds: ["skill:conflict-disagreement"],
    },
    abstentions: {
      count: 1,
      listingIds: ["skill:no-fallback-abstention"],
    },
    lackingEvidence: emptyBucket(),
    previouslyStated: emptyBucket(),
  });

  // Category and useCases remain previouslyStated independently of the task loss.
  assert.deepEqual(auditFromLost.fields.category, {
    agreements: emptyBucket(),
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: emptyBucket(),
    previouslyStated: {
      count: 3,
      listingIds: [
        "skill:conflict-disagreement",
        "skill:conflict-identical-wording",
        "skill:no-fallback-abstention",
      ],
    },
  });
  assert.deepEqual(auditFromLost.fields.useCases, {
    agreements: emptyBucket(),
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: emptyBucket(),
    previouslyStated: {
      count: 3,
      listingIds: [
        "skill:conflict-disagreement",
        "skill:conflict-identical-wording",
        "skill:no-fallback-abstention",
      ],
    },
  });

  // 4. Auditing from the intermediate inferred snapshot (with worked-out tasks)
  // still evaluates tasks rather than treating identical wording as previouslyStated.
  const auditFromIntermediate = auditInferenceSourceCorrections(
    cycleRecords.map(({ intermediate, restored }) => ({
      before: intermediate,
      after: restored,
    })),
  );
  assert.deepEqual(
    auditFromIntermediate.fields.tasks,
    auditFromLost.fields.tasks,
  );
  assert.deepEqual(
    auditFromIntermediate.fields.category,
    auditFromLost.fields.category,
  );
  assert.deepEqual(
    auditFromIntermediate.fields.useCases,
    auditFromLost.fields.useCases,
  );

  // 5. After restoring the stated task and re-running inference, every entry matches
  // the untouched input in value and provenance.
  for (const { fixture, restored, afterRestore } of cycleRecords) {
    assert.deepEqual(restored, fixture.entry);
    assert.deepEqual(afterRestore, fixture.entry);
    assert.equal(afterRestore.tasks.origin, "stated");
    assert.equal(afterRestore.category.origin, "stated");
    assert.equal(afterRestore.useCases.origin, "stated");
  }

  // Original fixtures were never mutated.
  assert.deepEqual(fixtures, untouched);
});

test("detects category and useCase changes separately during task loss and restoration", () => {
  const original = makeEntry("collateral-check", "Security scanner", {
    description:
      "Converts a PDF to text. Use this skill when extracting searchable text.",
    sourceTags: ["security", "audit", "vulnerability"],
    tasks: {
      value: [task("convert", "a PDF to text")],
      origin: "stated",
    },
  });

  const replay = replayTaskLabelLoss([
    {
      id: "collateral-check",
      entry: original,
      reference: [task("convert", "a PDF to text")],
    },
  ]);
  assert.equal(replay.evidence, "synthetic fixtures; not empirical listings");
  assert.equal(replay.withCategoryHints.exactRecoveries, 1);

  const lost = removeTask(original);
  const intermediate = inferFields(structuredClone(lost));

  // Without stated category/useCases, inference marks all three as worked-out.
  assert.deepEqual(intermediate.category, {
    value: "security",
    origin: "worked-out",
  });
  assert.deepEqual(intermediate.tasks, {
    value: [task("convert", "a PDF to text")],
    origin: "worked-out",
  });
  assert.deepEqual(intermediate.useCases, {
    value: ["extracting searchable text"],
    origin: "worked-out",
  });

  // Restore task with stated provenance, supply a disagreeing stated category,
  // and omit stated useCases to confirm each field lands in its own audit bucket.
  const restoredWithCategoryChange = restoreTask(lost, original);
  restoredWithCategoryChange.category = {
    value: "documents-and-files",
    origin: "stated",
  };

  const report = auditInferenceSourceCorrections([
    { before: intermediate, after: restoredWithCategoryChange },
  ]);
  assert.equal(report.validationBasis, "supplied-snapshot-pairs-only");
  assertFieldBucketsSum(report);

  assert.deepEqual(report.fields.tasks, {
    agreements: { count: 1, listingIds: ["skill:collateral-check"] },
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: emptyBucket(),
    previouslyStated: emptyBucket(),
  });
  assert.deepEqual(report.fields.category, {
    agreements: emptyBucket(),
    disagreements: { count: 1, listingIds: ["skill:collateral-check"] },
    abstentions: emptyBucket(),
    lackingEvidence: emptyBucket(),
    previouslyStated: emptyBucket(),
  });
  assert.deepEqual(report.fields.useCases, {
    agreements: emptyBucket(),
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: { count: 1, listingIds: ["skill:collateral-check"] },
    previouslyStated: emptyBucket(),
  });

  // Re-running inference on the restored entry keeps stated task and category
  // while leaving unstated useCases worked-out.
  const afterRestore = inferFields(structuredClone(restoredWithCategoryChange));
  assert.deepEqual(afterRestore.tasks, original.tasks);
  assert.deepEqual(afterRestore.category, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.deepEqual(afterRestore.useCases, {
    value: ["extracting searchable text"],
    origin: "worked-out",
  });
});

import assert from "node:assert/strict";
import test from "node:test";
import { taskText } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { replayTaskLabelLoss } from "../packages/core/src/inference-label-loss-replay.ts";

const SYNTHETIC_EVIDENCE = "synthetic fixtures; not empirical listings";

const task = (verb, object) => ({ verb, object });
const taskKey = (value) => JSON.stringify([value.verb, value.object]);

function makeEntry(id, overrides = {}) {
  return {
    id: `skill:${id}`,
    name: id,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function buildHintedFixtures() {
  return [
    {
      id: "exact-pdf",
      expectedOutcome: "exact",
      entry: makeEntry("exact-pdf", {
        name: "PDF converter",
        description: "Converts a PDF to text.",
        tasks: {
          value: [task("convert", "a PDF to text")],
          origin: "stated",
        },
        sourceTags: ["documents"],
        sourceCategories: ["documents-and-files"],
      }),
      reference: [task("convert", "a PDF to text")],
    },
    {
      id: "partial-report",
      expectedOutcome: "partial",
      entry: makeEntry("partial-report", {
        name: "Report helper",
        description:
          "Converts reports to text. Ideal when users summarize the converted report.",
        tasks: {
          value: [
            task("convert", "reports to text"),
            task("summarize", "the converted report"),
          ],
          origin: "stated",
        },
        sourceTags: ["writing"],
        sourceCategories: ["writing-and-content"],
      }),
      reference: [
        task("convert", "reports to text"),
        task("summarize", "the converted report"),
      ],
    },
    {
      id: "abstain-desc-match",
      expectedOutcome: "abstention",
      entry: makeEntry("abstain-desc-match", {
        name: "Notes helper",
        description: "Designed for teams that organize project notes.",
        tasks: {
          value: [task("organize", "project notes")],
          origin: "stated",
        },
        sourceTags: ["notes"],
        sourceCategories: ["communication"],
      }),
      reference: [task("organize", "project notes")],
    },
    {
      id: "abstain-no-match",
      expectedOutcome: "abstention",
      entry: makeEntry("abstain-no-match", {
        name: "Helpful skill",
        description: "General utility for workspace upkeep.",
        tasks: {
          value: [task("archive", "meeting transcripts")],
          origin: "stated",
        },
        sourceTags: ["workspace"],
        sourceCategories: ["other"],
      }),
      reference: [task("archive", "meeting transcripts")],
    },
  ];
}

function stripCategoryHints(fixture) {
  const entry = structuredClone(fixture.entry);
  delete entry.sourceTags;
  delete entry.sourceCategories;
  return {
    id: `${fixture.id}-no-hints`,
    expectedOutcome: fixture.expectedOutcome,
    entry,
    reference: structuredClone(fixture.reference),
  };
}

function toReplayFixtures(fixtures) {
  return fixtures.map(({ id, entry, reference }) => ({ id, entry, reference }));
}

function measureVariant(fixtures, variantName) {
  const perFixture = [];
  const taskOutcomes = [];

  for (const fixture of fixtures) {
    const withheld = structuredClone(fixture.entry);
    delete withheld.tasks;
    const withheldBefore = structuredClone(withheld);

    const inferred = inferFields(withheld);
    assert.deepEqual(
      withheld,
      withheldBefore,
      `${variantName}/${fixture.id}: inferFields must not mutate withheld input`,
    );

    if (inferred.tasks !== undefined) {
      assert.equal(
        inferred.tasks.origin,
        "worked-out",
        `${variantName}/${fixture.id}: inferred tasks must be marked worked-out`,
      );
    }

    const expectedKeys = new Set(fixture.reference.map(taskKey));
    const predictedTasks = inferred.tasks?.value ?? [];
    const predictedKeys = new Set(predictedTasks.map(taskKey));

    let recoveredCount = 0;
    let missedCount = 0;
    const missedMatchingDescription = [];
    const missedWithoutDescriptionMatch = [];

    for (const refTask of fixture.reference) {
      const queryText = taskText(refTask);
      const isRecovered = predictedKeys.has(taskKey(refTask));
      if (isRecovered) recoveredCount += 1;
      else missedCount += 1;

      const baselineFreeText = searchIndex([fixture.entry], {
        text: queryText,
        limit: 5,
      });
      const baselineFilter = searchIndex([fixture.entry], {
        filters: { task: queryText },
        limit: 5,
      });
      assert.equal(
        baselineFreeText.total,
        1,
        `${variantName}/${fixture.id}: stated task must match free text`,
      );
      assert.equal(
        baselineFilter.total,
        1,
        `${variantName}/${fixture.id}: stated task must match exact task filter`,
      );

      const freeText = searchIndex([inferred], {
        text: queryText,
        limit: 5,
      });
      const taskFilter = searchIndex([inferred], {
        filters: { task: queryText },
        limit: 5,
      });
      const matchedFields = new Set(
        (freeText.hits[0]?.matched ?? []).map((item) => item.field),
      );
      const matchedByDescription =
        freeText.total === 1 && matchedFields.has("description");
      const matchedByTaskField =
        freeText.total === 1 && matchedFields.has("task");

      if (!isRecovered) {
        if (matchedByDescription) {
          missedMatchingDescription.push(queryText);
        } else {
          missedWithoutDescriptionMatch.push(queryText);
        }
      }

      taskOutcomes.push({
        variant: variantName,
        fixtureId: fixture.id,
        task: queryText,
        recovered: isRecovered,
        exactFilterMatched: taskFilter.total === 1,
        freeTextMatched: freeText.total === 1,
        matchedByDescription,
        matchedByTaskField,
      });
    }

    const extraCount = [...predictedKeys].filter(
      (key) => !expectedKeys.has(key),
    ).length;

    let outcome;
    if (predictedTasks.length === 0) outcome = "abstention";
    else if (recoveredCount === expectedKeys.size && extraCount === 0) {
      outcome = "exact";
    } else if (recoveredCount > 0) outcome = "partial";
    else outcome = "disagreement";

    perFixture.push({
      id: fixture.id,
      outcome,
      recoveredCount,
      missedCount,
      extraCount,
      workedOutCategory: inferred.category?.origin === "worked-out",
      categoryValue: inferred.category?.value,
      missedMatchingDescription,
      missedWithoutDescriptionMatch,
    });
  }

  return {
    variant: variantName,
    evidence: SYNTHETIC_EVIDENCE,
    isRealAccuracyMeasurement: false,
    perFixture,
    taskOutcomes,
    totals: {
      entries: perFixture.length,
      exactRecoveries: perFixture.filter((item) => item.outcome === "exact")
        .length,
      partialRecoveries: perFixture.filter((item) => item.outcome === "partial")
        .length,
      disagreements: perFixture.filter(
        (item) => item.outcome === "disagreement",
      ).length,
      abstentions: perFixture.filter((item) => item.outcome === "abstention")
        .length,
      workedOutPredictions: perFixture.filter(
        (item) => item.outcome !== "abstention",
      ).length,
      recoveredTasks: perFixture.reduce(
        (sum, item) => sum + item.recoveredCount,
        0,
      ),
      missedTasks: perFixture.reduce((sum, item) => sum + item.missedCount, 0),
      extraTasks: perFixture.reduce((sum, item) => sum + item.extraCount, 0),
      missedMatchingDescription: taskOutcomes
        .filter((item) => !item.recovered && item.matchedByDescription)
        .map((item) => item.task),
      missedWithoutDescriptionMatch: taskOutcomes
        .filter((item) => !item.recovered && !item.matchedByDescription)
        .map((item) => item.task),
    },
  };
}

test("measures search impact of lost task labels with and without category hints and reconciles replay totals", () => {
  const hinted = buildHintedFixtures();
  const unhinted = hinted.map(stripCategoryHints);
  const allReplayFixtures = toReplayFixtures([...hinted, ...unhinted]);
  const snapshotBefore = structuredClone(allReplayFixtures);

  const replay = replayTaskLabelLoss(allReplayFixtures);
  assert.equal(replay.evidence, SYNTHETIC_EVIDENCE);

  const withHints = measureVariant(hinted, "withCategoryHints");
  const withoutHints = measureVariant(unhinted, "withoutCategoryHints");

  // Synthetic evidence must stay explicitly separate from empirical accuracy.
  assert.equal(withHints.evidence, SYNTHETIC_EVIDENCE);
  assert.equal(withHints.isRealAccuracyMeasurement, false);
  assert.equal(withoutHints.evidence, SYNTHETIC_EVIDENCE);
  assert.equal(withoutHints.isRealAccuracyMeasurement, false);

  // Hand-labelled fixtures cover exact recovery, partial recovery, and abstention.
  for (const measured of [withHints, withoutHints]) {
    assert.deepEqual(
      measured.perFixture.map((item) => item.outcome),
      ["exact", "partial", "abstention", "abstention"],
    );
    assert.equal(measured.totals.exactRecoveries, 1);
    assert.equal(measured.totals.partialRecoveries, 1);
    assert.equal(measured.totals.abstentions, 2);
  }

  // Reconcile replayTaskLabelLoss cohort totals with individual predictions.
  for (const [cohort, measured] of [
    [replay.withCategoryHints, withHints],
    [replay.withoutCategoryHints, withoutHints],
  ]) {
    assert.equal(cohort.entries, measured.totals.entries);
    assert.equal(cohort.exactRecoveries, measured.totals.exactRecoveries);
    assert.equal(cohort.partialRecoveries, measured.totals.partialRecoveries);
    assert.equal(cohort.disagreements, measured.totals.disagreements);
    assert.equal(cohort.abstentions, measured.totals.abstentions);
    assert.equal(cohort.emptyReferences, 0);
    assert.equal(
      cohort.workedOutPredictions,
      measured.totals.workedOutPredictions,
    );
    assert.equal(cohort.recoveredTasks, measured.totals.recoveredTasks);
    assert.equal(cohort.missedTasks, measured.totals.missedTasks);
    assert.equal(cohort.extraTasks, measured.totals.extraTasks);
  }

  // Show separately which missed tasks fail exact task filter yet still match by description.
  for (const measured of [withHints, withoutHints]) {
    const recovered = measured.taskOutcomes.filter((item) => item.recovered);
    const missed = measured.taskOutcomes.filter((item) => !item.recovered);

    assert.equal(recovered.length, 2);
    for (const item of recovered) {
      assert.equal(item.exactFilterMatched, true);
      assert.equal(item.freeTextMatched, true);
      assert.equal(item.matchedByTaskField, true);
    }

    assert.equal(missed.length, 3);
    for (const item of missed) {
      assert.equal(item.exactFilterMatched, false);
    }

    assert.deepEqual(measured.totals.missedMatchingDescription, [
      "summarize the converted report",
      "organize project notes",
    ]);
    assert.deepEqual(measured.totals.missedWithoutDescriptionMatch, [
      "archive meeting transcripts",
    ]);
  }

  // Removing category hints leaves task recovery totals unchanged here.
  assert.deepEqual(
    withHints.totals.recoveredTasks,
    withoutHints.totals.recoveredTasks,
  );
  assert.deepEqual(
    withHints.totals.missedTasks,
    withoutHints.totals.missedTasks,
  );
  assert.equal(
    withHints.totals.missedMatchingDescription.length,
    withoutHints.totals.missedMatchingDescription.length,
  );

  // Original stated labels and fixture inputs remain untouched.
  assert.deepEqual(allReplayFixtures, snapshotBefore);
  for (const fixture of allReplayFixtures) {
    assert.equal(fixture.entry.tasks.origin, "stated");
  }
});

test("preserves stated labels on unrelated fields during task-label-loss search checks", () => {
  const statedCategory = { value: "security", origin: "stated" };
  const statedUseCases = {
    value: ["checking dependencies before release"],
    origin: "stated",
  };
  const fixture = {
    id: "stated-fields-preserved",
    entry: makeEntry("stated-fields-preserved", {
      name: "Dependency scanner",
      description: "Scans dependencies for vulnerabilities.",
      tasks: {
        value: [task("scan", "dependencies for vulnerabilities")],
        origin: "stated",
      },
      category: statedCategory,
      useCases: statedUseCases,
      sourceTags: ["security"],
    }),
    reference: [task("scan", "dependencies for vulnerabilities")],
  };
  const before = structuredClone(fixture);

  const replay = replayTaskLabelLoss([fixture]);
  assert.equal(replay.evidence, SYNTHETIC_EVIDENCE);
  assert.equal(replay.withCategoryHints.recoveredTasks, 1);
  assert.equal(replay.withCategoryHints.missedTasks, 0);

  const withheld = structuredClone(fixture.entry);
  delete withheld.tasks;
  const inferred = inferFields(withheld);

  assert.deepEqual(inferred.category, statedCategory);
  assert.deepEqual(inferred.useCases, statedUseCases);
  assert.equal(inferred.tasks?.origin, "worked-out");
  assert.equal(
    searchIndex([inferred], {
      filters: { task: "scan dependencies for vulnerabilities" },
      limit: 5,
    }).total,
    1,
  );
  assert.equal(
    searchIndex([inferred], {
      text: "scan dependencies for vulnerabilities",
      limit: 5,
    }).total,
    1,
  );

  assert.deepEqual(fixture, before);
});

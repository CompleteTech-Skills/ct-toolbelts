import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { auditInferenceSourceCorrections } from "../packages/core/src/inference-source-correction-audit.ts";
import { measureInferenceTagOnlyCoverage } from "../packages/core/src/inference-tag-only-coverage.ts";

// Synthetic fixtures only. These regression checks connect tag-only coverage
// with the source correction audit without claiming population accuracy or
// changing any inference rule.

const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });
const emptyBucket = () => ({ count: 0, listingIds: [] });

const makeEntry = (id, name, overrides = {}) => ({
  id,
  name,
  kind: stated("skill"),
  sources: stated(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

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

function runFreshInference(entry) {
  const clone = structuredClone(entry);
  const snapshot = structuredClone(clone);
  const inferred = inferFields(clone);
  assert.deepEqual(clone, snapshot, "inferFields must not mutate its input");
  return inferred;
}

function buildSharedPairs() {
  return [
    // Tags are the only clue; later source statement agrees on category and
    // supplies tasks/useCases where tag-only inference abstains.
    {
      before: makeEntry("skill:tag-agree", "Helpful skill", {
        description: "General assistance.",
        sourceTags: ["security", "vulnerability"],
      }),
      after: makeEntry("skill:tag-agree", "Helpful skill", {
        description: "General assistance.",
        sourceTags: ["security", "vulnerability"],
        category: stated("security"),
        tasks: stated([task("scan", "packages")]),
        useCases: stated(["reviewing package safety"]),
      }),
      description: "General assistance.",
      tags: ["security", "vulnerability"],
      labelTasks: [task("scan", "packages")],
    },
    // Tags are the only clue; later source statement disagrees on category,
    // supplies a task (abstention), and leaves useCases empty.
    {
      before: makeEntry("skill:tag-disagree", "Example helper", {
        description: "General assistance.",
        sourceTags: ["communication", "calendar"],
      }),
      after: makeEntry("skill:tag-disagree", "Example helper", {
        description: "General assistance.",
        sourceTags: ["communication", "calendar"],
        category: stated("documents-and-files"),
        tasks: stated([task("convert", "notes")]),
      }),
      description: "General assistance.",
      tags: ["communication", "calendar"],
      labelTasks: [task("convert", "notes")],
    },
    // Tags are the only clue; later snapshot leaves all three fields empty.
    {
      before: makeEntry("skill:tag-empty", "Team utility", {
        description: "General assistance.",
        sourceTags: ["infrastructure", "cloud"],
      }),
      after: makeEntry("skill:tag-empty", "Team utility", {
        description: "General assistance.",
        sourceTags: ["infrastructure", "cloud"],
      }),
      description: "General assistance.",
      tags: ["infrastructure", "cloud"],
      labelTasks: undefined,
    },
    // Repeated tags tie with a second category word; repetition must not break
    // the tie. Category falls back to "other" and disagrees with stated label.
    {
      before: makeEntry("skill:repeated-tags", "Record helper", {
        description: "General assistance.",
        sourceTags: ["security", "security", "security", "testing"],
      }),
      after: makeEntry("skill:repeated-tags", "Record helper", {
        description: "General assistance.",
        sourceTags: ["security", "security", "security", "testing"],
        category: stated("security"),
        tasks: stated([task("check", "records")]),
      }),
      description: "General assistance.",
      tags: ["security", "security", "security", "testing"],
      labelTasks: [task("check", "records")],
    },
    // Only category was originally stated; it must stay previouslyStated even
    // when later evidence differs, while tasks and useCases are still audited.
    {
      before: makeEntry("skill:category-only-stated", "Archive tool", {
        description: "General assistance.",
        sourceTags: ["security", "audit"],
        category: stated("documents-and-files"),
      }),
      after: makeEntry("skill:category-only-stated", "Archive tool", {
        description: "General assistance.",
        sourceTags: ["security", "audit"],
        category: stated("business-and-finance"),
        tasks: stated([task("archive", "files")]),
        useCases: stated(["storing records"]),
      }),
      description: "General assistance.",
      tags: ["security", "audit"],
      labelTasks: [task("archive", "files")],
    },
    // Only tasks was originally stated; it is excluded from coverage and kept
    // in previouslyStated in the audit, while tag-inferred category agrees.
    {
      before: makeEntry("skill:task-only-stated", "Notes helper", {
        description: "General assistance.",
        sourceTags: ["data", "analytics"],
        tasks: stated([task("summarize", "notes")]),
      }),
      after: makeEntry("skill:task-only-stated", "Notes helper", {
        description: "General assistance.",
        sourceTags: ["data", "analytics"],
        category: stated("data-and-analysis"),
        tasks: stated([task("edit", "notes")]),
      }),
      description: "General assistance.",
      tags: ["data", "analytics"],
      labelTasks: [task("edit", "notes")],
    },
    // Contrast control: description infers a task that disagrees with the later
    // stated task, separating disagreement from abstention.
    {
      before: makeEntry("skill:description-disagreement", "Report assistant", {
        description: "Build reports.",
        sourceTags: ["data", "analytics"],
      }),
      after: makeEntry("skill:description-disagreement", "Report assistant", {
        description: "Build reports.",
        sourceTags: ["data", "analytics"],
        category: stated("data-and-analysis"),
        tasks: stated([task("check", "reports")]),
      }),
      description: "Build reports.",
      tags: ["data", "analytics"],
      labelTasks: [task("check", "reports")],
    },
    // Unchanged name with a changed identity: excluded from the source audit.
    {
      before: makeEntry("skill:old-identity", "Example helper", {
        description: "General assistance.",
        sourceTags: ["security"],
      }),
      after: makeEntry("skill:new-identity", "Example helper", {
        description: "General assistance.",
        sourceTags: ["security"],
        category: stated("security"),
        tasks: stated([task("audit", "settings")]),
      }),
      description: "General assistance.",
      tags: ["security"],
      labelTasks: [task("audit", "settings")],
    },
  ];
}

test("connects tag-only coverage and source correction audit on shared synthetic pairs", () => {
  const pairs = buildSharedPairs();
  const untouched = structuredClone(pairs);

  const auditReport = auditInferenceSourceCorrections(
    pairs.map(({ before, after }) => ({ before, after })),
  );

  // Run coverage on the same evaluated pairs (excluding the changed identity).
  const excludedIds = new Set(
    auditReport.excludedIdentityChanges.map((item) => item.beforeId),
  );
  const evaluatedPairs = pairs.filter(
    (pair) => !excludedIds.has(pair.before.id),
  );
  const coverageReport = measureInferenceTagOnlyCoverage(
    evaluatedPairs.map((pair) => ({
      entry: pair.before,
      tasks: pair.labelTasks,
      description: pair.description,
      tags: pair.tags,
    })),
  );

  assert.deepEqual(pairs, untouched);
  assert.equal(auditReport.validationBasis, "supplied-snapshot-pairs-only");
  assert.equal(
    coverageReport.validationBasis,
    "caller-supplied-pairs-and-labels-only",
  );

  // Changed identity with an unchanged name is excluded from evaluation.
  assert.equal(auditReport.pairedListings, 8);
  assert.equal(auditReport.evaluatedListings, 7);
  assert.deepEqual(auditReport.excludedIdentityChanges, [
    {
      beforeId: "skill:old-identity",
      afterId: "skill:new-identity",
      reason: "identity-changed",
    },
  ]);
  assertFieldBucketsSum(auditReport);

  // Task counts align across both reports.
  assert.deepEqual(coverageReport, {
    description: {
      correct: 0,
      missed: 5,
      incorrect: 1,
      nameOnlySuccesses: 0,
      unlabelled: 1,
      excludedStated: 1,
    },
    tags: {
      correct: 0,
      missed: 5,
      incorrect: 0,
      nameOnlySuccesses: 0,
      unlabelled: 1,
      excludedStated: 1,
    },
    nameOnly: {
      correct: 0,
      missed: 5,
      incorrect: 0,
      nameOnlySuccesses: 0,
      unlabelled: 1,
      excludedStated: 1,
    },
    validationBasis: "caller-supplied-pairs-and-labels-only",
  });

  assert.deepEqual(auditReport.fields.tasks, {
    agreements: emptyBucket(),
    disagreements: {
      count: 1,
      listingIds: ["skill:description-disagreement"],
    },
    abstentions: {
      count: 4,
      listingIds: [
        "skill:tag-agree",
        "skill:tag-disagree",
        "skill:repeated-tags",
        "skill:category-only-stated",
      ],
    },
    lackingEvidence: {
      count: 1,
      listingIds: ["skill:tag-empty"],
    },
    previouslyStated: {
      count: 1,
      listingIds: ["skill:task-only-stated"],
    },
  });

  // Cross-report task count checks:
  assert.equal(
    coverageReport.tags.excludedStated,
    auditReport.fields.tasks.previouslyStated.count,
  );
  assert.equal(
    coverageReport.tags.unlabelled,
    auditReport.fields.tasks.lackingEvidence.count,
  );
  assert.equal(
    coverageReport.tags.missed,
    auditReport.fields.tasks.abstentions.count +
      auditReport.fields.tasks.disagreements.count,
  );
  assert.equal(
    coverageReport.description.incorrect,
    auditReport.fields.tasks.disagreements.count,
  );
  // Coverage counts both the missing expected task and the wrong predicted
  // task on the disagreement entry, so description.missed includes both.
  assert.equal(
    coverageReport.description.missed,
    auditReport.fields.tasks.abstentions.count +
      auditReport.fields.tasks.disagreements.count,
  );
  assert.equal(coverageReport.tags.correct, 0);
  assert.equal(coverageReport.tags.incorrect, 0);

  // Category corrections verified separately in the source audit.
  assert.deepEqual(auditReport.fields.category, {
    agreements: {
      count: 3,
      listingIds: [
        "skill:tag-agree",
        "skill:task-only-stated",
        "skill:description-disagreement",
      ],
    },
    disagreements: {
      count: 2,
      listingIds: ["skill:tag-disagree", "skill:repeated-tags"],
    },
    abstentions: emptyBucket(),
    lackingEvidence: {
      count: 1,
      listingIds: ["skill:tag-empty"],
    },
    previouslyStated: {
      count: 1,
      listingIds: ["skill:category-only-stated"],
    },
  });

  // Use case corrections verified separately in the source audit.
  assert.deepEqual(auditReport.fields.useCases, {
    agreements: emptyBucket(),
    disagreements: emptyBucket(),
    abstentions: {
      count: 2,
      listingIds: ["skill:tag-agree", "skill:category-only-stated"],
    },
    lackingEvidence: {
      count: 5,
      listingIds: [
        "skill:tag-disagree",
        "skill:tag-empty",
        "skill:repeated-tags",
        "skill:task-only-stated",
        "skill:description-disagreement",
      ],
    },
    previouslyStated: emptyBucket(),
  });
});

test("retains source-stated values and separates abstention from disagreement on inferred entries", () => {
  const byId = new Map(
    buildSharedPairs().map((pair) => [pair.before.id, pair.before]),
  );

  // Tag-only agreeing entry: category is worked-out from tags; tasks and
  // useCases abstain (undefined) rather than fabricating predictions.
  const tagAgree = runFreshInference(byId.get("skill:tag-agree"));
  assert.deepEqual(tagAgree.category, {
    value: "security",
    origin: "worked-out",
  });
  assert.equal(tagAgree.tasks, undefined);
  assert.equal(tagAgree.useCases, undefined);

  // Entry where only category was stated retains its source value and origin
  // even when sourceTags point to a different category.
  const categoryOnlyStated = runFreshInference(
    byId.get("skill:category-only-stated"),
  );
  assert.deepEqual(categoryOnlyStated.category, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.equal(categoryOnlyStated.tasks, undefined);
  assert.equal(categoryOnlyStated.useCases, undefined);

  // Entry where only tasks was stated retains its source value and origin
  // while still inferring category from tags as worked-out.
  const taskOnlyStated = runFreshInference(byId.get("skill:task-only-stated"));
  assert.deepEqual(taskOnlyStated.tasks, {
    value: [task("summarize", "notes")],
    origin: "stated",
  });
  assert.deepEqual(taskOnlyStated.category, {
    value: "data-and-analysis",
    origin: "worked-out",
  });
  assert.equal(taskOnlyStated.useCases, undefined);

  // Contrast entry produces a worked-out task, so mismatching later evidence
  // records a disagreement rather than an abstention.
  const descriptionDisagreement = runFreshInference(
    byId.get("skill:description-disagreement"),
  );
  assert.deepEqual(descriptionDisagreement.tasks, {
    value: [task("build", "reports")],
    origin: "worked-out",
  });
  assert.deepEqual(descriptionDisagreement.category, {
    value: "data-and-analysis",
    origin: "worked-out",
  });

  // Worked-out values in the later snapshot are not stated evidence.
  const laterWorkedOut = auditInferenceSourceCorrections([
    {
      before: byId.get("skill:tag-agree"),
      after: makeEntry("skill:tag-agree", "Helpful skill", {
        description: "General assistance.",
        sourceTags: ["security", "vulnerability"],
        category: { value: "security", origin: "worked-out" },
        tasks: { value: [task("scan", "packages")], origin: "worked-out" },
        useCases: { value: ["reviewing package safety"], origin: "worked-out" },
      }),
    },
  ]);
  for (const field of ["category", "tasks", "useCases"]) {
    assert.deepEqual(laterWorkedOut.fields[field].lackingEvidence, {
      count: 1,
      listingIds: ["skill:tag-agree"],
    });
    assert.deepEqual(laterWorkedOut.fields[field].agreements, emptyBucket());
    assert.deepEqual(laterWorkedOut.fields[field].disagreements, emptyBucket());
    assert.deepEqual(laterWorkedOut.fields[field].abstentions, emptyBucket());
  }
});

test("repeated tags do not outweigh distinct tags and match deduplicated order", () => {
  const repeated = makeEntry("skill:dup-check", "Record helper", {
    description: "General assistance.",
    sourceTags: ["security", "security", "security", "testing"],
  });
  const deduplicated = makeEntry("skill:dup-check", "Record helper", {
    description: "General assistance.",
    sourceTags: ["testing", "security"],
  });
  const after = makeEntry("skill:dup-check", "Record helper", {
    description: "General assistance.",
    category: stated("security"),
    tasks: stated([task("check", "records")]),
  });

  const repeatedInferred = runFreshInference(repeated);
  const deduplicatedInferred = runFreshInference(deduplicated);

  assert.deepEqual(repeatedInferred.category, {
    value: "other",
    origin: "worked-out",
  });
  assert.deepEqual(repeatedInferred.category, deduplicatedInferred.category);
  assert.deepEqual(repeatedInferred.tasks, deduplicatedInferred.tasks);
  assert.deepEqual(repeatedInferred.useCases, deduplicatedInferred.useCases);

  const repeatedAudit = auditInferenceSourceCorrections([
    { before: repeated, after },
  ]);
  const deduplicatedAudit = auditInferenceSourceCorrections([
    { before: deduplicated, after },
  ]);
  assert.deepEqual(repeatedAudit, deduplicatedAudit);
  assert.deepEqual(repeatedAudit.fields.category.disagreements, {
    count: 1,
    listingIds: ["skill:dup-check"],
  });
  assert.deepEqual(repeatedAudit.fields.tasks.abstentions, {
    count: 1,
    listingIds: ["skill:dup-check"],
  });
});

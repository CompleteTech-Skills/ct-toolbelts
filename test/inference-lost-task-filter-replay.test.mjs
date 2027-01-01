import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { auditInferenceFilterLoss } from "../packages/core/src/inference-filter-loss-audit.ts";
import { replayTaskLabelLoss } from "../packages/core/src/inference-label-loss-replay.ts";

const SYNTHETIC_EVIDENCE = "synthetic fixtures; not empirical listings";

const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });
const taskKey = (value) => JSON.stringify([value.verb, value.object]);

function makeEntry(id, overrides = {}) {
  return {
    id,
    name: id,
    kind: stated("skill"),
    sources: stated(["synthetic-fixture"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function stripCategoryHints(fixture) {
  const entry = structuredClone(fixture.entry);
  delete entry.sourceTags;
  delete entry.sourceCategories;
  return {
    ...fixture,
    entry,
  };
}

function toTaskLossFixtures(records) {
  return records.map(({ id, entry, reference }) => ({
    id,
    entry,
    reference,
  }));
}

function toFilterLossFixtures(records) {
  return records.map(({ entry, reviewedCategory }) => {
    const withheld = structuredClone(entry);
    delete withheld.tasks;
    return {
      entry: withheld,
      reviewedCategory,
    };
  });
}

function buildHintedReferences() {
  return [
    // Exact recovery that ranks highest for the security query.
    {
      id: "exact-top-rank",
      reviewedCategory: "security",
      reference: [task("scan", "packages for vulnerabilities")],
      entry: makeEntry("exact-top-rank", {
        name: "Security scan packages",
        description: "Scans packages for vulnerabilities.",
        tasks: stated([task("scan", "packages for vulnerabilities")]),
        useCases: stated(["reviewing dependency upgrades"]),
        sourceTags: ["security"],
        sourceCategories: ["security"],
      }),
    },
    // Partial recovery where losing "rotate credentials" does NOT hide the
    // listing because "scan packages" is recovered and still matches the query.
    {
      id: "partial-stays-visible",
      reviewedCategory: "security",
      reference: [
        task("scan", "packages for vulnerabilities"),
        task("rotate", "credentials"),
      ],
      entry: makeEntry("partial-stays-visible", {
        name: "Security dependency helper",
        description: "Scans packages for vulnerabilities.",
        tasks: stated([
          task("scan", "packages for vulnerabilities"),
          task("rotate", "credentials"),
        ]),
        useCases: stated(["checking release manifests"]),
        sourceTags: ["security"],
        sourceCategories: ["security"],
      }),
    },
    // Complete abstention where losing the only stated task ("rotate
    // credentials") leaves no matching task or text term for the query.
    {
      id: "abstain-hidden",
      reviewedCategory: "security",
      reference: [task("rotate", "credentials")],
      entry: makeEntry("abstain-hidden", {
        name: "Access hygiene helper",
        description: "Supports workspace upkeep for teams.",
        tasks: stated([task("rotate", "credentials")]),
        useCases: stated(["routine maintenance"]),
        sourceTags: ["security"],
        sourceCategories: ["security"],
      }),
    },
    // Category inference abstains ("other") without hints due to a tie among
    // cloud/infrastructure, test/testing-and-quality, and audit/security,
    // while category hints resolve it to "security".
    {
      id: "hint-rescued-category",
      reviewedCategory: "security",
      reference: [task("audit", "vulnerabilities")],
      entry: makeEntry("hint-rescued-category", {
        name: "Cloud test helper",
        description: "Audit vulnerabilities.",
        tasks: stated([task("audit", "vulnerabilities")]),
        useCases: stated(["pre-release reviews"]),
        sourceTags: ["security"],
        sourceCategories: ["security"],
      }),
    },
    // Fully recovered entry displaced only by a small shortlist limit on page 1.
    {
      id: "shortlist-displaced",
      reviewedCategory: "security",
      reference: [task("audit", "vulnerabilities")],
      entry: makeEntry("shortlist-displaced", {
        name: "Security checklist helper",
        description: "Audits vulnerabilities.",
        tasks: stated([task("audit", "vulnerabilities")]),
        useCases: stated(["weekly security checks"]),
        sourceTags: ["security"],
        sourceCategories: ["security"],
      }),
    },
  ];
}

const SHARED_QUERIES = [
  {
    id: "multi-task-security",
    text: "scan packages rotate credentials audit vulnerabilities",
    category: "security",
  },
];

function classifyTaskOutcome(reference, inferredTasks) {
  const expectedKeys = new Set(reference.map(taskKey));
  const predictedKeys = new Set((inferredTasks?.value ?? []).map(taskKey));
  if (predictedKeys.size === 0) return "complete-abstention";
  const recovered = [...expectedKeys].filter((k) => predictedKeys.has(k));
  if (
    recovered.length === expectedKeys.size &&
    predictedKeys.size === expectedKeys.size
  ) {
    return "exact-recovery";
  }
  if (recovered.length > 0) return "partial-recovery";
  return "disagreement";
}

test("feeds identical synthetic references to replayTaskLabelLoss and auditInferenceFilterLoss with and without category hints", () => {
  const hinted = buildHintedReferences();
  const unhinted = hinted.map(stripCategoryHints);

  const hintedBefore = structuredClone(hinted);
  const unhintedBefore = structuredClone(unhinted);

  const hintedReplay = replayTaskLabelLoss(toTaskLossFixtures(hinted));
  const unhintedReplay = replayTaskLabelLoss(toTaskLossFixtures(unhinted));

  const hintedFilter = auditInferenceFilterLoss(
    toFilterLossFixtures(hinted),
    SHARED_QUERIES,
    { limit: 2 },
  );
  const unhintedFilter = auditInferenceFilterLoss(
    toFilterLossFixtures(unhinted),
    SHARED_QUERIES,
    { limit: 2 },
  );

  // Inputs stay untouched.
  assert.deepEqual(hinted, hintedBefore);
  assert.deepEqual(unhinted, unhintedBefore);

  // Synthetic evidence markers stay intact; no empirical accuracy claim.
  assert.equal(hintedReplay.evidence, SYNTHETIC_EVIDENCE);
  assert.equal(unhintedReplay.evidence, SYNTHETIC_EVIDENCE);
  assert.equal(hintedFilter.evidence, SYNTHETIC_EVIDENCE);
  assert.equal(unhintedFilter.evidence, SYNTHETIC_EVIDENCE);

  // replayTaskLabelLoss places hinted entries in withCategoryHints and
  // unhinted entries in withoutCategoryHints with identical task counts.
  const expectedCohort = {
    entries: 5,
    exactRecoveries: 3,
    partialRecoveries: 1,
    disagreements: 0,
    abstentions: 1,
    emptyReferences: 0,
    workedOutPredictions: 4,
    recoveredTasks: 4,
    missedTasks: 2,
    extraTasks: 0,
  };
  assert.deepEqual(hintedReplay.withCategoryHints, expectedCohort);
  assert.equal(hintedReplay.withoutCategoryHints.entries, 0);
  assert.deepEqual(unhintedReplay.withoutCategoryHints, expectedCohort);
  assert.equal(unhintedReplay.withCategoryHints.entries, 0);

  // auditInferenceFilterLoss with category hints:
  // - "abstain-hidden" is missingBeforeFiltering because its only task was lost.
  // - "partial-stays-visible" stays visible via its recovered backup task.
  // - "hint-rescued-category" stays visible because category hints break the tie.
  // - "shortlist-displaced" stays visible across full pagination.
  assert.equal(hintedFilter.pairDenominator, 5);
  assert.equal(hintedFilter.relevantPairs, 5);
  assert.equal(hintedFilter.unfilteredVisible, 4);
  assert.equal(hintedFilter.inferredFilterVisible, 4);
  assert.equal(hintedFilter.reviewedFilterVisible, 4);
  assert.deepEqual(hintedFilter.missingBeforeFiltering, {
    count: 1,
    denominator: 5,
    ids: [{ queryId: "multi-task-security", entryId: "abstain-hidden" }],
  });
  assert.deepEqual(hintedFilter.inferenceAbstentions, {
    count: 0,
    denominator: 4,
    ids: [],
  });
  assert.deepEqual(hintedFilter.misclassifications, {
    count: 0,
    denominator: 4,
    ids: [],
  });
  assert.deepEqual(hintedFilter.inferredFilterVisibleIds, [
    "exact-top-rank",
    "partial-stays-visible",
    "hint-rescued-category",
    "shortlist-displaced",
  ]);

  // auditInferenceFilterLoss without category hints:
  // - "abstain-hidden" is still missingBeforeFiltering (task loss).
  // - "hint-rescued-category" now falls into inferenceAbstentions because
  //   inferCategory returns "other" without hints.
  assert.equal(unhintedFilter.pairDenominator, 5);
  assert.equal(unhintedFilter.relevantPairs, 5);
  assert.equal(unhintedFilter.unfilteredVisible, 4);
  assert.equal(unhintedFilter.inferredFilterVisible, 3);
  assert.equal(unhintedFilter.reviewedFilterVisible, 4);
  assert.deepEqual(unhintedFilter.missingBeforeFiltering, {
    count: 1,
    denominator: 5,
    ids: [{ queryId: "multi-task-security", entryId: "abstain-hidden" }],
  });
  assert.deepEqual(unhintedFilter.inferenceAbstentions, {
    count: 1,
    denominator: 4,
    ids: [{ queryId: "multi-task-security", entryId: "hint-rescued-category" }],
  });
  assert.deepEqual(unhintedFilter.misclassifications, {
    count: 0,
    denominator: 4,
    ids: [],
  });
  assert.deepEqual(unhintedFilter.inferredFilterVisibleIds, [
    "exact-top-rank",
    "partial-stays-visible",
    "shortlist-displaced",
  ]);
});

test("distinguishes partial recovery, complete abstention, and shortlist displacement while checking provenance", () => {
  const hinted = buildHintedReferences();
  const withStatedTasks = hinted.map(({ entry }) =>
    inferFields(structuredClone(entry)),
  );
  const afterTaskLoss = hinted.map(({ entry }) => {
    const withheld = structuredClone(entry);
    delete withheld.tasks;
    return inferFields(withheld);
  });

  const byId = new Map(afterTaskLoss.map((entry) => [entry.id, entry]));

  // Verify retained source values remain stated and recovered values are marked worked-out.
  for (const original of hinted) {
    const inferred = byId.get(original.id);
    assert.ok(inferred);
    assert.deepEqual(inferred.kind, original.entry.kind);
    assert.equal(inferred.kind.origin, "stated");
    assert.deepEqual(inferred.sources, original.entry.sources);
    assert.equal(inferred.sources.origin, "stated");
    assert.deepEqual(inferred.useCases, original.entry.useCases);
    assert.equal(inferred.useCases.origin, "stated");
    assert.deepEqual(inferred.sourceTags, original.entry.sourceTags);
    assert.deepEqual(
      inferred.sourceCategories,
      original.entry.sourceCategories,
    );
    assert.equal(inferred.category?.origin, "worked-out");
    if (inferred.tasks !== undefined) {
      assert.equal(inferred.tasks.origin, "worked-out");
    }
    assert.equal(original.entry.tasks?.origin, "stated");
  }

  // Verify task recovery classifications match the fixed fixture design.
  const outcomes = Object.fromEntries(
    hinted.map(({ id, reference }) => [
      id,
      classifyTaskOutcome(reference, byId.get(id)?.tasks),
    ]),
  );
  assert.deepEqual(outcomes, {
    "exact-top-rank": "exact-recovery",
    "partial-stays-visible": "partial-recovery",
    "abstain-hidden": "complete-abstention",
    "hint-rescued-category": "exact-recovery",
    "shortlist-displaced": "exact-recovery",
  });

  // Before task loss, both "partial-stays-visible" and "abstain-hidden" match
  // the query task "rotate".
  const rotateQueryBefore = searchIndex(withStatedTasks, {
    filters: { category: "security", task: "rotate" },
    limit: 10,
  });
  assert.deepEqual(
    rotateQueryBefore.hits.map((hit) => hit.id),
    ["abstain-hidden", "partial-stays-visible"],
  );

  // After task loss, losing "rotate credentials" hides both on a rotate-only
  // task filter, because neither description mentions "rotate".
  const rotateQueryAfter = searchIndex(afterTaskLoss, {
    filters: { category: "security", task: "rotate" },
    limit: 10,
  });
  assert.deepEqual(rotateQueryAfter.hits, []);

  // On the multi-task text query, the two listings diverge:
  // "partial-stays-visible" still matches via recovered task "scan packages",
  // while "abstain-hidden" is absent from all pages (complete abstention).
  const multiQueryShort = searchIndex(afterTaskLoss, {
    text: SHARED_QUERIES[0].text,
    filters: { category: "security" },
    limit: 2,
  });
  assert.equal(multiQueryShort.total, 4);
  assert.equal(multiQueryShort.nextOffset, 2);
  assert.deepEqual(
    multiQueryShort.hits.map((hit) => hit.id),
    ["exact-top-rank", "partial-stays-visible"],
  );

  // Second page proves "hint-rescued-category" and "shortlist-displaced" were
  // displaced only by the shortlist limit, not by missing task or category labels.
  const multiQueryPage2 = searchIndex(afterTaskLoss, {
    text: SHARED_QUERIES[0].text,
    filters: { category: "security" },
    limit: 2,
    offset: multiQueryShort.nextOffset,
  });
  assert.equal(multiQueryPage2.nextOffset, undefined);
  assert.deepEqual(
    multiQueryPage2.hits.map((hit) => hit.id),
    ["hint-rescued-category", "shortlist-displaced"],
  );
  assert.ok(
    !multiQueryShort.hits.some((hit) => hit.id === "shortlist-displaced"),
  );
  assert.ok(!multiQueryShort.hits.some((hit) => hit.id === "abstain-hidden"));
  assert.ok(!multiQueryPage2.hits.some((hit) => hit.id === "abstain-hidden"));
});

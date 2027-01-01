import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import { auditInferenceFilterLoss } from "../packages/core/src/inference-filter-loss-audit.ts";
import { auditInferenceSourceCorrections } from "../packages/core/src/inference-source-correction-audit.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const stated = (value) => ({ value, origin: "stated" });

const makeEntry = (id, name, description, overrides = {}) => ({
  id,
  name,
  ...(description === undefined ? {} : { description }),
  kind: stated("skill"),
  sources: stated(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

function allSearchIds(entries, query, limit = 2) {
  const ids = new Set();
  let offset = 0;
  while (true) {
    const page = searchIndex(entries, {
      text: query.text,
      filters: { category: query.category },
      limit,
      offset,
    });
    for (const hit of page.hits) ids.add(hit.id);
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  return ids;
}

function pairKey(queryId, entryId) {
  return `${queryId}::${entryId}`;
}

function buildFixturePairs() {
  // 1. Agreement: inferred category matches later stated category.
  //    tasks and useCases are left unstated to verify worked-out provenance stays intact.
  const agreementBefore = makeEntry(
    "skill:pdf-agree",
    "PDF text converter",
    "Converts a PDF to text. Use this skill when extracting searchable text.",
  );
  const agreementAfter = makeEntry(
    "skill:pdf-agree",
    "PDF text converter",
    "Converts a PDF to text. Use this skill when extracting searchable text.",
    { category: stated("documents-and-files") },
  );

  // 2. Disagreement (recovers for security query, lost for infrastructure query).
  //    tasks and useCases are left unstated to verify worked-out provenance stays intact.
  const disagreeRecoverBefore = makeEntry(
    "skill:cloud-security",
    "Cloud security server monitor",
    "Audits vulnerabilities in cloud servers. Use this skill when hardening production hosts.",
  );
  const disagreeRecoverAfter = makeEntry(
    "skill:cloud-security",
    "Cloud security server monitor",
    "Audits vulnerabilities in cloud servers. Use this skill when hardening production hosts.",
    { category: stated("security") },
  );

  // 3. Ambiguous / abstention in category inference:
  //    inferCategory ties between infrastructure (cloud) and testing-and-quality (test),
  //    so it emits worked-out "other".
  //    auditInferenceFilterLoss classifies "other" vs non-"other" as an abstention;
  //    auditInferenceSourceCorrections records worked-out "other" as a disagreement
  //    against later stated "security".
  //    Stated tasks and useCases are present before correction and must be preserved.
  const abstainRecoverBefore = makeEntry(
    "skill:cloud-test-abstain",
    "Cloud test dashboard",
    "Shows cloud test results and audits vulnerabilities. Use this skill when reviewing release gates.",
    {
      tasks: stated([{ verb: "check", object: "release gate compliance" }]),
      useCases: stated(["release sign-off reviews"]),
    },
  );
  const abstainRecoverAfter = makeEntry(
    "skill:cloud-test-abstain",
    "Cloud test dashboard",
    "Shows cloud test results and audits vulnerabilities. Use this skill when reviewing release gates.",
    {
      category: stated("security"),
      tasks: stated([{ verb: "check", object: "release gate compliance" }]),
      useCases: stated(["release sign-off reviews"]),
    },
  );

  // 4. Disagreement with no search effect on any evaluated query.
  const disagreeNoEffectBefore = makeEntry(
    "skill:design-no-effect",
    "Image resize helper",
    "Resizes catalog photos and drafts captions.",
  );
  const disagreeNoEffectAfter = makeEntry(
    "skill:design-no-effect",
    "Image resize helper",
    "Resizes catalog photos and drafts captions.",
    { category: stated("writing-and-content") },
  );

  // 5. Previously stated category, tasks, and useCases:
  //    auditInferenceSourceCorrections puts all three in previouslyStated.
  //    auditInferenceFilterLoss rejects entries that already carry a stated category.
  const previouslyStatedBefore = makeEntry(
    "skill:stated-preserved",
    "Vulnerability scanner",
    "Scans packages for security issues. Use this skill when auditing dependencies.",
    {
      category: stated("security"),
      tasks: stated([{ verb: "scan", object: "vendor manifests" }]),
      useCases: stated(["manual quarterly audits"]),
    },
  );
  const previouslyStatedAfter = makeEntry(
    "skill:stated-preserved",
    "Vulnerability scanner",
    "Scans packages for security issues. Use this skill when auditing dependencies.",
    {
      category: stated("security"),
      tasks: stated([{ verb: "scan", object: "vendor manifests" }]),
      useCases: stated(["manual quarterly audits"]),
    },
  );

  // 6. Control: unrelated word mismatch.
  //    Even when corrected to security, it does not match the security query text.
  const wordMismatchBefore = makeEntry(
    "skill:word-mismatch-control",
    "Office lunch helper",
    "Coordinates team meal orders.",
  );
  const wordMismatchAfter = makeEntry(
    "skill:word-mismatch-control",
    "Office lunch helper",
    "Coordinates team meal orders.",
    { category: stated("security") },
  );

  return [
    { before: agreementBefore, after: agreementAfter },
    { before: disagreeRecoverBefore, after: disagreeRecoverAfter },
    { before: abstainRecoverBefore, after: abstainRecoverAfter },
    { before: disagreeNoEffectBefore, after: disagreeNoEffectAfter },
    { before: previouslyStatedBefore, after: previouslyStatedAfter },
    { before: wordMismatchBefore, after: wordMismatchAfter },
  ];
}

const queries = [
  {
    id: "q-security",
    text: "audit vulnerabilities",
    category: "security",
  },
  {
    id: "q-infra",
    text: "cloud server monitor",
    category: "infrastructure",
  },
  {
    id: "q-pdf",
    text: "pdf convert text",
    category: "documents-and-files",
  },
];

test("measures recovered and lost query-listing pairs when later stated categories correct inferred ones", () => {
  const pairs = buildFixturePairs();
  const pairsSnapshot = structuredClone(pairs);

  // Source correction audit runs on all pairs (including previously stated).
  const correctionReport = auditInferenceSourceCorrections(pairs);
  assert.deepEqual(pairs, pairsSnapshot);
  assert.equal(
    correctionReport.validationBasis,
    "supplied-snapshot-pairs-only",
  );
  assert.equal(correctionReport.pairedListings, 6);
  assert.equal(correctionReport.evaluatedListings, 6);
  assert.deepEqual(correctionReport.excludedIdentityChanges, []);

  assert.deepEqual(correctionReport.fields.category, {
    agreements: { count: 1, listingIds: ["skill:pdf-agree"] },
    disagreements: {
      count: 4,
      listingIds: [
        "skill:cloud-security",
        "skill:cloud-test-abstain",
        "skill:design-no-effect",
        "skill:word-mismatch-control",
      ],
    },
    // inferCategory emits worked-out "other" on ties instead of undefined,
    // so auditInferenceSourceCorrections reports zero abstentions here.
    abstentions: { count: 0, listingIds: [] },
    lackingEvidence: { count: 0, listingIds: [] },
    previouslyStated: { count: 1, listingIds: ["skill:stated-preserved"] },
  });

  // Filter loss audit rejects entries that already have a stated category.
  const statedFixture = pairs.filter(
    ({ before }) => before.category?.origin === "stated",
  );
  assert.throws(
    () =>
      auditInferenceFilterLoss(
        statedFixture.map(({ before, after }) => ({
          entry: before,
          reviewedCategory: after.category.value,
        })),
        queries,
      ),
    /must not contain a stated category/,
  );

  // Filter loss audit runs on the unstated-category subset of the same entries.
  const unstatedPairs = pairs.filter(
    ({ before }) => before.category?.origin !== "stated",
  );
  const filterLossFixtures = unstatedPairs.map(({ before, after }) => ({
    entry: before,
    reviewedCategory: after.category.value,
  }));
  const fixturesSnapshot = structuredClone(filterLossFixtures);
  const filterLossReport = auditInferenceFilterLoss(
    filterLossFixtures,
    queries,
    { limit: 2 },
  );
  assert.deepEqual(filterLossFixtures, fixturesSnapshot);
  assert.equal(
    filterLossReport.evidence,
    "synthetic fixtures; not empirical listings",
  );

  // q-security relevant: cloud-security, cloud-test-abstain, word-mismatch-control (3)
  // q-infra relevant: none (0)
  // q-pdf relevant: pdf-agree (1)
  assert.equal(filterLossReport.pairDenominator, 15);
  assert.equal(filterLossReport.relevantPairs, 4);
  assert.equal(filterLossReport.unfilteredVisible, 3);
  assert.equal(filterLossReport.inferredFilterVisible, 1);
  assert.equal(filterLossReport.reviewedFilterVisible, 3);
  assert.deepEqual(filterLossReport.inferredFilterVisibleIds, [
    "skill:pdf-agree",
  ]);
  assert.deepEqual(filterLossReport.missingBeforeFiltering, {
    count: 1,
    denominator: 4,
    ids: [{ queryId: "q-security", entryId: "skill:word-mismatch-control" }],
  });
  assert.deepEqual(filterLossReport.inferenceAbstentions, {
    count: 1,
    denominator: 3,
    ids: [{ queryId: "q-security", entryId: "skill:cloud-test-abstain" }],
  });
  assert.deepEqual(filterLossReport.misclassifications, {
    count: 1,
    denominator: 3,
    ids: [{ queryId: "q-security", entryId: "skill:cloud-security" }],
  });

  // Rerun every query against inferred (before) and corrected (after) entries.
  const beforeEntries = pairs.map(({ before }) =>
    checkIndexEntry(inferFields(structuredClone(before))),
  );
  const afterEntries = pairs.map(({ before, after }) =>
    checkIndexEntry(
      inferFields({
        ...structuredClone(before),
        category: stated(after.category.value),
      }),
    ),
  );

  const recovered = [];
  const lost = [];
  const unchangedVisible = [];
  const unchangedHidden = [];

  for (const query of queries) {
    const visibleBefore = allSearchIds(beforeEntries, query, 2);
    const visibleAfter = allSearchIds(afterEntries, query, 2);

    for (const pair of pairs) {
      const entryId = pair.before.id;
      const inBefore = visibleBefore.has(entryId);
      const inAfter = visibleAfter.has(entryId);
      const item = { queryId: query.id, entryId };
      if (!inBefore && inAfter) recovered.push(item);
      else if (inBefore && !inAfter) lost.push(item);
      else if (inBefore && inAfter) unchangedVisible.push(item);
      else unchangedHidden.push(item);
    }
  }

  // Exact recovered pairs: both misclassified and abstained security listings.
  assert.deepEqual(recovered, [
    { queryId: "q-security", entryId: "skill:cloud-security" },
    { queryId: "q-security", entryId: "skill:cloud-test-abstain" },
  ]);

  // Exact lost pairs: moving cloud-security out of infrastructure removes it
  // from q-infra while moving cloud-test-abstain out of "other" does not lose any hit.
  assert.deepEqual(lost, [
    { queryId: "q-infra", entryId: "skill:cloud-security" },
  ]);

  // Exact unchanged visible pairs: agreement and previously-stated entries.
  assert.deepEqual(unchangedVisible, [
    { queryId: "q-security", entryId: "skill:stated-preserved" },
    { queryId: "q-pdf", entryId: "skill:pdf-agree" },
  ]);

  // Verify the word-mismatch control stays hidden before and after correction.
  const controlKey = pairKey("q-security", "skill:word-mismatch-control");
  assert.ok(
    unchangedHidden.some(
      ({ queryId, entryId }) => pairKey(queryId, entryId) === controlKey,
    ),
  );
  assert.ok(
    !recovered.some(
      ({ queryId, entryId }) => pairKey(queryId, entryId) === controlKey,
    ),
  );
  assert.ok(
    !lost.some(
      ({ queryId, entryId }) => pairKey(queryId, entryId) === controlKey,
    ),
  );

  // Separate corrections with no search effect from actual visibility changes.
  const correctedIds = new Set(
    correctionReport.fields.category.disagreements.listingIds,
  );
  const changedIds = new Set([...recovered, ...lost].map((p) => p.entryId));
  const correctionsWithEffect = [...correctedIds]
    .filter((id) => changedIds.has(id))
    .sort();
  const correctionsWithoutEffect = [...correctedIds]
    .filter((id) => !changedIds.has(id))
    .sort();

  assert.deepEqual(correctionsWithEffect, [
    "skill:cloud-security",
    "skill:cloud-test-abstain",
  ]);
  assert.deepEqual(correctionsWithoutEffect, [
    "skill:design-no-effect",
    "skill:word-mismatch-control",
  ]);

  // Verify stated tasks/useCases preservation and worked-out provenance on untouched fields.
  const pdfAfter = entryDetails(afterEntries, "skill:pdf-agree");
  assert.deepEqual(pdfAfter?.category, stated("documents-and-files"));
  assert.equal(pdfAfter?.tasks?.origin, "worked-out");
  assert.deepEqual(pdfAfter?.tasks?.value, [
    { verb: "convert", object: "a PDF to text" },
  ]);
  assert.equal(pdfAfter?.useCases?.origin, "worked-out");
  assert.deepEqual(pdfAfter?.useCases?.value, ["extracting searchable text"]);

  const cloudSecAfter = entryDetails(afterEntries, "skill:cloud-security");
  assert.deepEqual(cloudSecAfter?.category, stated("security"));
  assert.equal(cloudSecAfter?.tasks?.origin, "worked-out");
  assert.deepEqual(cloudSecAfter?.tasks?.value, [
    { verb: "audit", object: "vulnerabilities in cloud servers" },
  ]);
  assert.equal(cloudSecAfter?.useCases?.origin, "worked-out");
  assert.deepEqual(cloudSecAfter?.useCases?.value, [
    "hardening production hosts",
  ]);

  const abstainAfter = entryDetails(afterEntries, "skill:cloud-test-abstain");
  assert.deepEqual(abstainAfter?.category, stated("security"));
  assert.deepEqual(
    abstainAfter?.tasks,
    stated([{ verb: "check", object: "release gate compliance" }]),
  );
  assert.deepEqual(
    abstainAfter?.useCases,
    stated(["release sign-off reviews"]),
  );

  const statedAfter = entryDetails(afterEntries, "skill:stated-preserved");
  assert.deepEqual(statedAfter?.category, stated("security"));
  assert.deepEqual(
    statedAfter?.tasks,
    stated([{ verb: "scan", object: "vendor manifests" }]),
  );
  assert.deepEqual(statedAfter?.useCases, stated(["manual quarterly audits"]));

  // Also verify original input pairs were never mutated.
  assert.deepEqual(pairs, pairsSnapshot);
});

test("keeps a disagreement correction invisible across queries when no query filters on its old or new category", () => {
  const before = makeEntry(
    "skill:no-query-overlap",
    "Cloud server monitor",
    "Checks deployments and service quality.",
  );
  const after = makeEntry(
    "skill:no-query-overlap",
    "Cloud server monitor",
    "Checks deployments and service quality.",
    { category: stated("testing-and-quality") },
  );

  const correction = auditInferenceSourceCorrections([{ before, after }]);
  assert.deepEqual(correction.fields.category.disagreements, {
    count: 1,
    listingIds: ["skill:no-query-overlap"],
  });

  const beforeEntry = checkIndexEntry(inferFields(structuredClone(before)));
  const afterEntry = checkIndexEntry(
    inferFields({
      ...structuredClone(before),
      category: stated("testing-and-quality"),
    }),
  );
  assert.equal(beforeEntry.category?.value, "infrastructure");
  assert.equal(beforeEntry.category?.origin, "worked-out");
  assert.deepEqual(afterEntry.category, stated("testing-and-quality"));

  const unrelatedQuery = {
    id: "q-pdf",
    text: "pdf convert text",
    category: "documents-and-files",
  };
  assert.deepEqual([...allSearchIds([beforeEntry], unrelatedQuery)], []);
  assert.deepEqual([...allSearchIds([afterEntry], unrelatedQuery)], []);
});

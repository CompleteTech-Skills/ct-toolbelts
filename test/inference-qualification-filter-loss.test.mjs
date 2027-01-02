import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { buildDocumentationExampleFixtures } from "../packages/core/src/inference-documentation-examples.ts";
import { auditInferenceFilterLoss } from "../packages/core/src/inference-filter-loss-audit.ts";

// Synthetic evidence only: these fixtures do not include human reviewer ratings,
// live listings, model calls, or changes to the existing inference rules.
// Observed rule limitations documented below reflect current bag-of-words
// category scoring in packages/core/src/infer-fields.ts.

const stated = (value) => ({ value, origin: "stated" });

const makeEntry = (id, name, description, extra = {}) => ({
  id,
  name,
  description,
  kind: stated("skill"),
  sources: stated(["synthetic fixture"]),
  private: false,
  mayBeSaved: true,
  ...extra,
});

const getDocFixture = (fixtures, id) => {
  const found = fixtures.find((fixture) => fixture.id === id);
  assert.ok(found, `missing documentation example fixture: ${id}`);
  return found;
};

test("audits existing documentation examples and negation cases without stated categories", () => {
  const docFixtures = buildDocumentationExampleFixtures();
  const fencedExtra = getDocFixture(
    docFixtures,
    "doc-fenced-extra-task-and-category",
  );
  const inlineExtra = getDocFixture(
    docFixtures,
    "doc-inline-code-extra-category",
  );
  const positiveCsv = getDocFixture(
    docFixtures,
    "doc-positive-inline-technical-term",
  );

  // Only entries without stated categories are passed to auditInferenceFilterLoss.
  const fixtures = [
    // Fenced command sample causes inferCategory to score infrastructure terms
    // and misclassify a writing-and-content fixture as infrastructure.
    {
      entry: {
        ...structuredClone(fencedExtra.withExample),
        id: "doc-fenced-with-example",
      },
      reviewedCategory: fencedExtra.category,
    },
    {
      entry: {
        ...structuredClone(fencedExtra.baseline),
        id: "doc-fenced-baseline",
      },
      reviewedCategory: fencedExtra.category,
    },
    // Inline code sample shifts writing-and-content to infrastructure.
    {
      entry: {
        ...structuredClone(inlineExtra.withExample),
        id: "doc-inline-with-example",
      },
      reviewedCategory: inlineExtra.category,
    },
    // Positive technical-term fixture keeps its intended category.
    {
      entry: {
        ...structuredClone(positiveCsv.withExample),
        id: "doc-positive-csv",
      },
      reviewedCategory: positiveCsv.category,
    },
    // Negation pair modeled on test/negated-task-inference.test.mjs:
    // inferTasks suppresses the negated name-fallback task, while inferCategory
    // still scores "audit" and "security" from the negated description words.
    {
      entry: makeEntry(
        "negated-audit-security",
        "audit-security-config",
        "Never audits security config.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: makeEntry(
        "positive-audit-security",
        "audit-security-config",
        "A local helper for review checklists.",
      ),
      reviewedCategory: "security",
    },
    // Ambiguous entry where infrastructure and testing-and-quality tie, so
    // inferCategory abstains by returning "other".
    {
      entry: makeEntry(
        "ambiguous-cloud-test",
        "Cloud test dashboard",
        "Shows cloud test results.",
      ),
      reviewedCategory: "security",
    },
    // Unrelated entry that does not match the search terms before filtering.
    {
      entry: makeEntry(
        "miss-unrelated",
        "Unrelated helper",
        "No matching terms.",
      ),
      reviewedCategory: "writing-and-content",
    },
  ];

  // Confirm what inferFields currently produces on the key rule-limitation cases.
  assert.equal(
    inferFields(structuredClone(fencedExtra.withExample)).category?.value,
    "infrastructure",
  );
  assert.equal(
    inferFields(structuredClone(inlineExtra.withExample)).category?.value,
    "infrastructure",
  );
  assert.equal(
    inferFields(
      makeEntry(
        "check-negated-audit",
        "audit-security-config",
        "Never audits security config.",
      ),
    ).tasks,
    undefined,
  );
  assert.equal(
    inferFields(
      makeEntry(
        "check-ambiguous",
        "Cloud test dashboard",
        "Shows cloud test results.",
      ),
    ).category?.value,
    "other",
  );

  const queries = [
    {
      id: "writing-query",
      text: "prose copy blog",
      category: "writing-and-content",
    },
    {
      id: "security-query",
      text: "audit security cloud test",
      category: "security",
    },
    {
      id: "data-query",
      text: "csv dataset metrics",
      category: "data-and-analysis",
    },
  ];

  const before = structuredClone(fixtures);
  const report = auditInferenceFilterLoss(fixtures, queries, { limit: 2 });

  assert.deepEqual(fixtures, before);
  assert.equal(report.evidence, "synthetic fixtures; not empirical listings");
  assert.equal(report.pairDenominator, 24);
  assert.equal(report.relevantPairs, 8);
  assert.equal(report.unfilteredVisible, 7);
  assert.equal(report.reviewedFilterVisible, 7);
  assert.equal(report.inferredFilterVisible, 4);
  assert.deepEqual(report.inferredFilterVisibleIds, [
    "doc-fenced-baseline",
    "negated-audit-security",
    "positive-audit-security",
    "doc-positive-csv",
  ]);

  assert.deepEqual(report.missingBeforeFiltering, {
    count: 1,
    denominator: 8,
    ids: [{ queryId: "writing-query", entryId: "miss-unrelated" }],
  });
  assert.deepEqual(report.inferenceAbstentions, {
    count: 1,
    denominator: 7,
    ids: [{ queryId: "security-query", entryId: "ambiguous-cloud-test" }],
  });
  assert.deepEqual(report.misclassifications, {
    count: 2,
    denominator: 7,
    ids: [
      { queryId: "writing-query", entryId: "doc-fenced-with-example" },
      { queryId: "writing-query", entryId: "doc-inline-with-example" },
    ],
  });
});

test("audits paired descriptions where the same task words are main capability vs example or prerequisite", () => {
  // Observed rule limitation (synthetic evidence): inferCategory scores terms
  // across the whole description without distinguishing main capability clauses
  // from "For example" or "Prerequisite" clauses.
  const fixtures = [
    // Writing (main) vs infrastructure (example)
    {
      entry: makeEntry(
        "main-writing-example-infra",
        "release writer",
        "Write prose copy. For example, monitor cloud server kubernetes container terraform deployments.",
      ),
      reviewedCategory: "writing-and-content",
    },
    // Infrastructure (main) vs writing (example)
    {
      entry: makeEntry(
        "main-infra-example-writing",
        "deploy watcher",
        "Monitor cloud server kubernetes container terraform deployments. For example, write prose copy.",
      ),
      reviewedCategory: "infrastructure",
    },
    // Documents (main) vs security (prerequisite)
    {
      entry: makeEntry(
        "main-docs-prereq-security",
        "pdf converter",
        "Convert pdf documents to markdown files. Prerequisite: audit security permissions and vulnerability secrets first.",
      ),
      reviewedCategory: "documents-and-files",
    },
    // Security (main) vs documents (prerequisite)
    {
      entry: makeEntry(
        "main-security-prereq-docs",
        "security checker",
        "Audit security permissions and vulnerability secrets. Prerequisite: convert pdf documents to markdown files first.",
      ),
      reviewedCategory: "security",
    },
    // Ambiguous entry tying documents-and-files and data-and-analysis -> "other".
    {
      entry: makeEntry(
        "ambiguous-docs-data",
        "csv file helper",
        "Convert csv file data.",
      ),
      reviewedCategory: "documents-and-files",
    },
  ];

  // Record exact inferred categories to document the rule limitation transparently.
  const inferredById = Object.fromEntries(
    fixtures.map(({ entry }) => [
      entry.id,
      inferFields(structuredClone(entry)).category?.value,
    ]),
  );
  assert.deepEqual(inferredById, {
    "main-writing-example-infra": "infrastructure",
    "main-infra-example-writing": "infrastructure",
    "main-docs-prereq-security": "documents-and-files",
    // "permissions" and "secrets" are plural so only "audit", "security", and
    // "vulnerability" match in the description, tying documents-and-files (5-5)
    // and causing inferCategory to abstain as "other".
    "main-security-prereq-docs": "other",
    "ambiguous-docs-data": "other",
  });

  const queries = [
    {
      id: "writing-example-query",
      text: "write prose copy",
      category: "writing-and-content",
    },
    {
      id: "infra-example-query",
      text: "monitor cloud server kubernetes",
      category: "infrastructure",
    },
    {
      id: "docs-prereq-query",
      text: "convert pdf csv file",
      category: "documents-and-files",
    },
    {
      id: "security-prereq-query",
      text: "audit security permissions",
      category: "security",
    },
  ];

  const report = auditInferenceFilterLoss(fixtures, queries);

  assert.equal(report.evidence, "synthetic fixtures; not empirical listings");
  assert.equal(report.pairDenominator, 20);
  assert.equal(report.relevantPairs, 5);
  assert.equal(report.unfilteredVisible, 5);
  assert.equal(report.reviewedFilterVisible, 5);
  assert.equal(report.inferredFilterVisible, 2);
  assert.deepEqual(report.inferredFilterVisibleIds, [
    "main-infra-example-writing",
    "main-docs-prereq-security",
  ]);
  assert.deepEqual(report.missingBeforeFiltering, {
    count: 0,
    denominator: 5,
    ids: [],
  });
  assert.deepEqual(report.inferenceAbstentions, {
    count: 2,
    denominator: 5,
    ids: [
      { queryId: "docs-prereq-query", entryId: "ambiguous-docs-data" },
      {
        queryId: "security-prereq-query",
        entryId: "main-security-prereq-docs",
      },
    ],
  });
  assert.deepEqual(report.misclassifications, {
    count: 1,
    denominator: 5,
    ids: [
      {
        queryId: "writing-example-query",
        entryId: "main-writing-example-infra",
      },
    ],
  });
});

test("rejects entries with stated categories in auditInferenceFilterLoss without mutating input", () => {
  const statedControl = getDocFixture(
    buildDocumentationExampleFixtures(),
    "doc-control-stated-fields",
  );
  const fixtures = [
    {
      entry: structuredClone(statedControl.withExample),
      reviewedCategory: statedControl.category,
    },
  ];
  const before = structuredClone(fixtures);

  assert.throws(
    () =>
      auditInferenceFilterLoss(fixtures, [
        {
          id: "writing-control",
          text: "write prose copy",
          category: "writing-and-content",
        },
      ]),
    /must not contain a stated category/,
  );
  assert.deepEqual(fixtures, before);
});

test("stated corrections tested through inferFields survive another inference pass on the same text", () => {
  const docFixtures = buildDocumentationExampleFixtures();
  const fencedExtra = getDocFixture(
    docFixtures,
    "doc-fenced-extra-task-and-category",
  );
  const statedControl = getDocFixture(docFixtures, "doc-control-stated-fields");

  const correctedCases = [
    {
      label: "fenced-example-distractor",
      input: {
        ...structuredClone(fencedExtra.withExample),
        category: stated("writing-and-content"),
        tasks: stated([
          { verb: "write", object: "prose copy" },
          { verb: "draft", object: "blog" },
        ]),
      },
      expectedCategory: "writing-and-content",
    },
    {
      label: "writing-with-infra-example",
      input: makeEntry(
        "main-writing-example-infra-corrected",
        "release writer",
        "Write prose copy. For example, monitor cloud server kubernetes container terraform deployments.",
        { category: stated("writing-and-content") },
      ),
      expectedCategory: "writing-and-content",
    },
    {
      label: "negated-audit-security",
      input: makeEntry(
        "negated-audit-security-corrected",
        "audit-security-config",
        "Never audits security config.",
        {
          category: stated("other"),
          tasks: stated([{ verb: "check", object: "security guidelines" }]),
        },
      ),
      expectedCategory: "other",
    },
    {
      label: "existing-stated-control",
      input: structuredClone(statedControl.withExample),
      expectedCategory: statedControl.category,
    },
  ];

  for (const testCase of correctedCases) {
    const before = structuredClone(testCase.input);
    const once = inferFields(testCase.input);
    const twice = inferFields(once);

    assert.deepEqual(
      testCase.input,
      before,
      `${testCase.label}: input must not be mutated`,
    );
    assert.deepEqual(
      once.category,
      stated(testCase.expectedCategory),
      `${testCase.label}: first pass must keep stated category`,
    );
    assert.deepEqual(
      twice.category,
      stated(testCase.expectedCategory),
      `${testCase.label}: second pass must keep stated category`,
    );
    if (testCase.input.tasks?.origin === "stated") {
      assert.deepEqual(once.tasks, testCase.input.tasks);
      assert.deepEqual(twice.tasks, testCase.input.tasks);
    }
    assert.deepEqual(
      twice,
      once,
      `${testCase.label}: repeated inferFields pass must be idempotent`,
    );
    assert.doesNotThrow(() => checkIndexEntry(twice));
  }
});

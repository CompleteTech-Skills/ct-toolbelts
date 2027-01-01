import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
  sameValue,
} from "../packages/core/src/infer-fields.ts";

// Synthetic acceptance test measuring how literal Markdown image captions in
// listing descriptions affect inferFields and measureInference.
//
// Settled expectations (explicit labels, prose positive controls, and
// preservation of source-stated tasks/categories) are kept separate from
// observations about ambiguous Markdown image captions. No new parsing rule is
// prescribed here, and image links are literal strings that are never resolved.

const CAPABILITY_SENTENCE = "Converts a PDF to text.";
const EXPECTED_CATEGORY = "documents-and-files";
const EXPECTED_TASKS = [{ verb: "convert", object: "a PDF to text" }];

const taskKey = (task) => `${task.verb}\0${task.object.toLowerCase().trim()}`;

function makeEntry(id, description, overrides = {}) {
  return {
    id,
    name: "Document helper",
    kind: { value: "skill", origin: "stated" },
    description,
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function accountTaskOutcome(expectedTasks, actualTasks) {
  const abstained = actualTasks === undefined;
  const actualList = actualTasks ?? [];
  const expectedKeys = new Set(expectedTasks.map(taskKey));
  const actualKeys = new Set(actualList.map(taskKey));

  const lostTasks = expectedTasks.filter((t) => !actualKeys.has(taskKey(t)));
  const spuriousTasks = actualList.filter((t) => !expectedKeys.has(taskKey(t)));

  return {
    abstained,
    exactMatch: !abstained && sameValue(actualList, expectedTasks),
    lostTasks,
    spuriousTasks,
  };
}

/**
 * Paired synthetic variants sharing the same explicit capability sentence.
 * Every image URL uses the reserved example.invalid domain as a literal
 * Markdown string and is never fetched or resolved.
 */
function buildPairedVariants() {
  return [
    {
      id: "no-image",
      group: "baseline",
      kind: "no-image",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: CAPABILITY_SENTENCE,
    },
    {
      id: "prose-control-unrelated-after",
      group: "prose-control",
      kind: "ordinary-prose",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: [
        { verb: "convert", object: "a PDF to text" },
        { verb: "audit", object: "dependencies" },
      ],
      description: `${CAPABILITY_SENTENCE} Audit dependencies.`,
    },
    {
      id: "prose-control-unrelated-before",
      group: "prose-control",
      kind: "ordinary-prose",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: [
        { verb: "audit", object: "dependencies" },
        { verb: "convert", object: "a PDF to text" },
      ],
      description: `Audit dependencies. ${CAPABILITY_SENTENCE}`,
    },
    {
      id: "prose-control-repeats-capability",
      group: "prose-control",
      kind: "ordinary-prose",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `${CAPABILITY_SENTENCE} Overview. ${CAPABILITY_SENTENCE}`,
    },
    {
      id: "badge-unrelated-trailing-period-after",
      group: "ambiguous-caption",
      kind: "badge-unrelated",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `${CAPABILITY_SENTENCE}\n\n![Audit dependencies](https://example.invalid/badge.svg).`,
    },
    {
      id: "badge-unrelated-trailing-period-before",
      group: "ambiguous-caption",
      kind: "badge-unrelated",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `![Audit dependencies](https://example.invalid/badge.svg). ${CAPABILITY_SENTENCE}`,
    },
    {
      id: "badge-unrelated-no-period-after",
      group: "ambiguous-caption",
      kind: "badge-unrelated",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `${CAPABILITY_SENTENCE}\n\n![Audit dependencies](https://example.invalid/badge.svg)`,
    },
    {
      id: "badge-unrelated-no-period-before",
      group: "ambiguous-caption",
      kind: "badge-unrelated",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `![Audit dependencies](https://example.invalid/badge.svg)\n\n${CAPABILITY_SENTENCE}`,
    },
    {
      id: "badge-unrelated-internal-period-after",
      group: "ambiguous-caption",
      kind: "badge-unrelated",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `${CAPABILITY_SENTENCE}\n\n![Note. Audit dependencies.](https://example.invalid/badge.svg)`,
    },
    {
      id: "badge-unrelated-internal-period-before",
      group: "ambiguous-caption",
      kind: "badge-unrelated",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `![Note. Audit dependencies.](https://example.invalid/badge.svg)\n\n${CAPABILITY_SENTENCE}`,
    },
    {
      id: "illustration-repeats-trailing-period-after",
      group: "ambiguous-caption",
      kind: "illustration-repeats",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `${CAPABILITY_SENTENCE}\n\n![Converts a PDF to text](https://example.invalid/diagram.png).`,
    },
    {
      id: "illustration-repeats-trailing-period-before",
      group: "ambiguous-caption",
      kind: "illustration-repeats",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `![Converts a PDF to text](https://example.invalid/diagram.png). ${CAPABILITY_SENTENCE}`,
    },
    {
      id: "illustration-repeats-no-period-before",
      group: "ambiguous-caption",
      kind: "illustration-repeats",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `![Converts a PDF to text](https://example.invalid/diagram.png)\n\n${CAPABILITY_SENTENCE}`,
    },
    {
      id: "illustration-repeats-internal-period-after",
      group: "ambiguous-caption",
      kind: "illustration-repeats",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `${CAPABILITY_SENTENCE}\n\n![Overview. Converts a PDF to text.](https://example.invalid/diagram.png)`,
    },
    {
      id: "illustration-repeats-internal-period-before",
      group: "ambiguous-caption",
      kind: "illustration-repeats",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description: `![Overview. Converts a PDF to text.](https://example.invalid/diagram.png)\n\n${CAPABILITY_SENTENCE}`,
    },
    {
      id: "illustration-repeats-only",
      group: "ambiguous-caption",
      kind: "illustration-repeats",
      expectedCategory: EXPECTED_CATEGORY,
      expectedTasks: EXPECTED_TASKS,
      description:
        "![Converts a PDF to text](https://example.invalid/diagram.png).",
    },
  ];
}

function evaluateVariants(variants) {
  const results = [];
  for (const variant of variants) {
    const input = makeEntry(variant.id, variant.description);
    const inferred = inferFields(input);
    const taskAccount = accountTaskOutcome(
      variant.expectedTasks,
      inferred.tasks?.value,
    );
    results.push({
      id: variant.id,
      group: variant.group,
      kind: variant.kind,
      expectedCategory: variant.expectedCategory,
      actualCategory: inferred.category?.value,
      categoryOrigin: inferred.category?.origin,
      expectedTasks: variant.expectedTasks,
      actualTasks: inferred.tasks?.value,
      tasksOrigin: inferred.tasks?.origin,
      ...taskAccount,
    });
  }
  const labelled = variants.map((variant) => ({
    entry: makeEntry(variant.id, variant.description),
    category: variant.expectedCategory,
    tasks: variant.expectedTasks,
  }));
  return {
    results,
    measured: measureInference(labelled),
    summary: {
      total: results.length,
      exactMatches: results.filter((r) => r.exactMatch).length,
      withSpuriousTasks: results
        .filter((r) => r.spuriousTasks.length > 0)
        .map((r) => r.id),
      withLostTasks: results
        .filter((r) => r.lostTasks.length > 0)
        .map((r) => r.id),
      abstentions: results.filter((r) => r.abstained).map((r) => r.id),
    },
  };
}

test("settled expectations: no-image baseline and ordinary prose positive controls match explicit labels", () => {
  const settled = buildPairedVariants().filter(
    (v) => v.group === "baseline" || v.group === "prose-control",
  );
  const evaluation = evaluateVariants(settled);

  assert.deepEqual(evaluation.measured.category, {
    correct: 4,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(evaluation.measured.tasks, {
    correct: 4,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(evaluation.summary.withSpuriousTasks, []);
  assert.deepEqual(evaluation.summary.withLostTasks, []);
  assert.deepEqual(evaluation.summary.abstentions, []);

  for (const row of evaluation.results) {
    assert.equal(row.categoryOrigin, "worked-out");
    assert.equal(row.tasksOrigin, "worked-out");
  }
});

test("settled expectations: stated tasks and categories survive every variant unchanged", () => {
  const statedCategory = { value: "business-and-finance", origin: "stated" };
  const statedTasks = {
    value: [{ verb: "plan", object: "annual budgets" }],
    origin: "stated",
  };

  for (const variant of buildPairedVariants()) {
    const entry = makeEntry(variant.id, variant.description, {
      category: structuredClone(statedCategory),
      tasks: structuredClone(statedTasks),
    });
    const before = structuredClone(entry);
    const inferred = inferFields(entry);

    assert.deepEqual(entry, before, `input mutated for ${variant.id}`);
    assert.deepEqual(
      inferred.category,
      statedCategory,
      `stated category altered for ${variant.id}`,
    );
    assert.deepEqual(
      inferred.tasks,
      statedTasks,
      `stated tasks altered for ${variant.id}`,
    );
  }
});

test("observations on ambiguous Markdown image captions keep spurious tasks, lost tasks, and abstentions separate", () => {
  const ambiguous = buildPairedVariants().filter(
    (v) => v.group === "ambiguous-caption",
  );
  const evaluation = evaluateVariants(ambiguous);
  const byId = new Map(evaluation.results.map((r) => [r.id, r]));

  // measureInference counts aggregate outcomes over the supplied ambiguous set.
  assert.deepEqual(evaluation.measured.category, {
    correct: 12,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(evaluation.measured.tasks, {
    correct: 5,
    wrong: 3,
    leftEmpty: 4,
    unlabelled: 0,
  });

  // Separate accounting of spurious tasks, lost tasks, and abstentions.
  assert.deepEqual(evaluation.summary.withSpuriousTasks, [
    "badge-unrelated-internal-period-after",
    "badge-unrelated-internal-period-before",
    "illustration-repeats-internal-period-after",
  ]);
  assert.deepEqual(evaluation.summary.withLostTasks, [
    "badge-unrelated-no-period-before",
    "badge-unrelated-internal-period-before",
    "illustration-repeats-no-period-before",
    "illustration-repeats-internal-period-before",
    "illustration-repeats-only",
  ]);
  assert.deepEqual(evaluation.summary.abstentions, [
    "badge-unrelated-no-period-before",
    "illustration-repeats-no-period-before",
    "illustration-repeats-internal-period-before",
    "illustration-repeats-only",
  ]);

  // Concrete observed differences (descriptive only; no parsing rule prescribed):
  // 1. Images with a trailing period or placed after the capability without
  //    internal periods leave the expected task intact.
  for (const intactId of [
    "badge-unrelated-trailing-period-after",
    "badge-unrelated-trailing-period-before",
    "badge-unrelated-no-period-after",
    "illustration-repeats-trailing-period-after",
    "illustration-repeats-trailing-period-before",
  ]) {
    const row = byId.get(intactId);
    assert.ok(row);
    assert.equal(row.exactMatch, true, intactId);
    assert.deepEqual(row.spuriousTasks, [], intactId);
    assert.deepEqual(row.lostTasks, [], intactId);
    assert.equal(row.abstained, false, intactId);
  }

  // 2. Leading images without a trailing period merge into the capability
  //    sentence and currently yield an abstention (task lost).
  for (const abstainedId of [
    "badge-unrelated-no-period-before",
    "illustration-repeats-no-period-before",
    "illustration-repeats-internal-period-before",
    "illustration-repeats-only",
  ]) {
    const row = byId.get(abstainedId);
    assert.ok(row);
    assert.equal(row.abstained, true, abstainedId);
    assert.equal(row.actualTasks, undefined, abstainedId);
    assert.deepEqual(row.spuriousTasks, [], abstainedId);
    assert.deepEqual(row.lostTasks, EXPECTED_TASKS, abstainedId);
  }

  // 3. Internal periods inside alt text split as standalone sentences and
  //    retain the closing bracket `]` in the extracted object.
  const badgePeriodAfter = byId.get("badge-unrelated-internal-period-after");
  assert.deepEqual(badgePeriodAfter.spuriousTasks, [
    { verb: "audit", object: "dependencies.]" },
  ]);
  assert.deepEqual(badgePeriodAfter.lostTasks, []);
  assert.equal(badgePeriodAfter.abstained, false);

  const badgePeriodBefore = byId.get("badge-unrelated-internal-period-before");
  assert.deepEqual(badgePeriodBefore.spuriousTasks, [
    { verb: "audit", object: "dependencies.] Converts a PDF to text" },
  ]);
  assert.deepEqual(badgePeriodBefore.lostTasks, EXPECTED_TASKS);
  assert.equal(badgePeriodBefore.abstained, false);

  const illustrationPeriodAfter = byId.get(
    "illustration-repeats-internal-period-after",
  );
  assert.deepEqual(illustrationPeriodAfter.spuriousTasks, [
    { verb: "convert", object: "a PDF to text.]" },
  ]);
  assert.deepEqual(illustrationPeriodAfter.lostTasks, []);
  assert.equal(illustrationPeriodAfter.abstained, false);
});

test("badge alt text with competing category keywords shifts worked-out category to other", () => {
  const plain = makeEntry("cat-plain", CAPABILITY_SENTENCE);
  const withBadge = makeEntry(
    "cat-badge",
    `${CAPABILITY_SENTENCE}\n\n![Test coverage validation benchmark](https://example.invalid/badge.svg)`,
  );
  const plainInferred = inferFields(plain);
  const badgeInferred = inferFields(withBadge);

  assert.equal(plainInferred.category?.value, "documents-and-files");
  assert.equal(plainInferred.category?.origin, "worked-out");
  assert.equal(badgeInferred.category?.value, "other");
  assert.equal(badgeInferred.category?.origin, "worked-out");
  assert.deepEqual(badgeInferred.tasks, plainInferred.tasks);
});

test("CRLF line endings produce identical inference and accounting results to LF", () => {
  const lfVariants = buildPairedVariants();
  const crlfVariants = lfVariants.map((variant) => ({
    ...variant,
    description: variant.description.replaceAll("\n", "\r\n"),
  }));

  assert.deepEqual(
    evaluateVariants(crlfVariants),
    evaluateVariants(lfVariants),
  );
});

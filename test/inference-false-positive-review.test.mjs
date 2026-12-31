import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { reviewInferenceFalsePositives } from "../packages/core/src/inference-false-positive-review.ts";

const stated = (value) => ({ value, origin: "stated" });

function entry(id, name, description, overrides = {}) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: stated("skill"),
    sources: stated(["synthetic-fixture"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

test("emits one record per extra category, task, and use case with visible context", () => {
  const input = entry(
    "multi-fp",
    "Site Audit",
    "Checks broken links. Use this skill when releasing a site.",
    { sourceTags: ["qa", "web"] },
  );
  const actual = inferFields(structuredClone(input));
  assert.equal(actual.category?.origin, "worked-out");
  assert.equal(actual.tasks?.origin, "worked-out");
  assert.equal(actual.useCases?.origin, "worked-out");

  const result = reviewInferenceFalsePositives([
    {
      entry: input,
      category: "security",
      tasks: [{ verb: "audit", object: "permissions" }],
      useCases: ["reviewing pull requests"],
    },
  ]);

  assert.equal(result.falsePositives.length, 3);
  assert.equal(result.missedLabels.length, 3);

  const catFp = result.falsePositives.find((r) => r.field === "category");
  assert.ok(catFp);
  assert.equal(catFp.entryId, "multi-fp");
  assert.equal(catFp.reference, "labelled");
  assert.equal(catFp.name, "Site Audit");
  assert.equal(catFp.description, input.description);
  assert.deepEqual(catFp.tags, ["qa", "web"]);
  assert.equal(catFp.unexpected, actual.category.value);
  assert.equal(catFp.expected, "security");

  const catMissed = result.missedLabels.find((r) => r.field === "category");
  assert.ok(catMissed);
  assert.equal(catMissed.missed, "security");
  assert.equal(catMissed.expected, "security");
  assert.equal(catMissed.inferred, actual.category.value);

  const taskFp = result.falsePositives.find((r) => r.field === "tasks");
  assert.ok(taskFp);
  assert.equal(taskFp.reference, "labelled");
  assert.deepEqual(taskFp.unexpected, actual.tasks.value[0]);
  assert.deepEqual(taskFp.expected, [{ verb: "audit", object: "permissions" }]);

  const useCaseFp = result.falsePositives.find((r) => r.field === "useCases");
  assert.ok(useCaseFp);
  assert.equal(useCaseFp.reference, "labelled");
  assert.equal(useCaseFp.unexpected, actual.useCases.value[0]);
  assert.deepEqual(useCaseFp.expected, ["reviewing pull requests"]);
});

test("separates explicitly empty reference sets from unlabelled fields", () => {
  const input = entry(
    "empty-vs-unlabelled",
    "Check links",
    "Checks broken links. Use this skill when validating a site.",
    { sourceTags: ["validation"] },
  );
  const actual = inferFields(structuredClone(input));
  assert.ok(actual.category?.value);
  assert.ok(actual.tasks?.value?.length);
  assert.ok(actual.useCases?.value?.length);

  const emptyResult = reviewInferenceFalsePositives([
    {
      entry: input,
      category: null,
      tasks: [],
      useCases: [],
    },
  ]);

  assert.equal(emptyResult.counts.category.emptyReference, 1);
  assert.equal(emptyResult.counts.category.unlabelled, 0);
  assert.equal(emptyResult.counts.tasks.emptyReference, 1);
  assert.equal(emptyResult.counts.tasks.unlabelled, 0);
  assert.equal(emptyResult.counts.useCases.emptyReference, 1);
  assert.equal(emptyResult.counts.useCases.unlabelled, 0);
  assert.equal(emptyResult.missedLabels.length, 0);
  assert.equal(emptyResult.falsePositives.length, 3);
  for (const record of emptyResult.falsePositives) {
    assert.equal(record.reference, "empty");
  }
  assert.equal(
    emptyResult.falsePositives.find((r) => r.field === "category")?.expected,
    null,
  );
  assert.deepEqual(
    emptyResult.falsePositives.find((r) => r.field === "tasks")?.expected,
    [],
  );
  assert.deepEqual(
    emptyResult.falsePositives.find((r) => r.field === "useCases")?.expected,
    [],
  );

  const unlabelledResult = reviewInferenceFalsePositives([{ entry: input }]);
  assert.equal(unlabelledResult.falsePositives.length, 0);
  assert.equal(unlabelledResult.missedLabels.length, 0);
  assert.equal(unlabelledResult.counts.category.unlabelled, 1);
  assert.equal(unlabelledResult.counts.category.emptyReference, 0);
  assert.equal(unlabelledResult.counts.tasks.unlabelled, 1);
  assert.equal(unlabelledResult.counts.tasks.emptyReference, 0);
  assert.equal(unlabelledResult.counts.useCases.unlabelled, 1);
  assert.equal(unlabelledResult.counts.useCases.emptyReference, 0);
});

test("catches wrong task object when the verb matches and shows substitution", () => {
  const input = entry("wrong-object", "Check links", "Checks broken links.", {
    sourceTags: ["docs"],
  });
  const actual = inferFields(structuredClone(input));
  assert.equal(actual.tasks?.value?.[0]?.verb, "check");

  const expectedTask = { verb: "check", object: "spelling mistakes" };
  const result = reviewInferenceFalsePositives([
    {
      entry: input,
      tasks: [expectedTask],
    },
  ]);

  assert.equal(result.counts.tasks.falsePositives, 1);
  assert.equal(result.counts.tasks.missed, 1);
  assert.equal(result.falsePositives.length, 1);
  assert.equal(result.missedLabels.length, 1);

  assert.equal(result.falsePositives[0].unexpected.verb, "check");
  assert.notEqual(
    result.falsePositives[0].unexpected.object,
    expectedTask.object,
  );
  assert.deepEqual(result.falsePositives[0].expected, [expectedTask]);
  assert.deepEqual(result.missedLabels[0].missed, expectedTask);
  assert.deepEqual(result.missedLabels[0].inferred, [actual.tasks.value[0]]);
});

test("deduplicates duplicate expected labels without double-counting", () => {
  const input = entry("dup-labels", "Helper tool", "Plain synthetic helper.");
  const result = reviewInferenceFalsePositives([
    {
      entry: input,
      tasks: [
        { verb: "check", object: "links" },
        { verb: "check", object: "links" },
      ],
      useCases: ["pre-release checks", "pre-release checks"],
    },
  ]);

  assert.equal(result.counts.tasks.abstentions, 1);
  assert.equal(result.counts.tasks.missed, 1);
  assert.equal(result.counts.useCases.abstentions, 1);
  assert.equal(result.counts.useCases.missed, 1);

  const taskMissed = result.missedLabels.filter((r) => r.field === "tasks");
  assert.equal(taskMissed.length, 1);
  assert.deepEqual(taskMissed[0].expected, [
    { verb: "check", object: "links" },
  ]);

  const useCaseMissed = result.missedLabels.filter(
    (r) => r.field === "useCases",
  );
  assert.equal(useCaseMissed.length, 1);
  assert.deepEqual(useCaseMissed[0].expected, ["pre-release checks"]);
});

test("handles abstention for both labelled and explicitly empty references", () => {
  const input = entry("abstain", "Helper tool", undefined, {
    sourceTags: ["misc"],
  });
  const actual = inferFields(structuredClone(input));
  assert.equal(actual.category?.value, "other");
  assert.equal(actual.tasks, undefined);
  assert.equal(actual.useCases, undefined);

  const labelled = reviewInferenceFalsePositives([
    {
      entry: input,
      category: "security",
      tasks: [{ verb: "audit", object: "tokens" }],
      useCases: ["rotating secrets"],
    },
  ]);
  assert.equal(labelled.falsePositives.length, 1);
  assert.equal(labelled.falsePositives[0].field, "category");
  assert.equal(labelled.falsePositives[0].unexpected, "other");
  assert.equal(labelled.missedLabels.length, 3);
  assert.equal(labelled.counts.category.abstentions, 0);
  assert.equal(labelled.counts.tasks.abstentions, 1);
  assert.equal(labelled.counts.useCases.abstentions, 1);
  for (const missed of labelled.missedLabels) {
    if (missed.field === "category") assert.equal(missed.inferred, "other");
    else assert.equal(missed.inferred, null);
  }

  const empty = reviewInferenceFalsePositives([
    {
      entry: input,
      category: null,
      tasks: [],
      useCases: [],
    },
  ]);
  assert.equal(empty.falsePositives.length, 1);
  assert.equal(empty.falsePositives[0].field, "category");
  assert.equal(empty.falsePositives[0].reference, "empty");
  assert.equal(empty.falsePositives[0].unexpected, "other");
  assert.equal(empty.falsePositives[0].expected, null);
  assert.equal(empty.missedLabels.length, 0);
  assert.equal(empty.counts.category.emptyReference, 1);
  assert.equal(empty.counts.category.abstentions, 0);
  assert.equal(empty.counts.tasks.emptyReference, 1);
  assert.equal(empty.counts.tasks.abstentions, 1);
  assert.equal(empty.counts.useCases.emptyReference, 1);
  assert.equal(empty.counts.useCases.abstentions, 1);
});

test("excludes stated fields while still reviewing inferred fields on the same entry", () => {
  const input = entry(
    "mixed-stated",
    "Site Audit",
    "Checks broken links. Use this skill when releasing a site.",
    {
      category: stated("security"),
      tasks: {
        value: [{ verb: "audit", object: "headers" }],
        origin: "worked-out",
      },
      sourceTags: ["qa"],
    },
  );
  const actual = inferFields(structuredClone(input));
  assert.equal(actual.category?.origin, "stated");
  assert.equal(actual.tasks?.origin, "worked-out");
  assert.equal(actual.useCases?.origin, "worked-out");

  const result = reviewInferenceFalsePositives([
    {
      entry: input,
      category: "testing-and-quality",
      tasks: [{ verb: "audit", object: "permissions" }],
      useCases: ["reviewing drafts"],
    },
  ]);

  assert.equal(result.counts.category.stated, 1);
  assert.equal(result.counts.category.falsePositives, 0);
  assert.equal(result.counts.category.missed, 0);
  assert.equal(result.counts.tasks.stated, 0);
  assert.equal(result.counts.tasks.falsePositives, 1);
  assert.equal(result.counts.tasks.missed, 1);
  assert.equal(result.counts.useCases.stated, 0);
  assert.equal(result.counts.useCases.falsePositives, 1);
  assert.equal(result.counts.useCases.missed, 1);
  assert.equal(
    result.falsePositives.some((r) => r.field === "category"),
    false,
  );
  assert.equal(
    result.missedLabels.some((r) => r.field === "category"),
    false,
  );
});

test("preserves original input records and isolates returned copies", () => {
  const examples = [
    {
      entry: entry(
        "immutable",
        "Check links",
        "Checks broken links. Use this skill when shipping.",
        { sourceTags: ["web", "qa"] },
      ),
      category: "security",
      tasks: [{ verb: "check", object: "spelling" }],
      useCases: ["auditing docs"],
    },
  ];
  const snapshot = structuredClone(examples);
  deepFreeze(examples);

  const result = reviewInferenceFalsePositives(examples);
  assert.deepEqual(examples, snapshot);

  const taskFp = result.falsePositives.find((r) => r.field === "tasks");
  assert.ok(taskFp);
  taskFp.tags.push("mutated");
  taskFp.expected[0].object = "mutated";
  assert.deepEqual(examples, snapshot);
});

test("rejects missing entry id without side effects", () => {
  assert.throws(
    () =>
      reviewInferenceFalsePositives([
        {
          entry: entry("   ", "No id", "Checks broken links."),
          category: "security",
        },
      ]),
    TypeError,
  );
});

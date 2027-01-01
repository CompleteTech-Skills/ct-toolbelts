import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const task = (verb, object) => ({ verb, object });
const entry = (id, description, fields = {}) => ({
  id: `skill:${id}`,
  name: "Synthetic workflow helper",
  description,
  kind: marked("skill"),
  sources: marked(["hand-labelled-synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...fields,
});

// Each triple has a negative lead-in, an affirmative control, and the same
// negative material after the supported task. Labels and exclusions are
// written by hand; these are invented examples, not real listing evidence.
const corpus = [
  {
    id: "meeting-notes",
    supported: task("summarize", "meeting notes"),
    excluded: [
      task("edit", "code"),
      task("delete", "records"),
      task("publish", "messages"),
    ],
    lead: "Does not edit code, cannot delete records, and never publish messages. Summarizes meeting notes.",
    affirmative: "Summarizes meeting notes.",
    first:
      "Summarizes meeting notes. Does not edit code, cannot delete records, and never publish messages.",
  },
  {
    id: "invoice-check",
    supported: task("check", "invoice totals"),
    excluded: [
      task("write", "marketing copy"),
      task("send", "customer emails"),
      task("change", "account settings"),
    ],
    lead: "Will not write marketing copy, does not send customer emails, and cannot change account settings. Checks invoice totals.",
    affirmative: "Checks invoice totals.",
    first:
      "Checks invoice totals. Will not write marketing copy, does not send customer emails, and cannot change account settings.",
  },
  {
    id: "archive-search",
    supported: task("search", "project archives"),
    excluded: [
      task("delete", "source files"),
      task("rewrite", "documents"),
      task("upload", "private records"),
    ],
    lead: "Never delete source files, do not rewrite documents, and cannot upload private records. Searches project archives.",
    affirmative: "Searches project archives.",
    first:
      "Searches project archives. Never delete source files, do not rewrite documents, and cannot upload private records.",
  },
];

const variants = corpus.flatMap((item) => [
  {
    id: `${item.id}-negative-lead`,
    description: item.lead,
    expected: [item.supported],
    excluded: item.excluded,
  },
  {
    id: `${item.id}-affirmative`,
    description: item.affirmative,
    expected: [item.supported],
    excluded: [],
  },
  {
    id: `${item.id}-supported-first`,
    description: item.first,
    expected: [item.supported],
    excluded: item.excluded,
  },
]);

function taskKey(item) {
  return `${item.verb}\u0000${item.object.toLowerCase()}`;
}

function reviewTaskSuggestions(fixtures) {
  const disagreements = [];
  const missingSuggestions = [];
  for (const fixture of fixtures) {
    const inferred = inferFields(entry(fixture.id, fixture.description));
    const actual = inferred.tasks?.value ?? [];
    const actualKeys = new Set(actual.map(taskKey));
    const expectedKeys = new Set(fixture.expected.map(taskKey));
    for (const item of actual) {
      if (!expectedKeys.has(taskKey(item))) {
        disagreements.push({ fixture: fixture.id, task: item });
      }
    }
    for (const item of fixture.expected) {
      if (!actualKeys.has(taskKey(item))) {
        missingSuggestions.push({ fixture: fixture.id, task: item });
      }
    }
  }
  return { disagreements, missingSuggestions };
}

test("offline corpus pairs multiple exclusions with affirmative and supported-first controls", () => {
  assert.equal(variants.length, corpus.length * 3);
  for (const item of corpus) {
    assert.equal(
      item.excluded.length,
      3,
      `${item.id} has three hand-labelled exclusions`,
    );
    assert.ok(
      variants.some((fixture) => fixture.id === `${item.id}-negative-lead`),
    );
    assert.ok(
      variants.some((fixture) => fixture.id === `${item.id}-affirmative`),
    );
    assert.ok(
      variants.some((fixture) => fixture.id === `${item.id}-supported-first`),
    );
  }

  const labelled = variants.map((fixture) => ({
    entry: entry(fixture.id, fixture.description),
    tasks: fixture.expected,
  }));
  const measured = measureInference(labelled);
  const review = reviewTaskSuggestions(variants);

  assert.deepEqual(measured.tasks, {
    correct: variants.length,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(review, { disagreements: [], missingSuggestions: [] });
  // These are separate review buckets: an invented task is a disagreement;
  // an absent hand-labelled supported task is a missing suggestion.
  assert.notEqual(review.disagreements, review.missingSuggestions);
});

test("checks negation sentence boundaries and excluded-object attachment separately", () => {
  const spill = entry(
    "negation-sentence-boundary",
    "Does not summarize private messages. Summarizes meeting notes.",
  );
  const attachment = entry(
    "supported-verb-excluded-object",
    "Does not summarize private messages, but summarizes meeting notes.",
  );
  const spillResult = inferFields(spill).tasks?.value ?? [];
  const attachmentResult = inferFields(attachment).tasks?.value ?? [];

  assert.deepEqual(spillResult, [task("summarize", "meeting notes")]);
  assert.deepEqual(attachmentResult, []);
  assert.ok(
    !attachmentResult.some((item) => item.object.includes("private messages")),
    "the supported verb must not be attached to the excluded object",
  );
  assert.deepEqual(
    reviewTaskSuggestions([
      {
        id: "supported-verb-excluded-object",
        description: attachment.description,
        expected: [task("summarize", "meeting notes")],
      },
    ]),
    {
      disagreements: [],
      missingSuggestions: [
        {
          fixture: "supported-verb-excluded-object",
          task: task("summarize", "meeting notes"),
        },
      ],
    },
  );
});

test("stated fields and source tags remain category precedence controls", () => {
  const stated = entry(
    "stated-category-control",
    "Does not audit credentials, cannot deploy servers, and never edit code. Checks invoice totals.",
    { category: marked("research-and-search") },
  );
  const tagged = entry(
    "source-tag-control",
    "Does not audit credentials, cannot deploy servers, and never edit code. Checks invoice totals.",
    { sourceTags: ["security vulnerability"] },
  );

  assert.deepEqual(inferFields(stated).category, marked("research-and-search"));
  assert.deepEqual(
    inferFields(tagged).category,
    marked("security", "worked-out"),
  );
});

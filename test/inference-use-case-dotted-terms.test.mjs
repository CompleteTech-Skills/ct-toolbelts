import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:dotted-use-case-example",
  name: "item",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("keeps filename, version, and compact product dots in use cases", () => {
  const result = inferFields(
    entry({
      description:
        "Use when converting report.csv to JSON. Use when checking Node.js 22.19 apps. Use when validating ASP.NET Core projects.",
    }),
  );
  assert.deepEqual(
    result.useCases,
    marked(
      [
        "converting report.csv to JSON",
        "checking Node.js 22.19 apps",
        "validating ASP.NET Core projects",
      ],
      "worked-out",
    ),
  );
});

test("keeps sentence and newline boundaries, including after a decimal", () => {
  const result = inferFields(
    entry({
      description:
        "Use when comparing version 1.5. Use when exporting report.csv.\nUse when checking Node.js.",
    }),
  );
  assert.deepEqual(
    result.useCases,
    marked(
      ["comparing version 1.5", "exporting report.csv", "checking Node.js"],
      "worked-out",
    ),
  );
});

test("keeps terminal punctuation, negation, deduplication, and the five item limit", () => {
  const result = inferFields(
    entry({
      description:
        "Use when converting report.csv! Use when converting report.csv? Never use this skill when deleting backups. Use when checking Node.js. Use when auditing v2.1. Use when scanning archive.tar.gz. Use when reviewing data. Use when writing notes.txt.",
    }),
  );
  assert.deepEqual(
    result.useCases,
    marked(
      [
        "converting report.csv",
        "checking Node.js",
        "auditing v2.1",
        "scanning archive.tar.gz",
        "reviewing data",
      ],
      "worked-out",
    ),
  );
});

test("refreshes an inferred value and preserves an explicitly stated value", () => {
  const original = inferFields(
    entry({ description: "Use when converting old.csv to JSON." }),
  );
  const refreshed = inferFields({
    ...original,
    description: "Use when converting report.csv to JSON.",
  });
  assert.deepEqual(
    refreshed.useCases,
    marked(["converting report.csv to JSON"], "worked-out"),
  );

  const stated = inferFields({
    ...refreshed,
    useCases: marked(["a source supplied scenario"]),
  });
  assert.deepEqual(stated.useCases, marked(["a source supplied scenario"]));
});

test("use case filter finds the complete dotted phrase", () => {
  const inferred = inferFields(
    entry({ description: "Use when converting report.csv to JSON." }),
  );
  const result = searchIndex([inferred], {
    filters: { useCase: "converting report.csv to JSON" },
  });
  assert.equal(result.total, 1);
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ["skill:dotted-use-case-example"],
  );
});

test("keeps a sentence boundary before a closing quote", () => {
  const inferred = inferFields(
    entry({
      description:
        "“Use when converting files.” Never use when deleting backups.’",
    }),
  );
  assert.deepEqual(
    inferred.useCases,
    marked(["converting files"], "worked-out"),
  );

  const result = searchIndex([inferred], {
    filters: { useCase: "deleting backups" },
  });
  assert.equal(result.total, 0);
});

test("stops before unspaced positive and negated use-when clauses", () => {
  const positive = inferFields(
    entry({
      description: "Use when reviewing changes.Use when deleting backups.",
    }),
  );
  assert.deepEqual(
    positive.useCases,
    marked(["reviewing changes", "deleting backups"], "worked-out"),
  );

  const negated = inferFields(
    entry({
      description:
        "Use when reviewing changes.Never use when deleting backups.",
    }),
  );
  assert.deepEqual(
    negated.useCases,
    marked(["reviewing changes"], "worked-out"),
  );
  const result = searchIndex([negated], {
    filters: { useCase: "deleting backups" },
  });
  assert.equal(result.total, 0);
});

test("stops before unspaced lowercase negations already rejected by inference", () => {
  const negations = [
    "do not",
    "does not",
    "should not",
    "must not",
    "can not",
    "will not",
    "may not",
    "would not",
    "could not",
    "shall not",
    "shouldn't",
    "mustn't",
    "wouldn't",
    "couldn't",
    "doesn’t",
    "shan't",
    "won't",
    "cannot",
    "can’t",
    "can't",
    "don’t",
    "don't",
    "doesn't",
  ];

  for (const negation of negations) {
    const inferred = inferFields(
      entry({
        description: `Use when reviewing changes.${negation} use this skill when deleting backups.`,
      }),
    );
    assert.deepEqual(
      inferred.useCases,
      marked(["reviewing changes"], "worked-out"),
      negation,
    );
    const result = searchIndex([inferred], {
      filters: { useCase: "deleting backups" },
    });
    assert.equal(result.total, 0, negation);
  }
});

test("stops before unspaced capitalized sentences", () => {
  const positive = inferFields(
    entry({
      description: "Use when reviewing changes.Do not delete backups.",
    }),
  );
  assert.deepEqual(
    positive.useCases,
    marked(["reviewing changes"], "worked-out"),
  );

  const negated = inferFields(
    entry({
      description:
        "Use when reviewing changes.Never use this skill when deleting backups.",
    }),
  );
  assert.deepEqual(
    negated.useCases,
    marked(["reviewing changes"], "worked-out"),
  );
  const result = searchIndex([negated], {
    filters: { useCase: "deleting backups" },
  });
  assert.equal(result.total, 0);
});

test("stops before unspaced lowercase, acronym, and single-letter sentences", () => {
  const descriptions = [
    "Use when reviewing changes.do not delete backups.",
    "Use when reviewing changes.AI models should not delete backups.",
    "Use when reviewing changes.I never delete backups.",
  ];

  for (const description of descriptions) {
    const inferred = inferFields(entry({ description }));
    assert.deepEqual(
      inferred.useCases,
      marked(["reviewing changes"], "worked-out"),
      description,
    );
    const result = searchIndex([inferred], {
      filters: { useCase: "delete backups" },
    });
    assert.equal(result.total, 0, description);
  }
});

test("keeps dotted terms and resumes matching after quoted sentence punctuation", () => {
  const inferred = inferFields(
    entry({
      description:
        "Use when converting report.csv to JSON.” Use when checking Node.js 22.19 apps.",
    }),
  );
  assert.deepEqual(
    inferred.useCases,
    marked(
      ["converting report.csv to JSON", "checking Node.js 22.19 apps"],
      "worked-out",
    ),
  );
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

/**
 * Synthetic hand-labelled fixture measuring how existing inferFields rules
 * handle listings with one input and several alternative output formats.
 *
 * HOLD pending #183. Inference policy is intentionally unchanged.
 * This fixture is synthetic and MUST NOT be treated as accuracy on real listings.
 */
const FIXTURE_PROVENANCE = {
  dataKind: "synthetic-hand-labelled",
  realListingBenchmark: false,
  note: "Synthetic hand-labelled pairs for measuring existing inferFields behavior only; not accuracy on real listings.",
};

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });
const workedOut = (value) => ({ value, origin: "worked-out" });

const makeEntry = (id, description, tasks) => ({
  id,
  name: "format-helper",
  description,
  kind: { value: "skill", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});

const taskKey = (item) =>
  `${item.verb.toLowerCase()}::${item.object.trim().toLowerCase()}`;

function evaluateCase(item) {
  const snapshot = structuredClone(item.entry);
  const result = inferFields(item.entry);
  assert.deepEqual(
    item.entry,
    snapshot,
    `inferFields must not mutate entry ${item.id}`,
  );

  const inferred = result.tasks?.value ?? [];
  const origin = result.tasks?.origin ?? null;
  const expectedKeys = new Set(item.expectedTasks.map(taskKey));
  const unsupportedKeys = new Set(item.unsupportedDirections.map(taskKey));
  const inferredKeys = new Set(inferred.map(taskKey));

  const matchedExpected = item.expectedTasks.filter((t) =>
    inferredKeys.has(taskKey(t)),
  );
  const omittedTargets = item.expectedTasks.filter(
    (t) => !inferredKeys.has(taskKey(t)),
  );
  const unsupportedEmitted = inferred.filter((t) =>
    unsupportedKeys.has(taskKey(t)),
  );
  const extraUnlabelled = inferred.filter(
    (t) => !expectedKeys.has(taskKey(t)) && !unsupportedKeys.has(taskKey(t)),
  );
  const exactMatch =
    omittedTargets.length === 0 &&
    unsupportedEmitted.length === 0 &&
    extraUnlabelled.length === 0;

  return {
    id: item.id,
    family: item.family,
    variant: item.variant,
    origin,
    inferred,
    matchedExpected,
    omittedTargets,
    unsupportedEmitted,
    extraUnlabelled,
    exactMatch,
    expectedDisagreement: item.expectedDisagreement ?? null,
    statedPreserved:
      item.entry.tasks?.origin === "stated"
        ? origin === "stated" &&
          assert.deepEqual(inferred, item.entry.tasks.value) === undefined
        : null,
  };
}

function buildAlternativeConversionFixture() {
  return [
    // --- Family A: CSV -> JSON or XML ---
    {
      id: "csv-concise-or",
      family: "csv-json-xml",
      variant: "concise-alternatives",
      entry: makeEntry("csv-concise-or", "Convert CSV to JSON or XML."),
      expectedTasks: [
        task("convert", "CSV to JSON"),
        task("convert", "CSV to XML"),
      ],
      unsupportedDirections: [
        task("convert", "JSON to CSV"),
        task("convert", "XML to CSV"),
        task("convert", "JSON to XML"),
        task("convert", "XML to JSON"),
      ],
      expectedDisagreement: {
        kind: "unsplit-alternative-targets",
        observedInferred: [task("convert", "CSV to JSON or XML")],
        omittedCount: 2,
        unsupportedCount: 0,
        extraCount: 1,
        note: "Existing rule keeps 'CSV to JSON or XML' as one object instead of splitting into two target tasks.",
      },
    },
    {
      id: "csv-two-sentences",
      family: "csv-json-xml",
      variant: "two-sentences",
      entry: makeEntry(
        "csv-two-sentences",
        "Convert CSV to JSON. Convert CSV to XML.",
      ),
      expectedTasks: [
        task("convert", "CSV to JSON"),
        task("convert", "CSV to XML"),
      ],
      unsupportedDirections: [
        task("convert", "JSON to CSV"),
        task("convert", "XML to CSV"),
        task("convert", "JSON to XML"),
        task("convert", "XML to JSON"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "csv-reversed-concise-or",
      family: "csv-json-xml",
      variant: "reversed-concise",
      entry: makeEntry(
        "csv-reversed-concise-or",
        "Convert JSON or XML to CSV.",
      ),
      expectedTasks: [
        task("convert", "JSON to CSV"),
        task("convert", "XML to CSV"),
      ],
      unsupportedDirections: [
        task("convert", "CSV to JSON"),
        task("convert", "CSV to XML"),
      ],
      expectedDisagreement: {
        kind: "unsplit-alternative-sources",
        observedInferred: [task("convert", "JSON or XML to CSV")],
        omittedCount: 2,
        unsupportedCount: 0,
        extraCount: 1,
        note: "Existing rule keeps 'JSON or XML to CSV' as one unsplit object.",
      },
    },
    {
      id: "csv-reversed-two-sentences",
      family: "csv-json-xml",
      variant: "reversed-two-sentences",
      entry: makeEntry(
        "csv-reversed-two-sentences",
        "Convert JSON to CSV. Convert XML to CSV.",
      ),
      expectedTasks: [
        task("convert", "JSON to CSV"),
        task("convert", "XML to CSV"),
      ],
      unsupportedDirections: [
        task("convert", "CSV to JSON"),
        task("convert", "CSV to XML"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "csv-example-paren",
      family: "csv-json-xml",
      variant: "second-format-example-paren",
      entry: makeEntry(
        "csv-example-paren",
        "Convert CSV to JSON (such as XML).",
      ),
      expectedTasks: [task("convert", "CSV to JSON")],
      unsupportedDirections: [
        task("convert", "CSV to XML"),
        task("convert", "XML to CSV"),
        task("convert", "JSON to CSV"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "csv-example-comma-clause",
      family: "csv-json-xml",
      variant: "second-format-example-clause",
      entry: makeEntry(
        "csv-example-comma-clause",
        "Convert CSV to JSON, such as XML.",
      ),
      expectedTasks: [task("convert", "CSV to JSON")],
      unsupportedDirections: [
        task("convert", "CSV to XML"),
        task("convert", "XML to CSV"),
        task("convert", "JSON to CSV"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "csv-example-inline-like",
      family: "csv-json-xml",
      variant: "second-format-example-inline",
      entry: makeEntry(
        "csv-example-inline-like",
        "Convert CSV to JSON like XML.",
      ),
      expectedTasks: [task("convert", "CSV to JSON")],
      unsupportedDirections: [
        task("convert", "CSV to XML"),
        task("convert", "XML to CSV"),
      ],
      expectedDisagreement: {
        kind: "example-format-absorbed-into-object",
        observedInferred: [task("convert", "CSV to JSON like XML")],
        omittedCount: 1,
        unsupportedCount: 0,
        extraCount: 1,
        note: "Without parentheses or a comma, 'like XML' is absorbed into the task object.",
      },
    },
    {
      id: "csv-example-separate-sentence",
      family: "csv-json-xml",
      variant: "second-format-example-sentence",
      entry: makeEntry(
        "csv-example-separate-sentence",
        "Convert CSV to JSON. For example, convert XML to JSON is unsupported.",
      ),
      expectedTasks: [task("convert", "CSV to JSON")],
      unsupportedDirections: [
        task("convert", "XML to JSON"),
        task("convert", "CSV to XML"),
        task("convert", "XML to CSV"),
      ],
      expectedDisagreement: null,
    },

    // --- Family B: Markdown -> HTML or PDF ---
    {
      id: "md-concise-or",
      family: "markdown-html-pdf",
      variant: "concise-alternatives",
      entry: makeEntry("md-concise-or", "Convert Markdown to HTML or PDF."),
      expectedTasks: [
        task("convert", "Markdown to HTML"),
        task("convert", "Markdown to PDF"),
      ],
      unsupportedDirections: [
        task("convert", "HTML to Markdown"),
        task("convert", "PDF to Markdown"),
      ],
      expectedDisagreement: {
        kind: "unsplit-alternative-targets",
        observedInferred: [task("convert", "Markdown to HTML or PDF")],
        omittedCount: 2,
        unsupportedCount: 0,
        extraCount: 1,
        note: "Existing rule keeps 'Markdown to HTML or PDF' as one unsplit object.",
      },
    },
    {
      id: "md-two-sentences",
      family: "markdown-html-pdf",
      variant: "two-sentences",
      entry: makeEntry(
        "md-two-sentences",
        "Convert Markdown to HTML. Convert Markdown to PDF.",
      ),
      expectedTasks: [
        task("convert", "Markdown to HTML"),
        task("convert", "Markdown to PDF"),
      ],
      unsupportedDirections: [
        task("convert", "HTML to Markdown"),
        task("convert", "PDF to Markdown"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "md-reversed-two-sentences",
      family: "markdown-html-pdf",
      variant: "reversed-two-sentences",
      entry: makeEntry(
        "md-reversed-two-sentences",
        "Convert HTML to Markdown. Convert PDF to Markdown.",
      ),
      expectedTasks: [
        task("convert", "HTML to Markdown"),
        task("convert", "PDF to Markdown"),
      ],
      unsupportedDirections: [
        task("convert", "Markdown to HTML"),
        task("convert", "Markdown to PDF"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "md-example-paren",
      family: "markdown-html-pdf",
      variant: "second-format-example-paren",
      entry: makeEntry(
        "md-example-paren",
        "Convert Markdown to HTML (for example PDF).",
      ),
      expectedTasks: [task("convert", "Markdown to HTML")],
      unsupportedDirections: [
        task("convert", "Markdown to PDF"),
        task("convert", "PDF to Markdown"),
      ],
      expectedDisagreement: null,
    },

    // --- Family C: YAML -> JSON, TOML, or XML (comma-separated list) ---
    {
      id: "yaml-concise-comma-list",
      family: "yaml-json-toml",
      variant: "concise-alternatives-comma-list",
      entry: makeEntry(
        "yaml-concise-comma-list",
        "Convert YAML to JSON, TOML, or XML.",
      ),
      expectedTasks: [
        task("convert", "YAML to JSON"),
        task("convert", "YAML to TOML"),
        task("convert", "YAML to XML"),
      ],
      unsupportedDirections: [
        task("convert", "JSON to YAML"),
        task("convert", "TOML to YAML"),
        task("convert", "XML to YAML"),
      ],
      expectedDisagreement: {
        kind: "comma-truncates-alternative-targets",
        observedInferred: [task("convert", "YAML to JSON")],
        omittedCount: 2,
        unsupportedCount: 0,
        extraCount: 0,
        note: "Existing rule cuts the object at the first comma, omitting TOML and XML targets.",
      },
    },
    {
      id: "yaml-three-sentences",
      family: "yaml-json-toml",
      variant: "two-sentences",
      entry: makeEntry(
        "yaml-three-sentences",
        "Convert YAML to JSON. Convert YAML to TOML. Convert YAML to XML.",
      ),
      expectedTasks: [
        task("convert", "YAML to JSON"),
        task("convert", "YAML to TOML"),
        task("convert", "YAML to XML"),
      ],
      unsupportedDirections: [
        task("convert", "JSON to YAML"),
        task("convert", "TOML to YAML"),
        task("convert", "XML to YAML"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "yaml-reversed-two-sentences",
      family: "yaml-json-toml",
      variant: "reversed-two-sentences",
      entry: makeEntry(
        "yaml-reversed-two-sentences",
        "Convert JSON to YAML. Convert TOML to YAML.",
      ),
      expectedTasks: [
        task("convert", "JSON to YAML"),
        task("convert", "TOML to YAML"),
      ],
      unsupportedDirections: [
        task("convert", "YAML to JSON"),
        task("convert", "YAML to TOML"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "yaml-example-paren",
      family: "yaml-json-toml",
      variant: "second-format-example-paren",
      entry: makeEntry(
        "yaml-example-paren",
        "Convert YAML to JSON (like TOML).",
      ),
      expectedTasks: [task("convert", "YAML to JSON")],
      unsupportedDirections: [
        task("convert", "YAML to TOML"),
        task("convert", "TOML to YAML"),
      ],
      expectedDisagreement: null,
    },

    // --- Explicit source tasks (origin: "stated") must be preserved verbatim ---
    {
      id: "stated-subset-on-concise-or",
      family: "csv-json-xml",
      variant: "explicit-stated-tasks",
      entry: makeEntry(
        "stated-subset-on-concise-or",
        "Convert CSV to JSON or XML.",
        stated([task("convert", "CSV to JSON")]),
      ),
      expectedTasks: [task("convert", "CSV to JSON")],
      unsupportedDirections: [
        task("convert", "CSV to XML"),
        task("convert", "JSON to CSV"),
        task("convert", "XML to CSV"),
      ],
      expectedDisagreement: null,
    },
    {
      id: "stated-reversed-on-forward-sentences",
      family: "markdown-html-pdf",
      variant: "explicit-stated-tasks",
      entry: makeEntry(
        "stated-reversed-on-forward-sentences",
        "Convert Markdown to HTML. Convert Markdown to PDF.",
        stated([task("convert", "HTML to Markdown")]),
      ),
      expectedTasks: [task("convert", "HTML to Markdown")],
      unsupportedDirections: [
        task("convert", "Markdown to HTML"),
        task("convert", "Markdown to PDF"),
      ],
      expectedDisagreement: null,
    },
  ];
}

test("fixture provenance marks measurements as synthetic and non-benchmark", () => {
  assert.equal(FIXTURE_PROVENANCE.dataKind, "synthetic-hand-labelled");
  assert.equal(FIXTURE_PROVENANCE.realListingBenchmark, false);
  assert.match(FIXTURE_PROVENANCE.note, /not accuracy on real listings/i);

  const fixture = buildAlternativeConversionFixture();
  const ids = new Set(fixture.map((item) => item.id));
  assert.equal(ids.size, fixture.length, "fixture ids must be unique");

  const variants = new Set(fixture.map((item) => item.variant));
  assert.ok(variants.has("concise-alternatives"));
  assert.ok(variants.has("two-sentences"));
  assert.ok(variants.has("reversed-concise"));
  assert.ok(variants.has("reversed-two-sentences"));
  assert.ok(variants.has("second-format-example-paren"));
  assert.ok(variants.has("second-format-example-clause"));
  assert.ok(variants.has("second-format-example-inline"));
  assert.ok(variants.has("second-format-example-sentence"));
  assert.ok(variants.has("explicit-stated-tasks"));
});

test("records reproducible disagreements for concise alternatives, comma lists, and inline examples", () => {
  const fixture = buildAlternativeConversionFixture();
  const results = fixture.map(evaluateCase);

  const disagreements = [];
  for (const result of results) {
    if (result.expectedDisagreement) {
      assert.equal(
        result.exactMatch,
        false,
        `${result.id} expected a reproducible disagreement`,
      );
      assert.equal(result.origin, "worked-out");
      assert.deepEqual(
        result.inferred,
        result.expectedDisagreement.observedInferred,
      );
      assert.equal(
        result.omittedTargets.length,
        result.expectedDisagreement.omittedCount,
      );
      assert.equal(
        result.unsupportedEmitted.length,
        result.expectedDisagreement.unsupportedCount,
      );
      assert.equal(
        result.extraUnlabelled.length,
        result.expectedDisagreement.extraCount,
      );
      disagreements.push({
        id: result.id,
        kind: result.expectedDisagreement.kind,
        inferred: result.inferred,
        omittedTargets: result.omittedTargets,
        unsupportedEmitted: result.unsupportedEmitted,
        extraUnlabelled: result.extraUnlabelled,
      });
    } else {
      assert.equal(
        result.exactMatch,
        true,
        `${result.id} should match annotations without disagreement`,
      );
      assert.equal(result.omittedTargets.length, 0);
      assert.equal(result.unsupportedEmitted.length, 0);
      assert.equal(result.extraUnlabelled.length, 0);
    }
  }

  assert.deepEqual(
    disagreements.map((d) => ({ id: d.id, kind: d.kind })),
    [
      { id: "csv-concise-or", kind: "unsplit-alternative-targets" },
      { id: "csv-reversed-concise-or", kind: "unsplit-alternative-sources" },
      {
        id: "csv-example-inline-like",
        kind: "example-format-absorbed-into-object",
      },
      { id: "md-concise-or", kind: "unsplit-alternative-targets" },
      {
        id: "yaml-concise-comma-list",
        kind: "comma-truncates-alternative-targets",
      },
    ],
  );
});

test("compares concise vs two-sentence pairings, reversed directions, and measureInference totals", () => {
  const fixture = buildAlternativeConversionFixture();
  const unstated = fixture.filter(
    (item) => item.entry.tasks?.origin !== "stated",
  );
  const results = unstated.map(evaluateCase);

  const byVariant = (variant) => results.filter((r) => r.variant === variant);

  // Two-sentence wording recovers all annotated targets with no unsupported directions.
  const twoSentenceResults = byVariant("two-sentences");
  assert.equal(twoSentenceResults.length, 3);
  assert.ok(twoSentenceResults.every((r) => r.exactMatch));

  // Reversed two-sentence wording recovers reversed targets without emitting forward directions.
  const reversedTwoSentence = byVariant("reversed-two-sentences");
  assert.equal(reversedTwoSentence.length, 3);
  assert.ok(reversedTwoSentence.every((r) => r.exactMatch));

  // Concise "or" wording keeps the unsplit phrase and omits every individual target.
  const conciseOr = byVariant("concise-alternatives");
  assert.equal(conciseOr.length, 2);
  assert.ok(conciseOr.every((r) => r.omittedTargets.length === 2));
  assert.ok(conciseOr.every((r) => r.unsupportedEmitted.length === 0));

  // Comma-separated alternative list truncates after the first target.
  const commaList = byVariant("concise-alternatives-comma-list");
  assert.equal(commaList.length, 1);
  assert.deepEqual(commaList[0].matchedExpected, [
    task("convert", "YAML to JSON"),
  ]);
  assert.deepEqual(commaList[0].omittedTargets, [
    task("convert", "YAML to TOML"),
    task("convert", "YAML to XML"),
  ]);

  // Parenthetical, comma-clause, and non-imperative separate-sentence examples do not leak targets.
  for (const variant of [
    "second-format-example-paren",
    "second-format-example-clause",
    "second-format-example-sentence",
  ]) {
    const group = byVariant(variant);
    assert.ok(group.length >= 1);
    assert.ok(group.every((r) => r.exactMatch));
  }

  // Aggregate counts via the existing measureInference helper.
  const summary = measureInference(
    unstated.map((item) => ({
      entry: item.entry,
      tasks: item.expectedTasks,
    })),
  );
  assert.deepEqual(summary.tasks, {
    correct: 11,
    wrong: 5,
    leftEmpty: 0,
    unlabelled: 0,
  });
});

test("preserves explicitly stated source tasks and replaces prior worked-out tasks", () => {
  const fixture = buildAlternativeConversionFixture();
  const statedCases = fixture.filter(
    (item) => item.entry.tasks?.origin === "stated",
  );
  assert.equal(statedCases.length, 2);

  for (const item of statedCases) {
    const result = evaluateCase(item);
    assert.equal(result.origin, "stated");
    assert.equal(result.statedPreserved, true);
    assert.equal(result.exactMatch, true);
    assert.deepEqual(result.inferred, item.entry.tasks.value);
  }

  // Prior worked-out tasks are recomputed rather than kept verbatim.
  const stale = makeEntry(
    "stale-worked-out",
    "Convert CSV to JSON. Convert CSV to XML.",
    workedOut([task("convert", "stale format to CSV")]),
  );
  const recomputed = inferFields(stale);
  assert.equal(recomputed.tasks?.origin, "worked-out");
  assert.deepEqual(recomputed.tasks?.value, [
    task("convert", "CSV to JSON"),
    task("convert", "CSV to XML"),
  ]);
});

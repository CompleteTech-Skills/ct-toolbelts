import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSyntheticDirectionExamples,
  evaluateDirectionExamples,
  formatDirectionReport,
} from "../experiments/inference-example-direction.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

function makeBaseEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    description: overrides.description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...(overrides.tasks ? { tasks: overrides.tasks } : {}),
    ...(overrides.category ? { category: overrides.category } : {}),
  };
}

test("built-in synthetic dataset covers paired directions, placements, abstention, and stated tasks", () => {
  const examples = buildSyntheticDirectionExamples();
  assert.ok(examples.length >= 24);

  const ids = new Set(examples.map((item) => item.id));
  assert.equal(ids.size, examples.length, "example ids must be unique");

  const roles = new Set(examples.map((item) => item.role));
  assert.ok(roles.has("forward"));
  assert.ok(roles.has("reversed"));
  assert.ok(roles.has("abstention"));
  assert.ok(roles.has("stated-preserved"));

  const placements = new Set(examples.map((item) => item.placement));
  assert.ok(placements.has("after-main"));
  assert.ok(placements.has("before-main"));
  assert.ok(placements.has("separate-sentence-after"));
  assert.ok(placements.has("separate-sentence-before"));

  const byPair = new Map();
  for (const item of examples) {
    if (item.role !== "forward" && item.role !== "reversed") continue;
    const entry = byPair.get(item.pairId) ?? { forward: 0, reversed: 0 };
    entry[item.role] += 1;
    byPair.set(item.pairId, entry);
  }
  assert.ok(byPair.size >= 3, "expected at least three paired families");
  for (const [pairId, counts] of byPair.entries()) {
    assert.equal(
      counts.forward,
      counts.reversed,
      `pair ${pairId} must balance forward and reversed counts`,
    );
  }
});

test("evaluateDirectionExamples reports synthetic provenance and separate task counts", () => {
  const examples = buildSyntheticDirectionExamples();
  const snapshot = structuredClone(examples);
  const report = evaluateDirectionExamples(examples);

  assert.deepEqual(
    examples,
    snapshot,
    "evaluation must not mutate input examples",
  );
  assert.equal(report.provenance.dataKind, "synthetic");
  assert.equal(report.provenance.isSynthetic, true);
  assert.equal(report.provenance.claimsRealListingAccuracy, false);
  assert.match(report.provenance.note, /real listings/i);

  assert.equal(report.totals.cases, examples.length);
  assert.equal(
    report.totals.correct,
    report.cases.reduce((sum, item) => sum + item.counts.correct, 0),
  );
  assert.equal(
    report.totals.reversed,
    report.cases.reduce((sum, item) => sum + item.counts.reversed, 0),
  );
  assert.equal(
    report.totals.extra,
    report.cases.reduce((sum, item) => sum + item.counts.extra, 0),
  );
  assert.equal(
    report.totals.missing,
    report.cases.reduce((sum, item) => sum + item.counts.missing, 0),
  );

  // Separate-sentence background clauses currently leak into inferFields output as reversed tasks.
  const separateAfter = report.byPlacement["separate-sentence-after"];
  assert.ok(separateAfter.reversed > 0);
  const separateBefore = report.byPlacement["separate-sentence-before"];
  assert.ok(separateBefore.reversed > 0);

  // Comma-delimited trailing background clause preserves the main task without emitting the inverse.
  const afterMain = report.byPlacement["after-main"];
  assert.ok(afterMain.correct > 0);
  assert.equal(afterMain.reversed, 0);

  // Leading background clause before a comma currently causes inferFields to abstain (missing).
  const beforeMain = report.byPlacement["before-main"];
  assert.ok(beforeMain.missing > 0);

  // Explicitly stated tasks must always be preserved verbatim with origin "stated".
  assert.ok(report.statedPreservation.total >= 2);
  assert.equal(
    report.statedPreservation.preserved,
    report.statedPreservation.total,
  );
  assert.equal(report.statedPreservation.altered, 0);

  // Abstention cases are tracked explicitly.
  assert.ok(report.abstention.total >= 3);
  assert.equal(
    report.abstention.abstained + report.abstention.violated,
    report.abstention.total,
  );
});

test("classifies correct, reversed, extra, and missing task pairs independently", () => {
  const custom = [
    {
      id: "mix-all-four",
      pairId: "custom",
      role: "forward",
      placement: "separate-sentence-after",
      entry: makeBaseEntry({
        id: "mix-all-four",
        name: "mixed-tool",
        description: "Convert a document to text.",
      }),
      expectedTasks: [
        { verb: "convert", object: "a document to text" },
        { verb: "extract", object: "table rows" },
      ],
      inverseTasks: [{ verb: "generate", object: "a document from text" }],
      rationale: "Synthetic fixture exercising all four bucket counts.",
    },
  ];

  const report = evaluateDirectionExamples(custom, {
    infer: (entry) => ({
      ...entry,
      tasks: {
        origin: "worked-out",
        value: [
          { verb: "convert", object: "document to text" },
          { verb: "generate", object: "a document from text" },
          { verb: "check", object: "file encoding" },
        ],
      },
    }),
  });

  assert.equal(report.totals.correct, 1);
  assert.equal(report.totals.reversed, 1);
  assert.equal(report.totals.extra, 1);
  assert.equal(report.totals.missing, 1);
  assert.equal(report.totals.exactMatches, 0);
});

test("detects reversed-only output and abstention violations", () => {
  const custom = [
    {
      id: "abstention-violation",
      pairId: "abstention",
      role: "abstention",
      placement: "none",
      entry: makeBaseEntry({
        id: "abstention-violation",
        name: "ambiguous-helper",
        description: "Generate a document from text.",
      }),
      expectedTasks: undefined,
      inverseTasks: [{ verb: "generate", object: "a document from text" }],
      rationale: "Should abstain instead of returning the background action.",
    },
    {
      id: "abstention-clean",
      pairId: "abstention",
      role: "abstention",
      placement: "none",
      entry: makeBaseEntry({
        id: "abstention-clean",
        name: "ambiguous-helper",
        description: "Accepts a document generated from text.",
      }),
      expectedTasks: undefined,
      inverseTasks: [{ verb: "generate", object: "a document from text" }],
      rationale: "Should leave tasks empty.",
    },
  ];

  const report = evaluateDirectionExamples(custom);
  assert.equal(report.abstention.total, 2);
  assert.equal(report.abstention.abstained, 1);
  assert.equal(report.abstention.violated, 1);
  assert.deepEqual(report.abstention.violatedIds, ["abstention-violation"]);

  const violated = report.cases.find(
    (item) => item.id === "abstention-violation",
  );
  assert.equal(violated.counts.reversed, 1);
  assert.equal(violated.counts.correct, 0);
  assert.equal(violated.exactMatch, false);

  const clean = report.cases.find((item) => item.id === "abstention-clean");
  assert.equal(clean.abstained, true);
  assert.equal(clean.exactMatch, true);
});

test("detects when a custom infer function fails to preserve stated tasks", () => {
  const stated = {
    origin: "stated",
    value: [{ verb: "convert", object: "a document to text" }],
  };
  const custom = [
    {
      id: "stated-check",
      pairId: "document-text",
      role: "stated-preserved",
      placement: "none",
      entry: makeBaseEntry({
        id: "stated-check",
        name: "doc-converter",
        description: "Generate a document from text.",
        tasks: stated,
      }),
      expectedTasks: stated.value,
      inverseTasks: [{ verb: "generate", object: "a document from text" }],
      rationale: "Explicitly stated task must survive inference unchanged.",
    },
  ];

  const preservedReport = evaluateDirectionExamples(custom, {
    infer: inferFields,
  });
  assert.equal(preservedReport.statedPreservation.preserved, 1);
  assert.equal(preservedReport.statedPreservation.altered, 0);

  const alteredReport = evaluateDirectionExamples(custom, {
    infer: (entry) => ({
      ...entry,
      tasks: {
        origin: "worked-out",
        value: [{ verb: "generate", object: "a document from text" }],
      },
    }),
  });
  assert.equal(alteredReport.statedPreservation.preserved, 0);
  assert.equal(alteredReport.statedPreservation.altered, 1);
  assert.deepEqual(alteredReport.statedPreservation.alteredIds, [
    "stated-check",
  ]);
});

test("rejects duplicate example ids and invalid dataKind", () => {
  const examples = buildSyntheticDirectionExamples();
  assert.throws(
    () => evaluateDirectionExamples([examples[0], examples[0]]),
    /duplicate/i,
  );
  assert.throws(() => evaluateDirectionExamples([], {}), /at least one/i);
  assert.throws(
    () =>
      evaluateDirectionExamples(examples, {
        dataKind: "production",
      }),
    /dataKind/i,
  );
});

test("formatDirectionReport includes counts and synthetic disclaimer", () => {
  const report = evaluateDirectionExamples();
  const text = formatDirectionReport(report);
  assert.match(text, /synthetic/i);
  assert.match(text, /not accuracy on real listings/i);
  assert.match(text, /correct:/i);
  assert.match(text, /reversed:/i);
  assert.match(text, /extra:/i);
  assert.match(text, /missing:/i);
  assert.match(text, /abstention:/i);
  assert.match(text, /stated preserved:/i);
});

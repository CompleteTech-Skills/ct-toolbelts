import assert from "node:assert/strict";
import test from "node:test";
import {
  explainRankingOrder,
  searchIndex,
} from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(overrides) {
  return {
    id: overrides.id ?? "skill:default",
    name: overrides.name ?? "Default Item",
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...overrides,
  };
}

function rotate(items, shift) {
  const n = items.length;
  const offset = ((shift % n) + n) % n;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

test("word found in several fields contributes only its best weight", () => {
  const entries = [
    makeEntry({
      id: "skill:multi-field",
      name: "Audit Helper",
      description: "Audit everything with audit notes.",
      category: marked("security", "stated"),
      tasks: marked([{ verb: "audit", object: "audit reports" }]),
      useCases: marked(["audit pipelines"]),
      sourceTags: ["audit", "security"],
      sourceCategories: ["audit"],
    }),
    makeEntry({
      id: "skill:desc-only",
      name: "Plain Helper",
      description: "Run an audit check.",
    }),
    makeEntry({
      id: "skill:category-tag-tie",
      name: "Plain Checker",
      sourceCategories: ["security"],
      sourceTags: ["security"],
    }),
  ];

  const auditExplanation = explainRankingOrder(
    entries,
    { text: "audit audits" },
    "skill:multi-field",
    "skill:desc-only",
  );
  assert.ok(auditExplanation);
  assert.equal(auditExplanation.mode, "text");
  assert.equal(auditExplanation.decidedBy, "weightSum");
  assert.deepEqual(auditExplanation.ordered, [
    "skill:multi-field",
    "skill:desc-only",
  ]);
  assert.ok(auditExplanation.comparison < 0);

  assert.equal(auditExplanation.first.distinctWords, 1);
  assert.equal(auditExplanation.first.weightSum, 5);
  assert.deepEqual(auditExplanation.first.wordContributions, [
    { word: "audit", field: "name", weight: 5 },
  ]);
  assert.deepEqual(auditExplanation.first.filterMatches, []);

  assert.equal(auditExplanation.second.distinctWords, 1);
  assert.equal(auditExplanation.second.weightSum, 1);
  assert.deepEqual(auditExplanation.second.wordContributions, [
    { word: "audit", field: "description", weight: 1 },
  ]);

  const tieFieldExplanation = explainRankingOrder(
    entries,
    { text: "security" },
    "skill:category-tag-tie",
    "skill:multi-field",
  );
  assert.ok(tieFieldExplanation);
  assert.equal(tieFieldExplanation.decidedBy, "id");
  assert.equal(tieFieldExplanation.first.weightSum, 2);
  assert.deepEqual(tieFieldExplanation.first.wordContributions, [
    { word: "security", field: "category", weight: 2 },
  ]);
  assert.equal(tieFieldExplanation.second.weightSum, 2);
  assert.deepEqual(tieFieldExplanation.second.wordContributions, [
    { word: "security", field: "category", weight: 2 },
  ]);
  assert.deepEqual(tieFieldExplanation.ordered, [
    "skill:category-tag-tie",
    "skill:multi-field",
  ]);
});

test("more distinct matches win even when weightSum is lower", () => {
  const entries = [
    makeEntry({
      id: "skill:one-name-hit",
      name: "PDF Runner",
    }),
    makeEntry({
      id: "skill:two-desc-hits",
      name: "Plain Helper",
      description: "Convert pdf files to clean text output.",
    }),
  ];

  const query = { text: "pdf text" };
  const result = searchIndex(entries, query);
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ["skill:two-desc-hits", "skill:one-name-hit"],
  );

  const explanation = explainRankingOrder(
    entries,
    query,
    "skill:one-name-hit",
    "skill:two-desc-hits",
  );
  assert.ok(explanation);
  assert.equal(explanation.decidedBy, "distinctWords");
  assert.ok(explanation.comparison > 0);
  assert.deepEqual(explanation.ordered, [
    "skill:two-desc-hits",
    "skill:one-name-hit",
  ]);
  assert.equal(explanation.first.distinctWords, 1);
  assert.equal(explanation.first.weightSum, 5);
  assert.equal(explanation.second.distinctWords, 2);
  assert.equal(explanation.second.weightSum, 2);
  assert.deepEqual(explanation.second.wordContributions, [
    { word: "pdf", field: "description", weight: 1 },
    { word: "text", field: "description", weight: 1 },
  ]);
});

test("exact ties follow code-unit id order and sameEntry returns zero", () => {
  const entries = [
    makeEntry({
      id: "skill:zeta",
      name: "Report Checker",
      kind: marked("skill", "stated"),
      category: marked("testing-and-quality", "stated"),
    }),
    makeEntry({
      id: "skill:alpha",
      name: "Report Checker",
      kind: marked("skill", "stated"),
      category: marked("testing-and-quality", "stated"),
    }),
  ];

  const query = { text: "report" };
  const explanation = explainRankingOrder(
    entries,
    query,
    "skill:zeta",
    "skill:alpha",
  );
  assert.ok(explanation);
  assert.equal(explanation.decidedBy, "id");
  assert.ok(explanation.comparison > 0);
  assert.deepEqual(explanation.ordered, ["skill:alpha", "skill:zeta"]);

  const selfExplanation = explainRankingOrder(
    entries,
    query,
    "skill:alpha",
    "skill:alpha",
  );
  assert.ok(selfExplanation);
  assert.equal(selfExplanation.decidedBy, "sameEntry");
  assert.equal(selfExplanation.comparison, 0);
  assert.deepEqual(selfExplanation.ordered, ["skill:alpha", "skill:alpha"]);
});

test("keeps filter evidence separate from text contributions", () => {
  const entries = [
    makeEntry({
      id: "skill:filtered-a",
      name: "Lint Helper",
      kind: marked("skill", "stated"),
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "check", object: "pdf syntax" }]),
      useCases: marked(["ci pdf validation"]),
    }),
    makeEntry({
      id: "skill:filtered-b",
      name: "PDF Helper",
      description: "Check pdf output.",
      kind: marked("skill", "stated"),
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "check", object: "pdf syntax" }]),
      useCases: marked(["ci pdf validation"]),
    }),
  ];

  const query = {
    text: "lint",
    filters: {
      kind: "skill",
      category: "testing-and-quality",
      task: "pdf syntax",
      useCase: "ci validation",
    },
  };

  const result = searchIndex(entries, query);
  assert.deepEqual(Object.keys(result).sort(), ["hidden", "hits", "total"]);
  assert.deepEqual(Object.keys(result.hits[0]).sort(), [
    "id",
    "line",
    "matched",
  ]);
  assert.equal(result.total, 1);

  const queryBoth = {
    text: "pdf",
    filters: {
      kind: "skill",
      category: "testing-and-quality",
      task: "pdf syntax",
      useCase: "ci validation",
    },
  };
  const explanation = explainRankingOrder(
    entries,
    queryBoth,
    "skill:filtered-a",
    "skill:filtered-b",
  );
  assert.ok(explanation);
  assert.equal(explanation.decidedBy, "weightSum");
  assert.equal(explanation.first.distinctWords, 1);
  assert.equal(explanation.first.weightSum, 4);
  assert.deepEqual(explanation.first.wordContributions, [
    { word: "pdf", field: "task", weight: 4 },
  ]);
  assert.deepEqual(explanation.first.filterMatches, [
    { field: "kind", word: "skill" },
    { field: "category", word: "testing-and-quality" },
    { field: "task", word: "pdf" },
    { field: "task", word: "syntax" },
    { field: "useCase", word: "ci" },
    { field: "useCase", word: "validation" },
  ]);
  assert.equal(explanation.second.distinctWords, 1);
  assert.equal(explanation.second.weightSum, 5);
  assert.deepEqual(explanation.second.wordContributions, [
    { word: "pdf", field: "name", weight: 5 },
  ]);
  assert.deepEqual(explanation.ordered, [
    "skill:filtered-b",
    "skill:filtered-a",
  ]);
});

test("filter-only browse separates filter evidence and matches code-unit id order", () => {
  const entries = [
    makeEntry({
      id: "tool:z-tool",
      name: "Z Tool",
      kind: marked("tool", "stated"),
      category: marked("security", "stated"),
    }),
    makeEntry({
      id: "tool:a-tool",
      name: "A Tool",
      kind: marked("tool", "stated"),
      category: marked("security", "stated"),
    }),
    makeEntry({
      id: "skill:excluded",
      name: "Excluded Skill",
      kind: marked("skill", "stated"),
      category: marked("security", "stated"),
    }),
  ];

  const query = { filters: { kind: "tool", category: "security" } };
  const result = searchIndex(entries, query);
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ["tool:a-tool", "tool:z-tool"],
  );

  const explanation = explainRankingOrder(
    entries,
    query,
    "tool:z-tool",
    "tool:a-tool",
  );
  assert.ok(explanation);
  assert.equal(explanation.mode, "filter-only");
  assert.equal(explanation.decidedBy, "id");
  assert.ok(explanation.comparison > 0);
  assert.deepEqual(explanation.ordered, ["tool:a-tool", "tool:z-tool"]);
  assert.equal(explanation.first.distinctWords, 0);
  assert.equal(explanation.first.weightSum, 0);
  assert.deepEqual(explanation.first.wordContributions, []);
  assert.deepEqual(explanation.first.filterMatches, [
    { field: "kind", word: "tool" },
    { field: "category", word: "security" },
  ]);
  assert.equal(explanation.second.distinctWords, 0);
  assert.equal(explanation.second.weightSum, 0);
  assert.deepEqual(explanation.second.wordContributions, []);
});

test("explained order matches searchIndex across shuffled fixture entries", () => {
  const baseEntries = [
    makeEntry({
      id: "belt:docs/pdf-kit",
      name: "PDF Toolkit",
      description: "Convert PDF files and extract text.",
      kind: marked("belt", "worked-out"),
      category: marked("documents-and-files", "worked-out"),
      tasks: marked([{ verb: "convert", object: "PDF to text" }]),
      useCases: marked(["extract searchable text from PDFs"]),
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "skill:dev/pdf-lint",
      name: "PDF Linter",
      description: "Check PDF syntax and output.",
      kind: marked("skill", "stated"),
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "validate", object: "PDF files" }]),
      useCases: marked(["ci pdf validation"]),
      sourceTags: ["lint", "pdf"],
    }),
    makeEntry({
      id: "skill:docs/pdf-a",
      name: "PDF Helper",
      description: "Read PDF pages.",
      kind: marked("skill", "stated"),
      category: marked("documents-and-files", "stated"),
    }),
    makeEntry({
      id: "skill:docs/pdf-b",
      name: "PDF Helper",
      description: "Read PDF pages.",
      kind: marked("skill", "stated"),
      category: marked("documents-and-files", "stated"),
    }),
    makeEntry({
      id: "tool:docs/text-only",
      name: "Text Cleaner",
      description: "Clean plain text notes.",
      kind: marked("tool", "stated"),
      category: marked("documents-and-files", "stated"),
    }),
  ];

  const queries = [
    { text: "pdf text", limit: 20 },
    { text: "pdf", filters: { category: "documents-and-files" }, limit: 20 },
    { filters: { category: "documents-and-files" }, limit: 20 },
  ];

  for (const query of queries) {
    const baselineOrder = searchIndex(baseEntries, query).hits.map(
      (hit) => hit.id,
    );
    assert.ok(baselineOrder.length >= 2);

    for (let shift = 0; shift < baseEntries.length; shift++) {
      const shuffled = rotate(baseEntries, shift);
      const order = searchIndex(shuffled, query).hits.map((hit) => hit.id);
      assert.deepEqual(order, baselineOrder);

      for (let i = 0; i < order.length; i++) {
        for (let j = i + 1; j < order.length; j++) {
          const forward = explainRankingOrder(
            shuffled,
            query,
            order[i],
            order[j],
          );
          const reverse = explainRankingOrder(
            shuffled,
            query,
            order[j],
            order[i],
          );
          assert.ok(forward);
          assert.ok(reverse);
          assert.deepEqual(forward.ordered, [order[i], order[j]]);
          assert.deepEqual(reverse.ordered, [order[i], order[j]]);
          assert.ok(forward.comparison < 0);
          assert.ok(reverse.comparison > 0);
          assert.equal(forward.decidedBy, reverse.decidedBy);
        }
      }
    }
  }
});

test("returns undefined for hidden, missing, or non-matching entries and rejects invalid input", () => {
  const entries = [
    makeEntry({
      id: "skill:visible",
      name: "PDF Visible",
      kind: marked("skill", "stated"),
    }),
    makeEntry({
      id: "tool:hidden",
      name: "PDF Hidden",
      kind: marked("tool", "stated"),
    }),
    makeEntry({
      id: "skill:unrelated",
      name: "Unrelated Item",
      kind: marked("skill", "stated"),
    }),
  ];

  const query = { text: "pdf", filters: { kind: "skill" } };
  assert.equal(
    explainRankingOrder(entries, query, "skill:visible", "tool:hidden"),
    undefined,
  );
  assert.equal(
    explainRankingOrder(entries, query, "skill:visible", "skill:unrelated"),
    undefined,
  );
  assert.equal(
    explainRankingOrder(entries, query, "skill:visible", "skill:missing"),
    undefined,
  );

  assert.throws(
    () => explainRankingOrder(entries, {}, "skill:visible", "skill:visible"),
    TypeError,
  );
  assert.throws(
    () =>
      explainRankingOrder(
        entries,
        { text: "pdf" },
        "skill:visible",
        /** @type {any} */ (123),
      ),
    TypeError,
  );

  const snapshot = structuredClone(entries);
  const firstCall = explainRankingOrder(
    entries,
    query,
    "skill:visible",
    "skill:visible",
  );
  assert.ok(firstCall);
  firstCall.first.wordContributions[0].weight = 999;
  firstCall.first.filterMatches[0].word = "mutated";
  const secondCall = explainRankingOrder(
    entries,
    query,
    "skill:visible",
    "skill:visible",
  );
  assert.ok(secondCall);
  assert.equal(secondCall.first.wordContributions[0].weight, 5);
  assert.equal(secondCall.first.filterMatches[0].word, "skill");
  assert.deepEqual(entries, snapshot);
});

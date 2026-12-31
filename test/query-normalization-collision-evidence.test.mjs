import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  explainQueryNormalizationCollisions,
  projectNormalizationCollisionDetails,
} from "../packages/core/src/query-normalization-collision-evidence.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? id,
    description: overrides.description,
    kind: marked(overrides.kind ?? "tool"),
    ...(overrides.category === undefined
      ? {}
      : { category: marked(overrides.category) }),
    ...(overrides.tasks === undefined
      ? {}
      : { tasks: marked(overrides.tasks) }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: marked(overrides.useCases) }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
    sources: marked(["fixture"]),
    private: false,
    mayBeSaved: true,
  };
}

test("groups full-width forms collapsed by NFKC and case normalization", () => {
  const entries = [
    entry("pdf-reader", {
      name: "PDF reader",
      description: "Inspect portable documents",
      category: "documents-and-files",
    }),
  ];
  const query = { text: "ＰＤＦ pdf" };
  const result = searchIndex(entries, query);
  assert.equal(result.hits.length, 1);

  const evidence = explainQueryNormalizationCollisions(query, result.hits[0]);
  assert.equal(evidence.scoringWordCount, 1);
  assert.equal(evidence.effectiveTokenCount, 2);
  assert.equal(evidence.normalizationCollisions.length, 1);
  assert.equal(evidence.stemmingCollisions.length, 0);

  const [group] = evidence.groups;
  assert.equal(group.scoringWord, "pdf");
  assert.equal(group.scoringKey, "pdf");
  assert.deepEqual(group.originalSpellings, ["ＰＤＦ", "pdf"]);
  assert.equal(group.collapsedByNormalization, true);
  assert.equal(group.collapsedByStemming, false);
  assert.equal(group.collapseReason, "normalization");
  assert.equal(group.status, "matched");
  assert.deepEqual(group.matchedFields, ["name"]);
  assert.deepEqual(group.spellings[0], {
    original: "ＰＤＦ",
    occurrences: 1,
    nfkc: "PDF",
    normalized: "pdf",
    steps: ["nfkc", "case"],
    changedByNfkc: true,
    changedByCase: true,
    stemmed: false,
  });
  assert.deepEqual(group.spellings[1], {
    original: "pdf",
    occurrences: 1,
    nfkc: "pdf",
    normalized: "pdf",
    steps: [],
    changedByNfkc: false,
    changedByCase: false,
    stemmed: false,
  });
  assert.match(group.explanation, /NFKC and case normalization/);
});

test("groups ligatures collapsed by NFKC normalization and preserves original text", () => {
  const entries = [
    entry("file-check", {
      name: "File checker",
      tasks: [{ verb: "check", object: "file metadata" }],
      category: "documents-and-files",
    }),
  ];
  const query = { text: "ﬁle file" };
  const result = searchIndex(entries, query);
  assert.equal(result.hits.length, 1);

  const evidence = explainQueryNormalizationCollisions(query, result.hits[0]);
  assert.equal(evidence.scoringWordCount, 1);
  const [group] = evidence.groups;
  assert.deepEqual(group.originalSpellings, ["ﬁle", "file"]);
  assert.equal(group.scoringWord, "file");
  assert.equal(group.collapseReason, "normalization");
  assert.deepEqual(group.matchedFields, ["name", "task", "category"]);
  assert.deepEqual(group.spellings[0].steps, ["nfkc"]);
  assert.equal(group.spellings[0].changedByNfkc, true);
  assert.equal(group.spellings[0].changedByCase, false);
  assert.equal(group.spellings[0].stemmed, false);
  assert.match(group.explanation, /ﬁle/);
});

test("groups composed and decomposed accents under NFKC normalization", () => {
  const composed = "caf\u00e9";
  const decomposed = "cafe\u0301";
  const entries = [
    entry("cafe-menu", {
      name: `Inspect ${composed} menu`,
      description: "Read local beverage listings",
      category: "other",
    }),
  ];
  const query = { text: `${decomposed} ${composed}` };
  const result = searchIndex(entries, query);
  assert.equal(result.hits.length, 1);

  const evidence = explainQueryNormalizationCollisions(query, result.hits[0]);
  assert.equal(evidence.scoringWordCount, 1);
  const [group] = evidence.groups;
  assert.deepEqual(group.originalSpellings, [decomposed, composed]);
  assert.equal(group.scoringWord, composed);
  assert.equal(group.collapsedByNormalization, true);
  assert.equal(group.collapsedByStemming, false);
  assert.equal(group.collapseReason, "normalization");
  assert.deepEqual(group.matchedFields, ["name"]);
  assert.equal(group.spellings[0].original, decomposed);
  assert.equal(group.spellings[0].nfkc, composed);
  assert.equal(group.spellings[0].changedByNfkc, true);
  assert.equal(group.spellings[0].changedByCase, false);
  assert.equal(group.spellings[1].original, composed);
  assert.equal(group.spellings[1].changedByNfkc, false);
});

test("treats repeated identical terms as exact repeats rather than normalization collisions", () => {
  const entries = [
    entry("pdf-merge", {
      name: "PDF merge",
      category: "documents-and-files",
    }),
  ];
  const query = { text: "pdf pdf" };
  const result = searchIndex(entries, query);
  assert.equal(result.hits.length, 1);

  const evidence = explainQueryNormalizationCollisions(query, result.hits[0]);
  assert.equal(evidence.scoringWordCount, 1);
  assert.equal(evidence.effectiveTokenCount, 2);
  assert.equal(evidence.normalizationCollisions.length, 0);
  assert.equal(evidence.stemmingCollisions.length, 0);

  const [group] = evidence.groups;
  assert.deepEqual(group.originalSpellings, ["pdf"]);
  assert.equal(group.totalOccurrences, 2);
  assert.equal(group.repeatedOccurrences, 1);
  assert.equal(group.collapsedByNormalization, false);
  assert.equal(group.collapsedByStemming, false);
  assert.equal(group.collapseReason, "none");
  assert.match(group.explanation, /exact repeat/);
});

test("distinguishes plural stemming from NFKC and case normalization", () => {
  const entries = [
    entry("file-sync", {
      name: "File sync",
      description: "Synchronize files across folders",
      category: "documents-and-files",
    }),
  ];

  const stemOnlyQuery = { text: "file files" };
  const stemOnlyResult = searchIndex(entries, stemOnlyQuery);
  const stemOnly = explainQueryNormalizationCollisions(
    stemOnlyQuery,
    stemOnlyResult.hits[0],
  );
  assert.equal(stemOnly.normalizationCollisions.length, 0);
  assert.equal(stemOnly.stemmingCollisions.length, 1);
  assert.equal(stemOnly.groups[0].collapseReason, "stemming");
  assert.equal(stemOnly.groups[0].collapsedByNormalization, false);
  assert.equal(stemOnly.groups[0].collapsedByStemming, true);
  assert.deepEqual(stemOnly.groups[0].normalizedForms, ["file", "files"]);
  assert.equal(stemOnly.groups[0].spellings[0].stemmed, false);
  assert.equal(stemOnly.groups[0].spellings[1].stemmed, true);

  const bothQuery = { text: "ﬁle file files" };
  const bothResult = searchIndex(entries, bothQuery);
  const both = explainQueryNormalizationCollisions(
    bothQuery,
    bothResult.hits[0],
  );
  assert.equal(both.normalizationCollisions.length, 1);
  assert.equal(both.stemmingCollisions.length, 1);
  assert.equal(both.groups[0].collapseReason, "normalization-and-stemming");
  assert.equal(both.groups[0].normalizationGroups.length, 2);
  assert.equal(
    both.groups[0].normalizationGroups[0].hasNormalizationCollision,
    true,
  );
  assert.deepEqual(both.groups[0].normalizationGroups[0].originalSpellings, [
    "ﬁle",
    "file",
  ]);
  assert.equal(
    both.groups[0].normalizationGroups[1].hasNormalizationCollision,
    false,
  );
  assert.deepEqual(both.groups[0].normalizationGroups[1].originalSpellings, [
    "files",
  ]);
  assert.deepEqual(both.groups[0].matchedFields, [
    "name",
    "category",
    "description",
  ]);
});

test("reports an unrelated unmatched word with empty matched fields", () => {
  const entries = [
    entry("pdf-tool", {
      name: "PDF tool",
      category: "documents-and-files",
    }),
  ];
  const query = { text: "ＰＤＦ pdf quantum" };
  const result = searchIndex(entries, query);
  assert.equal(result.hits.length, 1);

  const evidence = explainQueryNormalizationCollisions(query, result.hits[0]);
  assert.equal(evidence.scoringWordCount, 2);
  assert.equal(evidence.unmatchedGroups.length, 1);
  assert.equal(evidence.groups[0].status, "matched");
  assert.deepEqual(evidence.groups[0].matchedFields, ["name"]);
  assert.equal(evidence.groups[1].scoringWord, "quantum");
  assert.equal(evidence.groups[1].status, "unmatched");
  assert.deepEqual(evidence.groups[1].matched, []);
  assert.deepEqual(evidence.groups[1].matchedFields, []);
  assert.match(evidence.groups[1].explanation, /Unmatched on this hit/);
});

test("keeps a filter-hidden result hidden and leaves order, offsets and short lines unchanged", () => {
  const entries = [
    entry("alpha-pdf", {
      name: "Alpha PDF",
      description: "Convert PDF documents",
      category: "documents-and-files",
    }),
    entry("beta-pdf", {
      name: "Beta PDF",
      description: "Inspect PDF metadata",
      category: "documents-and-files",
    }),
    entry("gamma-security-pdf", {
      name: "Gamma PDF",
      description: "Audit PDF files",
      category: "security",
    }),
  ];

  // Filter-hidden result: wrong category hides all documents-and-files entries.
  const hiddenQuery = {
    text: "ＰＤＦ pdf",
    filters: { category: "security" },
  };
  const hiddenResult = searchIndex(entries, hiddenQuery);
  assert.equal(hiddenResult.hits.length, 1);
  assert.equal(hiddenResult.hits[0].id, "gamma-security-pdf");
  assert.equal(hiddenResult.hidden.total, 2);
  const hiddenSnapshot = structuredClone(hiddenResult);

  const projectedHidden = projectNormalizationCollisionDetails(
    hiddenQuery,
    hiddenResult,
  );
  assert.deepEqual(hiddenResult, hiddenSnapshot);
  assert.deepEqual(projectedHidden.hidden, hiddenSnapshot.hidden);
  assert.equal(projectedHidden.hits.length, 1);
  assert.equal(projectedHidden.hits[0].id, "gamma-security-pdf");

  // Paged query: order, nextOffset, total and short lines remain unchanged.
  const pagedQuery = {
    text: "ＰＤＦ pdf",
    filters: { category: "documents-and-files" },
    limit: 1,
    offset: 0,
  };
  const pagedResult = searchIndex(entries, pagedQuery);
  assert.equal(pagedResult.total, 2);
  assert.equal(pagedResult.nextOffset, 1);
  const pagedSnapshot = structuredClone(pagedResult);

  const projectedPaged = projectNormalizationCollisionDetails(
    pagedQuery,
    pagedResult,
  );
  assert.deepEqual(pagedResult, pagedSnapshot);
  assert.equal(projectedPaged.total, pagedSnapshot.total);
  assert.equal(projectedPaged.nextOffset, pagedSnapshot.nextOffset);
  assert.deepEqual(
    projectedPaged.hits.map((hit) => ({
      id: hit.id,
      line: hit.line,
      matched: hit.matched,
    })),
    pagedSnapshot.hits,
  );
});

test("rejects malformed query, hit and search result inputs", () => {
  const validHit = { id: "a", line: "a [tool]", matched: [] };
  assert.throws(
    () => explainQueryNormalizationCollisions(null, validHit),
    TypeError,
  );
  assert.throws(
    () => explainQueryNormalizationCollisions({ text: 123 }, validHit),
    TypeError,
  );
  assert.throws(
    () => explainQueryNormalizationCollisions({ text: "pdf" }, { id: "" }),
    TypeError,
  );
  assert.throws(
    () =>
      explainQueryNormalizationCollisions(
        { text: "pdf" },
        { id: "a", line: "a", matched: [{ field: "bogus", word: "pdf" }] },
      ),
    TypeError,
  );
  assert.throws(
    () => projectNormalizationCollisionDetails({ text: "pdf" }, null),
    TypeError,
  );
  assert.throws(
    () =>
      projectNormalizationCollisionDetails(
        { text: "pdf" },
        { hits: [], total: -1, hidden: { total: 0, best: [] } },
      ),
    RangeError,
  );
});

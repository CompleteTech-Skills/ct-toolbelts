import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanOneLine,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import { explainQueryWordContext } from "../packages/core/src/query-detail-word-context.ts";
import { explainQueryNormalizationCollisions } from "../packages/core/src/query-normalization-collision-evidence.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function fixtureEntry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? id,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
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
    sources: marked(["fixture"]),
    private: false,
    mayBeSaved: true,
  };
}

function uniqueMatchedFields(matched) {
  const seen = new Set();
  const out = [];
  for (const item of matched) {
    if (item.field === "kind" || seen.has(item.field)) continue;
    seen.add(item.field);
    out.push(item.field);
  }
  return out;
}

function assertExcerptPointsToOriginal(detail, description) {
  assert.equal(detail.status, "excerpt");
  assert.ok(detail.excerpt !== undefined);
  assert.ok(detail.windows !== undefined && detail.windows.length > 0);
  const cleaned = cleanOneLine(description);
  const expectedParts = detail.windows.map((window) => {
    assert.ok(window.start >= 0);
    assert.ok(window.start < window.end);
    assert.ok(window.end <= cleaned.length);
    return cleaned.slice(window.start, window.end).trim();
  });
  for (const part of expectedParts) {
    assert.ok(
      detail.excerpt.includes(part),
      `expected excerpt ${JSON.stringify(detail.excerpt)} to include original slice ${JSON.stringify(part)}`,
    );
  }
  const prefix = detail.windows[0].start > 0 ? "…" : "";
  const suffix = detail.windows.at(-1).end < cleaned.length ? "…" : "";
  assert.equal(
    detail.excerpt,
    `${prefix}${expectedParts.join(" … ")}${suffix}`,
  );
  return expectedParts;
}

test("compares normalization collisions and word context across name, description, and task fields", () => {
  const pad = "routine background indexing workflow ".repeat(7);
  const multiDescription = `${pad}verifies incoming ＰＤＦ invoices before storage and logs summaries`;
  const descOnlyDescription = `${pad}parses incoming ＰＤＦ invoices after upload checks`;
  const entries = [
    fixtureEntry("multi-field", {
      name: "ＰＤＦ Invoice Checker",
      category: "documents-and-files",
      tasks: [{ verb: "verify", object: "Ｐｄｆ invoices" }],
      description: multiDescription,
    }),
    fixtureEntry("name-only", {
      name: "Pdf Label Helper",
      category: "other",
      tasks: [{ verb: "rename", object: "local drafts" }],
      description:
        "Organizes plain local draft folders without reading binary files.",
    }),
    fixtureEntry("desc-only", {
      name: "Invoice Intake Helper",
      category: "documents-and-files",
      tasks: [{ verb: "queue", object: "uploaded bundles" }],
      description: descOnlyDescription,
    }),
  ];

  const query = { text: "ＰＤＦ pdf" };
  const result = searchIndex(entries, query);
  const wordContext = explainQueryWordContext(result, entries, {
    contextChars: 20,
    maxWindows: 3,
    maxLength: 220,
  });

  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ["multi-field", "name-only", "desc-only"],
  );
  const multiHit = result.hits[0];
  const multiCollisions = explainQueryNormalizationCollisions(query, multiHit);
  const multiDetail = wordContext.hits[0];

  assert.equal(wordContext.excerptCount, 1);
  assert.equal(wordContext.missingEntryCount, 0);
  // Word is already visible via the name field in the short hit line.
  assert.equal(multiDetail.status, "visible");
  assert.equal(multiDetail.excerpt, undefined);

  assert.equal(multiCollisions.scoringWordCount, 1);
  assert.equal(multiCollisions.effectiveTokenCount, 2);
  assert.equal(multiCollisions.normalizationCollisions.length, 1);
  assert.equal(multiCollisions.stemmingCollisions.length, 0);

  const [multiGroup] = multiCollisions.groups;
  assert.equal(multiGroup.scoringWord, "pdf");
  assert.equal(multiGroup.scoringKey, "pdf");
  assert.deepEqual(multiGroup.originalSpellings, ["ＰＤＦ", "pdf"]);
  assert.equal(multiGroup.collapseReason, "normalization");
  assert.equal(multiGroup.collapsedByNormalization, true);
  assert.equal(multiGroup.collapsedByStemming, false);
  assert.deepEqual(
    multiGroup.matchedFields,
    uniqueMatchedFields(multiHit.matched),
  );
  assert.deepEqual(
    multiGroup.matchedFields,
    uniqueMatchedFields(multiDetail.matched),
  );
  assert.deepEqual([...multiGroup.matchedFields].sort(), [
    "description",
    "name",
    "task",
  ]);

  // Second entry matches in only one field: normalization must not invent others.
  const singleHit = result.hits[1];
  const singleCollisions = explainQueryNormalizationCollisions(
    query,
    singleHit,
  );
  const singleDetail = wordContext.hits[1];
  assert.equal(singleDetail.status, "visible");
  assert.equal(singleDetail.excerpt, undefined);
  assert.deepEqual(singleCollisions.groups[0].matchedFields, ["name"]);
  assert.deepEqual(uniqueMatchedFields(singleDetail.matched), ["name"]);
  assert.deepEqual(singleHit.matched, [{ field: "name", word: "pdf" }]);

  // Third entry matches only in the clipped description: excerpt points to original text.
  const descHit = result.hits[2];
  const descCollisions = explainQueryNormalizationCollisions(query, descHit);
  const descDetail = wordContext.hits[2];
  assert.deepEqual(descCollisions.groups[0].matchedFields, ["description"]);
  assert.deepEqual(uniqueMatchedFields(descDetail.matched), ["description"]);
  const descParts = assertExcerptPointsToOriginal(
    descDetail,
    descOnlyDescription,
  );
  assert.match(descParts[0], /ＰＤＦ/);
});

test("handles compatibility symbol spellings without inventing extra matched fields", () => {
  const pad = "general warehouse catalog metadata ".repeat(7);
  const multiDescription = `${pad}records package ㎏ weights during intake review`;
  const descOnlyDescription = `${pad}converts shipped ㎏ totals for export ledgers`;
  const entries = [
    fixtureEntry("kg-all-fields", {
      name: "Measure ㎏ Batches",
      tasks: [{ verb: "weigh", object: "kg parcels" }],
      description: multiDescription,
    }),
    fixtureEntry("kg-description-only", {
      name: "Export Ledger Helper",
      tasks: [{ verb: "format", object: "ledger rows" }],
      description: descOnlyDescription,
    }),
    fixtureEntry("kg-task-only", {
      name: "Archive Assistant",
      tasks: [{ verb: "store", object: "kg manifests" }],
      description: "Stores plain manifest indexes in chronological folders.",
    }),
  ];

  const query = { text: "㎏ kg" };
  const result = searchIndex(entries, query);
  const wordContext = explainQueryWordContext(result, entries, {
    contextChars: 20,
    maxWindows: 3,
    maxLength: 220,
  });

  assert.equal(result.hits.length, 3);
  assert.equal(wordContext.excerptCount, 1);

  for (let i = 0; i < result.hits.length; i += 1) {
    const hit = result.hits[i];
    const detail = wordContext.hits[i];
    const collisions = explainQueryNormalizationCollisions(query, hit);
    assert.equal(collisions.normalizationCollisions.length, 1);
    assert.equal(collisions.groups[0].scoringWord, "kg");
    assert.deepEqual(collisions.groups[0].originalSpellings, ["㎏", "kg"]);
    assert.deepEqual(collisions.groups[0].spellings[0].steps, ["nfkc"]);
    assert.deepEqual(
      collisions.groups[0].matchedFields,
      uniqueMatchedFields(detail.matched),
    );
  }

  const byId = new Map(wordContext.hits.map((hit) => [hit.id, hit]));
  const descOnly = byId.get("kg-description-only");
  assert.deepEqual(uniqueMatchedFields(descOnly.matched), ["description"]);
  const descParts = assertExcerptPointsToOriginal(
    descOnly,
    descOnlyDescription,
  );
  assert.match(descParts[0], /㎏/);

  const taskOnly = byId.get("kg-task-only");
  assert.deepEqual(uniqueMatchedFields(taskOnly.matched), ["task"]);
  assert.equal(taskOnly.status, "explanation");
  assert.equal(taskOnly.excerpt, undefined);
  assert.deepEqual(
    taskOnly.explanation.matches.map((match) => ({
      field: match.field,
      word: match.word,
      reason: match.reason,
    })),
    [{ field: "task", word: "kg", reason: "omitted-field" }],
  );
});

test("recovers distinct original spellings for repeated terms with different surrounding words", () => {
  const startPad = "initial catalog preparation notes ".repeat(5);
  const midPadA = "unrelated staging queue comments ".repeat(7);
  const midPadB = "secondary retention audit remarks ".repeat(7);
  const endPad = "closing archive cleanup summary ".repeat(5);
  const description = [
    `${startPad}early intake checks ＰＤＦ headers`,
    `${midPadA}middle stage reviews pdf margins`,
    `${midPadB}final export signs Ｐｄｆ manifests${endPad}`,
  ].join(" ");

  const entries = [
    fixtureEntry("repeated-spellings", {
      name: "Document Pipeline",
      description,
    }),
  ];

  const query = { text: "ＰＤＦ pdf" };
  const result = searchIndex(entries, query);
  const collisions = explainQueryNormalizationCollisions(query, result.hits[0]);
  const context = explainQueryWordContext(result, entries, {
    contextChars: 18,
    maxWindows: 3,
    maxLength: 260,
  });

  assert.equal(collisions.scoringWordCount, 1);
  assert.equal(collisions.effectiveTokenCount, 2);
  assert.equal(collisions.groups[0].repeatedOccurrences, 0);
  assert.deepEqual(collisions.groups[0].matchedFields, ["description"]);

  const parts = assertExcerptPointsToOriginal(context.hits[0], description);
  assert.equal(parts.length, 3);
  assert.match(parts[0], /intake.*ＰＤＦ/);
  assert.match(parts[1], /stage.*pdf/);
  assert.match(parts[2], /export.*Ｐｄｆ/);
});

test("distinguishes combined normalization and stemming from exact repeats", () => {
  const pad = "routine background preparation steps ".repeat(7);
  const description = `${pad}exports signed pdfs to local archive folders`;
  const entries = [
    fixtureEntry("combined-entry", {
      name: "Archive Exporter",
      description,
    }),
  ];

  const combinedQuery = { text: "ＰＤＦ pdf PDFs" };
  const combinedResult = searchIndex(entries, combinedQuery);
  const combinedCollisions = explainQueryNormalizationCollisions(
    combinedQuery,
    combinedResult.hits[0],
  );
  const combinedContext = explainQueryWordContext(combinedResult, entries, {
    contextChars: 20,
  });

  assert.equal(combinedCollisions.scoringWordCount, 1);
  assert.equal(combinedCollisions.effectiveTokenCount, 3);
  assert.equal(combinedCollisions.normalizationCollisions.length, 1);
  assert.equal(combinedCollisions.stemmingCollisions.length, 1);
  assert.equal(
    combinedCollisions.groups[0].collapseReason,
    "normalization-and-stemming",
  );
  assert.deepEqual(combinedCollisions.groups[0].normalizedForms, [
    "pdf",
    "pdfs",
  ]);
  const parts = assertExcerptPointsToOriginal(
    combinedContext.hits[0],
    description,
  );
  assert.match(parts[0], /pdfs/);

  const exactRepeatQuery = { text: "pdf pdf" };
  const exactRepeatResult = searchIndex(entries, exactRepeatQuery);
  const exactRepeatCollisions = explainQueryNormalizationCollisions(
    exactRepeatQuery,
    exactRepeatResult.hits[0],
  );
  assert.equal(exactRepeatCollisions.groups[0].collapseReason, "none");
  assert.equal(exactRepeatCollisions.groups[0].repeatedOccurrences, 1);
  assert.equal(exactRepeatCollisions.normalizationCollisions.length, 0);
  assert.equal(exactRepeatCollisions.stemmingCollisions.length, 0);
});

test("preserves deterministic ranking and details across later pages and reversed input order", () => {
  const pad = "background catalog indexing notes ".repeat(7);
  const entries = [
    fixtureEntry("delta", {
      name: "Delta ＰＤＦ Tool",
      tasks: [{ verb: "read", object: "pdf files" }],
      description: `${pad}extracts Ｐｄｆ tables cleanly`,
    }),
    fixtureEntry("alpha", {
      name: "Alpha Pdf Tool",
      tasks: [{ verb: "check", object: "ＰＤＦ headers" }],
      description: `${pad}validates pdf structure reliably`,
    }),
    fixtureEntry("charlie", {
      name: "Charlie Utility",
      description: `${pad}inspects ＰＤＦ bookmarks on demand`,
    }),
    fixtureEntry("bravo", {
      name: "Bravo Ｐｄｆ Helper",
      description: "Simple helper with no repeated body text.",
    }),
    fixtureEntry("echo", {
      name: "Echo Assistant",
      tasks: [{ verb: "archive", object: "ＰＤＦ bundles" }],
      description: "Handles plain archive metadata only.",
    }),
  ];

  const runPaged = (inputEntries) => {
    const queryBase = { text: "ＰＤＦ pdf", limit: 2 };
    const pages = [];
    let offset = 0;
    while (offset !== undefined) {
      const query = { ...queryBase, offset };
      const result = searchIndex(inputEntries, query);
      const wordContext = explainQueryWordContext(result, inputEntries, {
        contextChars: 18,
      });
      const collisions = result.hits.map((hit) =>
        explainQueryNormalizationCollisions(query, hit),
      );
      pages.push({ result, wordContext, collisions });
      offset = result.nextOffset;
    }
    return pages;
  };

  const forwardSnapshot = structuredClone(entries);
  const forwardPages = runPaged(entries);
  const reversedPages = runPaged([...entries].reverse());

  assert.deepEqual(entries, forwardSnapshot);
  assert.equal(forwardPages.length, 3);
  assert.equal(forwardPages[0].result.total, 5);
  assert.equal(forwardPages[0].result.nextOffset, 2);
  assert.equal(forwardPages[1].result.nextOffset, 4);
  assert.equal(forwardPages[2].result.nextOffset, undefined);

  const seenIds = forwardPages.flatMap((page) =>
    page.result.hits.map((hit) => hit.id),
  );
  assert.equal(new Set(seenIds).size, 5);
  assert.deepEqual(seenIds.slice(0, 3), ["alpha", "bravo", "delta"]);

  // Verify page 2 details point back to the original descriptions.
  const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
  for (const page of forwardPages) {
    for (let i = 0; i < page.wordContext.hits.length; i += 1) {
      const detail = page.wordContext.hits[i];
      const collision = page.collisions[i];
      assert.deepEqual(
        collision.groups[0].matchedFields,
        uniqueMatchedFields(detail.matched),
      );
      if (detail.status === "excerpt") {
        assertExcerptPointsToOriginal(
          detail,
          entriesById.get(detail.id).description,
        );
      }
    }
  }

  assert.deepEqual(reversedPages, forwardPages);
});

import assert from "node:assert/strict";
import test from "node:test";
import { rankBelts, searchBelts } from "../packages/core/src/belt-search.ts";

const SHARED_NAME = "Billing Desk";

function makeEntry(overrides = {}) {
  return {
    id: overrides.id ?? "belt:example",
    name: overrides.name ?? SHARED_NAME,
    kind: overrides.kind ?? { value: "belt", origin: "stated" },
    sources: overrides.sources ?? {
      value: ["https://example.test/belt"],
      origin: "stated",
    },
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description !== undefined
      ? { description: overrides.description }
      : {}),
    ...(overrides.tasks !== undefined ? { tasks: overrides.tasks } : {}),
    ...(overrides.useCases !== undefined
      ? { useCases: overrides.useCases }
      : {}),
  };
}

function makeCandidate(source, entryOverrides = {}) {
  return { source, entry: makeEntry(entryOverrides) };
}

function makeCompleteEntry(id, useCaseOrigin = "worked-out") {
  return makeEntry({
    id,
    name: SHARED_NAME,
    description: "Monthly bookkeeping helper",
    tasks: {
      value: [{ verb: "audit", object: "invoice totals" }],
      origin: "stated",
    },
    useCases: {
      value: ["Export tax summaries for quarterly filings"],
      origin: useCaseOrigin,
    },
  });
}

function makeSplitEntry(id) {
  return makeEntry({
    id,
    name: SHARED_NAME,
    description: "Monthly bookkeeping helper",
    tasks: {
      value: [{ verb: "audit", object: "tax summaries" }],
      origin: "stated",
    },
    useCases: {
      value: ["Export invoice totals for quarterly filings"],
      origin: "worked-out",
    },
  });
}

test("task and worked-out use case satisfy successive needs while a split phrase does not match", () => {
  const needs = ["audit invoice totals", "export tax summaries"];
  const complete = makeCandidate("saved", {
    ...makeCompleteEntry("belt:saved-complete", "worked-out"),
  });
  const split = makeCandidate("saved", {
    ...makeSplitEntry("belt:saved-split"),
  });

  const ranked = rankBelts(needs, [split, complete]);
  assert.deepEqual(
    ranked.map((m) => m.candidate.entry.id),
    ["belt:saved-complete"],
  );
  assert.equal(ranked[0].covers, true);
  assert.deepEqual(ranked[0].matched, [
    "audit invoice totals",
    "export tax summaries",
  ]);
  assert.deepEqual(ranked[0].missing, []);
  assert.deepEqual(ranked[0].candidate.entry.useCases, {
    value: ["Export tax summaries for quarterly filings"],
    origin: "worked-out",
  });
  assert.equal(ranked[0].candidate.entry.tasks.origin, "stated");
});

test("a single requested phrase split across task and use case is rejected", async () => {
  const singlePhrase = ["audit quarterly invoices"];
  const split = makeCandidate("imported", {
    id: "belt:imported-split-single",
    name: SHARED_NAME,
    description: "Bookkeeping helper",
    tasks: {
      value: [{ verb: "audit", object: "quarterly" }],
      origin: "stated",
    },
    useCases: {
      value: ["Archive invoices"],
      origin: "worked-out",
    },
  });

  assert.deepEqual(rankBelts(singlePhrase, [split]), []);

  const result = await searchBelts({
    needs: singlePhrase,
    local: async () => [split],
    publicBelts: async () => [],
  });
  assert.equal(result.next, "single-items");
  assert.deepEqual(result.matches, []);
  assert.equal(result.publicUnavailable, false);
  assert.match(result.message, /no belt fits/i);
  assert.match(result.message, /single items/i);
});

test("source precedence orders identical-name complete matches saved, imported, public", () => {
  const needs = ["audit invoice totals", "export tax summaries"];
  const saved = {
    source: "saved",
    entry: makeCompleteEntry("belt:z-saved", "worked-out"),
  };
  const imported = {
    source: "imported",
    entry: makeCompleteEntry("belt:m-imported", "worked-out"),
  };
  const pub = {
    source: "public",
    entry: makeCompleteEntry("belt:a-public", "stated"),
  };

  // All entries share the same name; IDs sort opposite to source precedence.
  assert.equal(saved.entry.name, imported.entry.name);
  assert.equal(imported.entry.name, pub.entry.name);

  for (const order of [
    [pub, imported, saved],
    [imported, pub, saved],
    [saved, pub, imported],
  ]) {
    const ranked = rankBelts(needs, order);
    assert.deepEqual(
      ranked.map((m) => m.candidate.entry.id),
      ["belt:z-saved", "belt:m-imported", "belt:a-public"],
    );
    assert.deepEqual(
      ranked.map((m) => m.candidate.source),
      ["saved", "imported", "public"],
    );
    assert.ok(ranked.every((m) => m.covers && m.missing.length === 0));
  }
});

test("searchBelts offers complete matches first, then falls back to partial matches after removal", async () => {
  const needs = ["audit invoice totals", "export tax summaries"];

  const savedComplete = {
    source: "saved",
    entry: makeCompleteEntry("belt:z-saved-full", "worked-out"),
  };
  const importedComplete = {
    source: "imported",
    entry: makeCompleteEntry("belt:m-imported-full", "worked-out"),
  };
  const publicComplete = makeCompleteEntry("belt:a-public-full", "stated");

  const savedPartial = makeCandidate("saved", {
    id: "belt:saved-partial-task",
    name: SHARED_NAME,
    tasks: {
      value: [{ verb: "audit", object: "invoice totals" }],
      origin: "stated",
    },
    useCases: {
      value: ["Prepare meeting notes"],
      origin: "stated",
    },
  });
  const importedPartial = makeCandidate("imported", {
    id: "belt:imported-partial-use-case",
    name: SHARED_NAME,
    tasks: {
      value: [{ verb: "organize", object: "receipts" }],
      origin: "stated",
    },
    useCases: {
      value: ["Export tax summaries for quarterly filings"],
      origin: "worked-out",
    },
  });
  const publicPartial = makeEntry({
    id: "belt:public-partial-task",
    name: SHARED_NAME,
    tasks: {
      value: [{ verb: "audit", object: "invoice totals" }],
      origin: "stated",
    },
  });
  const splitOnly = makeCandidate("saved", makeSplitEntry("belt:saved-split"));

  const withComplete = await searchBelts({
    needs,
    local: async () => [
      splitOnly,
      importedPartial,
      savedPartial,
      importedComplete,
      savedComplete,
    ],
    publicBelts: async () => [publicPartial, publicComplete],
  });

  assert.equal(withComplete.next, "offer-belt");
  assert.equal(withComplete.publicUnavailable, false);
  assert.deepEqual(
    withComplete.matches.map((m) => m.candidate.entry.id),
    [
      "belt:z-saved-full",
      "belt:m-imported-full",
      "belt:a-public-full",
      "belt:saved-partial-task",
      "belt:imported-partial-use-case",
      "belt:public-partial-task",
    ],
  );
  assert.deepEqual(
    withComplete.matches.slice(0, 3).map((m) => m.covers),
    [true, true, true],
  );
  assert.deepEqual(
    withComplete.matches.slice(3).map((m) => m.covers),
    [false, false, false],
  );
  assert.equal(
    withComplete.matches[0].candidate.entry.useCases.origin,
    "worked-out",
  );
  assert.equal(withComplete.matches[0].candidate.entry.tasks.origin, "stated");
  assert.match(withComplete.message, /3 matching belts covering the job/i);

  // Remove all complete entries: search must fall back to partial matches.
  const withoutComplete = await searchBelts({
    needs,
    local: async () => [splitOnly, importedPartial, savedPartial],
    publicBelts: async () => [publicPartial],
  });

  assert.equal(withoutComplete.next, "offer-partial");
  assert.equal(withoutComplete.publicUnavailable, false);
  assert.deepEqual(
    withoutComplete.matches.map((m) => m.candidate.entry.id),
    [
      "belt:saved-partial-task",
      "belt:imported-partial-use-case",
      "belt:public-partial-task",
    ],
  );
  assert.deepEqual(withoutComplete.matches[0].matched, [
    "audit invoice totals",
  ]);
  assert.deepEqual(withoutComplete.matches[0].missing, [
    "export tax summaries",
  ]);
  assert.deepEqual(withoutComplete.matches[1].matched, [
    "export tax summaries",
  ]);
  assert.deepEqual(withoutComplete.matches[1].missing, [
    "audit invoice totals",
  ]);
  assert.deepEqual(withoutComplete.matches[1].candidate.entry.useCases, {
    value: ["Export tax summaries for quarterly filings"],
    origin: "worked-out",
  });
  assert.deepEqual(withoutComplete.matches[2].matched, [
    "audit invoice totals",
  ]);
  assert.deepEqual(withoutComplete.matches[2].missing, [
    "export tax summaries",
  ]);
  assert.match(
    withoutComplete.message,
    /Top saved-first match "Billing Desk" is missing: export tax summaries\./,
  );
  assert.doesNotMatch(withoutComplete.message, /closest/i);
});

test("offline fallback preserves local worked-out use case provenance when publicBelts fails", async () => {
  const needs = ["audit invoice totals", "export tax summaries"];
  const importedUseCaseOnly = makeCandidate("imported", {
    id: "belt:imported-use-case",
    name: SHARED_NAME,
    tasks: {
      value: [{ verb: "archive", object: "receipts" }],
      origin: "stated",
    },
    useCases: {
      value: ["Export tax summaries for quarterly filings"],
      origin: "worked-out",
    },
  });

  const result = await searchBelts({
    needs,
    local: async () => [importedUseCaseOnly],
    publicBelts: async () => {
      throw new Error("offline");
    },
  });

  assert.equal(result.publicUnavailable, true);
  assert.equal(result.next, "offer-partial");
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].candidate.source, "imported");
  assert.deepEqual(result.matches[0].matched, ["export tax summaries"]);
  assert.deepEqual(result.matches[0].missing, ["audit invoice totals"]);
  assert.deepEqual(result.matches[0].candidate.entry.useCases, {
    value: ["Export tax summaries for quarterly filings"],
    origin: "worked-out",
  });
  assert.match(result.message, /public belts are unavailable/i);
});

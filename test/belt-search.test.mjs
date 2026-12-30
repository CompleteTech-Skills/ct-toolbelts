import assert from "node:assert/strict";
import test from "node:test";
import { rankBelts, searchBelts } from "../packages/core/src/belt-search.ts";

function makeEntry(overrides = {}) {
  return {
    id: overrides.id ?? "belt:example",
    name: overrides.name ?? "Example belt",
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
    ...(overrides.sourceTags !== undefined
      ? { sourceTags: overrides.sourceTags }
      : {}),
  };
}

function makeCandidate(source, entryOverrides = {}) {
  return { source, entry: makeEntry(entryOverrides) };
}

test("ranks a saved covering belt before an imported or public covering belt", () => {
  const needs = ["review pull requests", "run tests"];
  const pub = makeCandidate("public", {
    id: "belt:a-public",
    name: "Alpha Public",
    tasks: {
      value: [
        { verb: "review", object: "pull requests" },
        { verb: "run", object: "tests" },
      ],
      origin: "stated",
    },
  });
  const imported = makeCandidate("imported", {
    id: "belt:b-imported",
    name: "Beta Imported",
    tasks: {
      value: [
        { verb: "review", object: "pull requests" },
        { verb: "run", object: "tests" },
      ],
      origin: "stated",
    },
  });
  const saved = makeCandidate("saved", {
    id: "belt:z-saved",
    name: "Zulu Saved",
    tasks: {
      value: [
        { verb: "review", object: "pull requests" },
        { verb: "run", object: "tests" },
      ],
      origin: "stated",
    },
  });

  const ranked = rankBelts(needs, [pub, imported, saved]);
  assert.deepEqual(
    ranked.map((m) => m.candidate.source),
    ["saved", "imported", "public"],
  );
  assert.ok(ranked.every((m) => m.covers));
  assert.ok(ranked.every((m) => m.missing.length === 0));
});

test("ranks a covering public belt before a partial saved belt", () => {
  const needs = ["review pull requests", "run tests"];
  const savedPartial = makeCandidate("saved", {
    id: "belt:saved-partial",
    name: "Saved Partial",
    tasks: {
      value: [{ verb: "review", object: "pull requests" }],
      origin: "stated",
    },
  });
  const publicFull = makeCandidate("public", {
    id: "belt:public-full",
    name: "Public Full",
    tasks: {
      value: [
        { verb: "review", object: "pull requests" },
        { verb: "run", object: "tests" },
      ],
      origin: "stated",
    },
  });

  const ranked = rankBelts(needs, [savedPartial, publicFull]);
  assert.deepEqual(
    ranked.map((m) => m.candidate.entry.id),
    ["belt:public-full", "belt:saved-partial"],
  );
  assert.equal(ranked[0].covers, true);
  assert.equal(ranked[1].covers, false);
});

test("partial message identifies the saved-first match without calling it closest", async () => {
  const needs = ["convert pdf", "summarize report", "send email"];
  const partial = makeCandidate("saved", {
    id: "belt:docs",
    name: "Docs Helper",
    tasks: {
      value: [{ verb: "convert", object: "pdf files" }],
      origin: "stated",
    },
  });
  const betterCoverage = makeEntry({
    id: "belt:office",
    name: "Office Kit",
    tasks: {
      value: [
        { verb: "convert", object: "pdf files" },
        { verb: "summarize", object: "reports" },
      ],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs,
    local: async () => [partial],
    publicBelts: async () => [betterCoverage],
  });

  assert.equal(result.next, "offer-partial");
  assert.equal(result.publicUnavailable, false);
  assert.equal(result.matches.length, 2);
  assert.equal(result.matches[0].covers, false);
  assert.equal(result.matches[0].candidate.entry.id, "belt:docs");
  assert.deepEqual(result.matches[0].matched, ["convert pdf"]);
  assert.deepEqual(result.matches[0].missing, [
    "summarize report",
    "send email",
  ]);
  assert.match(result.message, /Top saved-first match "Docs Helper"/);
  assert.match(result.message, /summarize report/i);
  assert.match(result.message, /send email/i);
  assert.doesNotMatch(result.message, /closest/i);
  assert.deepEqual(result.matches[1].missing, ["send email"]);
});

test("with no saved belts, returns public belts as ordinary public belts", async () => {
  const starter = makeEntry({
    id: "belt:starter-git",
    name: "Starter Git",
    description: "Starter belt for git workflows and pull requests",
    sourceTags: ["starter"],
    tasks: {
      value: [{ verb: "review", object: "pull requests" }],
      origin: "stated",
    },
  });
  const regular = makeEntry({
    id: "belt:alpha-git",
    name: "Alpha Git",
    tasks: {
      value: [{ verb: "review", object: "pull requests" }],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs: ["review pull requests"],
    local: async () => [],
    publicBelts: async () => [starter, regular],
  });

  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicUnavailable, false);
  assert.deepEqual(
    result.matches.map((m) => m.candidate.source),
    ["public", "public"],
  );
  // Plain name order puts Alpha Git before Starter Git; starter gets no special rank.
  assert.deepEqual(
    result.matches.map((m) => m.candidate.entry.id),
    ["belt:alpha-git", "belt:starter-git"],
  );
  assert.doesNotMatch(result.message, /starter|trusted|recommended/i);
});

test("when no belt fits, says so and moves to single items", async () => {
  const unrelated = makeEntry({
    id: "belt:images",
    name: "Image Tools",
    tasks: {
      value: [{ verb: "resize", object: "images" }],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs: ["deploy kubernetes cluster"],
    local: async () => [],
    publicBelts: async () => [unrelated],
  });

  assert.deepEqual(result.matches, []);
  assert.equal(result.next, "single-items");
  assert.equal(result.publicUnavailable, false);
  assert.match(result.message, /no belt fits/i);
  assert.match(result.message, /single items/i);
});

test("works offline for saved belts when publicBelts fails", async () => {
  const saved = makeCandidate("saved", {
    id: "belt:local",
    name: "Local Belt",
    tasks: {
      value: [{ verb: "lint", object: "typescript" }],
      origin: "stated",
    },
  });

  const result = await searchBelts({
    needs: ["lint typescript"],
    local: async () => [saved],
    publicBelts: async () => {
      throw new Error("network unavailable");
    },
  });

  assert.equal(result.publicUnavailable, true);
  assert.equal(result.next, "offer-belt");
  assert.deepEqual(
    result.matches.map((m) => m.candidate.entry.id),
    ["belt:local"],
  );
});

test("rejects when local() fails", async () => {
  await assert.rejects(
    () =>
      searchBelts({
        needs: ["lint typescript"],
        local: async () => {
          throw new Error("local index unreadable");
        },
        publicBelts: async () => [],
      }),
    /local index unreadable/,
  );
});

test("produces stable order regardless of input order using plain string comparison", () => {
  const needs = ["format code", "check types", "run tests"];
  const c1 = makeCandidate("public", {
    id: "belt:a",
    name: "B",
    tasks: {
      value: [{ verb: "format", object: "code" }],
      origin: "stated",
    },
  });
  const c2 = makeCandidate("public", {
    id: "belt:b",
    name: "a",
    tasks: {
      value: [{ verb: "format", object: "code" }],
      origin: "stated",
    },
  });
  const c3 = makeCandidate("public", {
    id: "belt:c",
    name: "a",
    tasks: {
      value: [{ verb: "format", object: "code" }],
      origin: "stated",
    },
  });
  const c4 = makeCandidate("public", {
    id: "belt:more",
    name: "z",
    tasks: {
      value: [
        { verb: "format", object: "code" },
        { verb: "check", object: "types" },
      ],
      origin: "stated",
    },
  });

  // In plain UTF-16 code unit order: "B" (66) < "a" (97).
  const expectedIds = ["belt:more", "belt:a", "belt:b", "belt:c"];
  const orders = [
    [c1, c2, c3, c4],
    [c4, c3, c2, c1],
    [c2, c4, c1, c3],
    [c3, c1, c4, c2],
  ];

  for (const order of orders) {
    assert.deepEqual(
      rankBelts(needs, order).map((m) => m.candidate.entry.id),
      expectedIds,
    );
  }
});

test("does not match when a need's words are spread over two tasks", () => {
  const belt = makeCandidate("saved", {
    id: "belt:split",
    name: "Helper",
    description: "Various utilities",
    tasks: {
      value: [
        { verb: "convert", object: "images" },
        { verb: "extract", object: "pdf" },
      ],
      origin: "stated",
    },
  });

  assert.deepEqual(rankBelts(["convert pdf"], [belt]), []);
});

test("ignores non-belt entries", () => {
  const skill = makeCandidate("saved", {
    id: "skill:one",
    name: "Convert PDF",
    kind: { value: "skill", origin: "stated" },
  });
  const tool = makeCandidate("public", {
    id: "tool:two",
    name: "Convert PDF",
    kind: { value: "tool", origin: "stated" },
  });
  const belt = makeCandidate("public", {
    id: "belt:three",
    name: "Convert PDF",
    kind: { value: "belt", origin: "stated" },
  });

  const ranked = rankBelts(["convert pdf"], [skill, tool, belt]);
  assert.deepEqual(
    ranked.map((m) => m.candidate.entry.id),
    ["belt:three"],
  );
});

test("normalizes NFKC, case, punctuation, stop words, and simple plurals", () => {
  const belt = makeCandidate("saved", {
    id: "belt:norm",
    name: "ＰＤＦ Class",
    useCases: {
      value: ["Extract text from scanned reports!"],
      origin: "worked-out",
    },
    description: "Run automated test suites.",
  });

  const ranked = rankBelts(
    ["the pdfs class", "extract text report", "suite", "the and of"],
    [belt],
  );

  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].covers, true);
  assert.deepEqual(ranked[0].matched, [
    "the pdfs class",
    "extract text report",
    "suite",
  ]);
});

test("keeps words ending in ss intact and ignores empty needs", () => {
  const belt = makeCandidate("saved", {
    id: "belt:ss",
    name: "Access Pass",
    description: "Manage access tokens",
  });

  assert.equal(rankBelts(["access"], [belt]).length, 1);
  assert.deepEqual(rankBelts(["", "the and", "!!!"], [belt]), []);
  assert.deepEqual(rankBelts([], [belt]), []);
});

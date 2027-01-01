import assert from "node:assert/strict";
import test from "node:test";
import { compareRankingTermRemoval } from "../packages/core/src/query-ranking-term-removal.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry({
  id,
  name,
  description = "",
  tasks,
  useCases,
  category = "security",
}) {
  return {
    id,
    name,
    kind: marked("skill"),
    sources: marked(["synthetic"]),
    category: marked(category),
    description,
    ...(tasks === undefined ? {} : { tasks: marked(tasks) }),
    ...(useCases === undefined ? {} : { useCases: marked(useCases) }),
    private: false,
    mayBeSaved: true,
  };
}

function allIds(entries, query) {
  const ids = [];
  let offset = 0;
  while (true) {
    const page = searchIndex(entries, { ...query, limit: 2, offset });
    ids.push(...page.hits.map(({ id }) => id));
    if (page.nextOffset === undefined) return ids;
    offset = page.nextOffset;
  }
}

test("reports per-word reversals, ties, lost matches, and unchanged order", () => {
  const entries = [
    entry({ id: "skill:a", name: "alpha beta gamma" }),
    entry({ id: "skill:0", name: "alpha gamma" }),
    entry({ id: "skill:c", name: "beta" }),
    entry({ id: "skill:z", name: "alpha beta" }),
  ];
  const result = compareRankingTermRemoval(
    entries,
    { text: "ALPHAS alpha beta beta gamma", filters: { kind: "skill" } },
    "skill:a",
    "skill:0",
  );

  assert.deepEqual(result.words, ["ALPHAS", "beta", "gamma"]);
  assert.deepEqual(result.baseline.ordered, ["skill:a", "skill:0"]);
  assert.deepEqual(
    result.removals.map(({ word, effect }) => ({ word, effect })),
    [
      { word: "ALPHAS", effect: "unchanged-order" },
      { word: "beta", effect: "id-tie" },
      { word: "gamma", effect: "unchanged-order" },
    ],
  );

  const tie = compareRankingTermRemoval(
    entries,
    { text: "alpha beta" },
    "skill:a",
    "skill:z",
  );
  assert.equal(tie.removals[0].effect, "id-tie");
  assert.deepEqual(tie.removals[0].comparison.ordered, ["skill:a", "skill:z"]);

  const lost = compareRankingTermRemoval(
    entries,
    { text: "alpha beta" },
    "skill:a",
    "skill:c",
  );
  assert.equal(lost.removals[1].effect, "lost-match");
  assert.deepEqual(lost.removals[1].lostIds, ["skill:c"]);
});

test("reports a lead reversal when the omitted word carried the other lead", () => {
  const entries = [
    entry({
      id: "skill:first",
      name: "beta",
      description: "alpha",
    }),
    entry({
      id: "skill:second",
      name: "alpha",
      useCases: ["beta"],
    }),
  ];
  const result = compareRankingTermRemoval(
    entries,
    { text: "alpha beta" },
    "skill:first",
    "skill:second",
  );
  assert.deepEqual(result.baseline.ordered, ["skill:second", "skill:first"]);
  assert.equal(result.removals[0].effect, "lead-reversal");
  assert.deepEqual(result.removals[0].comparison.ordered, [
    "skill:first",
    "skill:second",
  ]);
});

test("keeps task versus description weights and filters fixed on removal", () => {
  const entries = [
    entry({
      id: "skill:task",
      name: "Plain Helper",
      tasks: [{ verb: "audit", object: "reports" }],
    }),
    entry({
      id: "skill:description",
      name: "Plain Tool",
      description: "audit reports",
    }),
    entry({
      id: "skill:wrong-kind",
      name: "audit reports",
      category: "testing-and-quality",
    }),
  ];
  const query = { text: "audit reports", filters: { category: "security" } };
  const result = compareRankingTermRemoval(
    entries,
    query,
    "skill:task",
    "skill:description",
  );
  assert.deepEqual(result.baseline.ordered, [
    "skill:task",
    "skill:description",
  ]);
  assert.deepEqual(
    result.removals.map(({ effect }) => effect),
    ["unchanged-order", "unchanged-order"],
  );
  assert.equal(
    result.removals[0].comparison.first.filterMatches[0].word,
    "security",
  );
  assert.equal(result.removals[1].comparison.mode, "text");
});

test("reports filter-only remainder and no eligible matches distinctly", () => {
  const entries = [
    entry({ id: "skill:a", name: "alpha", category: "security" }),
    entry({ id: "skill:b", name: "beta", category: "security" }),
    entry({ id: "skill:c", name: "alpha", category: "testing-and-quality" }),
  ];
  const withFilter = compareRankingTermRemoval(
    entries,
    { text: "alpha", filters: { category: "security" } },
    "skill:a",
    "skill:b",
  );
  assert.equal(withFilter.removals[0].remainder, "filter-only");
  assert.equal(withFilter.removals[0].effect, "id-tie");
  assert.equal(withFilter.removals[0].comparison.mode, "filter-only");

  const noFilter = compareRankingTermRemoval(
    entries,
    { text: "alpha" },
    "skill:a",
    "skill:c",
  );
  assert.equal(noFilter.removals[0].remainder, "no-eligible-search");
  assert.equal(noFilter.removals[0].effect, "lost-match");
  assert.deepEqual(noFilter.removals[0].lostIds, ["skill:a", "skill:c"]);
});

test("treats empty filter objects and empty filter text as no eligible search", () => {
  const entries = [
    entry({ id: "skill:a", name: "alpha" }),
    entry({ id: "skill:b", name: "alpha beta" }),
  ];

  for (const filters of [{}, { task: "" }, { useCase: "" }]) {
    const result = compareRankingTermRemoval(
      entries,
      { text: "alpha", filters },
      "skill:a",
      "skill:b",
    );

    assert.equal(result.removals[0].remainder, "no-eligible-search");
    assert.equal(result.removals[0].effect, "lost-match");
    assert.deepEqual(result.removals[0].lostIds, ["skill:a", "skill:b"]);
  }
});

test("only reports IDs that matched before a query word was removed", () => {
  const entries = [
    entry({ id: "skill:a", name: "alpha" }),
    entry({ id: "skill:z", name: "gamma" }),
    entry({ id: "skill:b", name: "beta" }),
  ];

  const noEligibleSearch = compareRankingTermRemoval(
    entries,
    { text: "alpha" },
    "skill:a",
    "skill:z",
  );
  assert.deepEqual(noEligibleSearch.removals[0].lostIds, ["skill:a"]);
  assert.equal(noEligibleSearch.removals[0].effect, "lost-match");

  const neverMatched = compareRankingTermRemoval(
    entries,
    { text: "alpha beta" },
    "skill:a",
    "skill:z",
  );
  assert.deepEqual(neverMatched.removals[0].lostIds, ["skill:a"]);
  assert.equal(neverMatched.removals[0].effect, "lost-match");
  assert.deepEqual(neverMatched.removals[1].lostIds, []);
  assert.equal(neverMatched.removals[1].effect, "not-comparable");
});

test("matches fresh full searches when input entries are reordered and IDs are off page", () => {
  const entries = Array.from({ length: 7 }, (_, index) =>
    entry({
      id: `skill:${index}`,
      name: index === 0 ? "alpha beta" : index === 6 ? "alpha" : "beta",
    }),
  );
  const query = { text: "alpha beta", limit: 2 };
  const expectedIds = allIds(entries, query);
  assert.ok(expectedIds.indexOf("skill:0") >= 0);
  assert.ok(expectedIds.indexOf("skill:6") >= 0);
  const original = compareRankingTermRemoval(
    entries,
    query,
    "skill:0",
    "skill:6",
  );
  const reordered = compareRankingTermRemoval(
    entries.toReversed(),
    query,
    "skill:0",
    "skill:6",
  );
  assert.deepEqual(reordered, original);

  const afterOmission = { text: "beta", limit: 2 };
  assert.deepEqual(
    allIds(entries.toReversed(), afterOmission),
    allIds(entries, afterOmission),
  );
  assert.equal(original.removals[0].effect, "lost-match");
  for (const removal of original.removals) {
    const freshIds = allIds(entries.toReversed(), {
      text: removal.remainingText,
      limit: 2,
    });
    if (removal.comparison === undefined) {
      assert.ok(!freshIds.includes("skill:6"));
      continue;
    }
    assert.ok(
      freshIds.indexOf(removal.comparison.ordered[0]) <
        freshIds.indexOf(removal.comparison.ordered[1]),
    );
  }
});

test("does not claim an order when either comparison is unavailable", () => {
  const entries = [entry({ id: "skill:a", name: "alpha beta" })];
  for (const missing of ["skill:nope", "skill:unmatched"]) {
    const candidates = [
      ...entries,
      entry({ id: "skill:unmatched", name: "gamma" }),
    ];
    const result = compareRankingTermRemoval(
      candidates,
      { text: "alpha beta" },
      "skill:a",
      missing,
    );
    assert.equal(result.baseline, undefined);
    assert.deepEqual(
      result.removals.map(({ effect }) => effect),
      ["not-comparable", "not-comparable"],
    );
  }
  const empty = compareRankingTermRemoval(
    entries,
    { text: "alpha" },
    "skill:x",
    "skill:y",
  );
  assert.equal(empty.removals[0].effect, "not-comparable");
  assert.deepEqual(empty.removals[0].lostIds, []);
});

test("removes distinct literal CJK and Thai words independently", () => {
  for (const [plural, singular] of [
    ["東京s", "東京"],
    ["ไทยs", "ไทย"],
  ]) {
    const entries = [
      entry({ id: "skill:a", name: plural }),
      entry({ id: "skill:b", name: singular }),
    ];
    const result = compareRankingTermRemoval(
      entries,
      { text: `${plural} ${singular}` },
      "skill:a",
      "skill:b",
    );
    assert.deepEqual(result.words, [plural, singular]);
    assert.deepEqual(
      result.removals.map(({ remainingText }) => remainingText),
      [singular, plural],
    );
    for (const removal of result.removals) {
      assert.equal(removal.remainder, "text");
      const ids = allIds(entries, { text: removal.remainingText });
      assert.deepEqual(
        removal.lostIds,
        ["skill:a", "skill:b"].filter((id) => !ids.includes(id)),
      );
    }
    assert.deepEqual(result.removals[0].lostIds, []);
  }
});

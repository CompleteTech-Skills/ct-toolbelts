import assert from "node:assert/strict";
import test from "node:test";
import {
  explainRankingOrder,
  searchIndex,
} from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry({ id, category, description, provider, tasks }) {
  return {
    id,
    name: "Audit Helper",
    kind: marked("skill"),
    sources: marked(["synthetic"]),
    category: marked(category),
    description,
    provider: marked(provider),
    ...(tasks === undefined ? {} : { tasks: marked(tasks) }),
    private: false,
    mayBeSaved: true,
  };
}

const cohort = [
  entry({
    id: "skill:a-one",
    category: "testing-and-quality",
    description: "Unmatched amber notes",
    provider: "Provider North",
  }),
  entry({
    id: "skill:b-two",
    category: "security",
    description: "Unmatched birch notes",
    provider: "Provider South",
  }),
  entry({
    id: "skill:c-three",
    category: "testing-and-quality",
    description: "Unmatched copper notes",
    provider: "Provider East",
  }),
  entry({
    id: "skill:d-four",
    category: "security",
    description: "Unmatched denim notes",
    provider: "Provider West",
  }),
  entry({
    id: "skill:e-five",
    category: "testing-and-quality",
    description: "Unmatched elm notes",
    provider: "Provider Central",
  }),
  entry({
    id: "skill:f-six",
    category: "security",
    description: "Unmatched frost notes",
    provider: "Provider Coastal",
  }),
];

function allPages(entries, query) {
  const pages = [];
  let offset = 0;
  while (true) {
    const page = searchIndex(entries, { ...query, offset });
    pages.push(page);
    if (page.nextOffset === undefined) return pages;
    offset = page.nextOffset;
  }
}

test("stable shortlist ties, stronger evidence, and filtered identities survive shuffling", () => {
  const query = { text: "audit", limit: 2 };
  const expectedIds = cohort.map(({ id }) => id);
  const pages = allPages(cohort, query);

  assert.deepEqual(
    pages.map((page) => page.hits.map((hit) => hit.id)),
    [expectedIds.slice(0, 2), expectedIds.slice(2, 4), expectedIds.slice(4)],
  );
  assert.deepEqual(
    pages.map((page) => page.nextOffset),
    [2, 4, undefined],
  );
  for (const page of pages) {
    for (const hit of page.hits) {
      assert.deepEqual(hit.matched, [{ field: "name", word: "audit" }]);
    }
  }

  const shuffled = [
    cohort[4],
    cohort[1],
    cohort[5],
    cohort[0],
    cohort[3],
    cohort[2],
  ];
  assert.deepEqual(allPages(shuffled, query), pages);

  const byId = new Map(cohort.map((item) => [item.id, item]));
  const tieExplanation = explainRankingOrder(
    cohort,
    query,
    "skill:d-four",
    "skill:b-two",
  );
  assert.equal(tieExplanation.decidedBy, "id");
  assert.deepEqual(tieExplanation.ordered, ["skill:b-two", "skill:d-four"]);
  assert.deepEqual(tieExplanation.first.wordContributions, [
    { word: "audit", field: "name", weight: 5 },
  ]);
  assert.deepEqual(tieExplanation.second.wordContributions, [
    { word: "audit", field: "name", weight: 5 },
  ]);
  assert.notEqual(
    byId.get("skill:b-two").description,
    byId.get("skill:d-four").description,
  );
  assert.notEqual(
    byId.get("skill:b-two").provider.value,
    byId.get("skill:d-four").provider.value,
  );

  const stronger = entry({
    id: "skill:z-stronger",
    category: "testing-and-quality",
    description: "Unmatched violet notes",
    provider: "Provider Inland",
    tasks: [{ verb: "review", object: "audit results" }],
  });
  const twoWordQuery = { text: "audit review", limit: 2 };
  const strongerPages = allPages([...cohort, stronger], twoWordQuery);
  assert.equal(strongerPages[0].hits[0].id, stronger.id);
  assert.deepEqual(strongerPages[0].hits[0].matched, [
    { field: "name", word: "audit" },
    { field: "task", word: "audit" },
    { field: "task", word: "review" },
  ]);
  assert.equal(strongerPages[0].nextOffset, 2);
  const distinctWordsExplanation = explainRankingOrder(
    [...cohort, stronger],
    twoWordQuery,
    stronger.id,
    cohort[0].id,
  );
  assert.equal(distinctWordsExplanation.decidedBy, "distinctWords");
  assert.deepEqual(distinctWordsExplanation.ordered, [
    stronger.id,
    cohort[0].id,
  ]);

  const filteredQuery = {
    text: "audit",
    filters: { category: "testing-and-quality" },
    limit: 2,
  };
  const filtered = searchIndex([...cohort, stronger], filteredQuery);
  assert.deepEqual(
    filtered.hits.map((hit) => hit.id),
    ["skill:a-one", "skill:c-three"],
  );
  assert.equal(filtered.total, 4);
  assert.equal(filtered.nextOffset, 2);
  assert.deepEqual(
    filtered.hits.map((hit) => hit.matched),
    [
      [
        { field: "category", word: "testing-and-quality" },
        { field: "name", word: "audit" },
      ],
      [
        { field: "category", word: "testing-and-quality" },
        { field: "name", word: "audit" },
      ],
    ],
  );
  assert.equal(filtered.hidden.total, 3);
  assert.deepEqual(
    filtered.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [
      { id: "skill:b-two", hiddenBy: ["category"] },
      { id: "skill:d-four", hiddenBy: ["category"] },
      { id: "skill:f-six", hiddenBy: ["category"] },
    ],
  );
  assert.deepEqual(
    searchIndex([...cohort, stronger].toReversed(), filteredQuery),
    filtered,
  );
});

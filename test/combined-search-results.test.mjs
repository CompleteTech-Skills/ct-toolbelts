import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl,
  scores: [],
  ...overrides,
});

function source(name, results, more = false, delay = 0, completed = []) {
  return {
    source: name,
    async search() {
      await new Promise((resolve) => setTimeout(resolve, delay));
      completed.push(name);
      return { ok: true, results, more };
    },
  };
}

async function search(sources, completed = []) {
  const found = await searchAllSources(
    sources,
    { text: "skill" },
    {
      timeLimitMs: 100,
    },
  );
  return { combined: combineSearchResults(found), completed };
}

test("combines merged listings and preserves source attribution and paging", async () => {
  const makeSources = (reverse, completed) => [
    source(
      "alpha",
      [
        listing("alpha", "https://alpha.example/shared", {
          repo: "github.com/team/shared",
          path: "skills/shared",
        }),
      ],
      true,
      reverse ? 5 : 40,
      completed,
    ),
    source(
      "beta",
      [
        listing("beta", "https://beta.example/shared", {
          repo: "github.com/team/shared",
          path: "skills/shared",
        }),
      ],
      false,
      reverse ? 15 : 30,
      completed,
    ),
    source(
      "gamma",
      [
        listing("gamma", "https://gamma.example/shared", {
          repo: "github.com/team/shared",
          path: "skills/shared",
        }),
      ],
      true,
      reverse ? 25 : 20,
      completed,
    ),
    source(
      "elsewhere",
      [
        listing("elsewhere", "https://elsewhere.example/shared", {
          repo: "github.com/other/shared",
          path: "skills/shared",
        }),
      ],
      false,
      reverse ? 35 : 10,
      completed,
    ),
    source(
      "hidden",
      [
        listing("hidden", "https://hidden.example/shared", {
          contentHash: "a".repeat(64),
        }),
      ],
      false,
      reverse ? 45 : 5,
      completed,
    ),
    source(
      "known-hash",
      [
        listing("known-hash", "https://known.example/shared", {
          repo: "github.com/team/shared",
          path: "skills/shared",
          contentHash: "a".repeat(64),
        }),
      ],
      false,
      reverse ? 55 : 2,
      completed,
    ),
    {
      source: "slow",
      search: () => new Promise(() => {}),
    },
  ];

  const forwardCompletion = [];
  const reversedCompletion = [];
  const forward = (await search(makeSources(false, forwardCompletion)))
    .combined;
  const reverseCompletion = (
    await search(makeSources(true, reversedCompletion))
  ).combined;

  assert.deepEqual(forward, reverseCompletion);
  assert.deepEqual(forwardCompletion, [
    "known-hash",
    "hidden",
    "elsewhere",
    "gamma",
    "beta",
    "alpha",
  ]);
  assert.deepEqual(reversedCompletion, [
    "alpha",
    "beta",
    "gamma",
    "elsewhere",
    "hidden",
    "known-hash",
  ]);
  assert.equal(forward.results.length, 2);

  const shared = forward.results.find(
    (result) => result.origin?.repo === "github.com/team/shared",
  );
  assert.ok(shared);
  assert.deepEqual(shared.foundOn, [
    "alpha",
    "beta",
    "gamma",
    "hidden",
    "known-hash",
  ]);
  assert.equal(shared.listings.length, 5);
  assert.equal(
    shared.id,
    forward.results.find((result) =>
      result.listings.some((item) => item.source === "alpha"),
    )?.id,
  );
  assert.deepEqual(forward.moreSources, ["alpha", "gamma"]);
  assert.deepEqual(forward.skipped, [
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  const namesake = forward.results.find(
    (result) => result.origin?.repo === "github.com/other/shared",
  );
  assert.ok(namesake);
  assert.notEqual(shared.id, namesake.id);
  assert.deepEqual(namesake.foundOn, ["elsewhere"]);
});

test("keeps unresolved origins distinct and uses merged IDs for selection", () => {
  const combined = combineSearchResults({
    found: [
      {
        source: "catalog",
        results: [listing("catalog", "https://catalog.example/unknown")],
        more: false,
      },
    ],
    skipped: [],
  });

  assert.equal(combined.results.length, 1);
  assert.equal(combined.results[0].origin, null);
  assert.match(combined.results[0].id, /^listing-[0-9a-f]{16}$/);
  assert.equal(combined.results[0].listings[0].source, "catalog");
});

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

function source(name, results, more = false) {
  let complete;
  return {
    source: name,
    search: () =>
      new Promise((resolve) => {
        complete = () => resolve({ ok: true, results, more });
      }),
    complete: () => complete(),
  };
}

async function search(sources, completionOrder) {
  const foundPromise = searchAllSources(
    sources,
    { text: "skill" },
    { timeLimitMs: 100 },
  );
  for (const name of completionOrder) {
    sources.find((entry) => entry.source === name).complete();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const found = await foundPromise;
  return { combined: combineSearchResults(found), completed: completionOrder };
}

test("combines merged listings and preserves source attribution and paging", async () => {
  const makeSources = () => [
    source(
      "alpha",
      [
        listing("alpha", "https://alpha.example/shared", {
          repo: "github.com/team/shared",
          path: "skills/shared",
        }),
      ],
      true,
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
    ),
    source(
      "hidden",
      [
        listing("hidden", "https://hidden.example/shared", {
          contentHash: "a".repeat(64),
        }),
      ],
      false,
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
    ),
    {
      source: "slow",
      search: () => new Promise(() => {}),
    },
  ];

  const forwardOrder = [
    "known-hash",
    "hidden",
    "elsewhere",
    "gamma",
    "beta",
    "alpha",
  ];
  const reverseOrder = [...forwardOrder].reverse();
  const forwardSources = makeSources();
  const reverseSources = makeSources();
  const forward = (await search(forwardSources, forwardOrder)).combined;
  const reverseCompletion = (await search(reverseSources, reverseOrder))
    .combined;

  assert.deepEqual(forward, reverseCompletion);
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

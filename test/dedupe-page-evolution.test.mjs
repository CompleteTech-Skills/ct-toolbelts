import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const sharedHash = "a".repeat(64);
const ambiguousHash = "b".repeat(64);

function listing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, scores: [], ...overrides };
}

function sourcePages(order) {
  const pages = {
    alpha: [
      {
        results: [
          listing("alpha", "shared-skill", "https://alpha.example/shared", {
            contentHash: sharedHash,
          }),
          listing("alpha", "mystery-skill", "https://alpha.example/mystery", {
            contentHash: ambiguousHash,
          }),
          listing("alpha", "alpha-only", "https://alpha.example/only"),
        ],
        more: true,
      },
      { results: [], more: false },
    ],
    beta: [
      {
        results: [
          listing("beta", "same-name", "https://beta.example/one", {
            repo: "github.com/team/skills",
            path: "skills/one",
          }),
        ],
        more: true,
      },
      {
        results: [
          listing("beta", "shared-skill", "https://beta.example/shared", {
            repo: "github.com/team/skills",
            path: "skills/shared-skill",
            contentHash: sharedHash,
          }),
          listing("beta", "mystery-skill", "https://beta.example/mystery", {
            repo: "github.com/one/skills",
            path: "skills/mystery-skill",
            contentHash: ambiguousHash,
          }),
          listing("beta", "same-name", "https://beta.example/two", {
            repo: "github.com/team/skills",
            path: "skills/two",
          }),
        ],
        more: false,
      },
    ],
    gamma: [
      {
        results: [listing("gamma", "gamma-only", "https://gamma.example/only")],
        more: true,
      },
      {
        results: [
          listing("gamma", "shared-skill", "https://gamma.example/shared", {
            repo: "github.com/team/skills",
            path: "skills/shared-skill",
            contentHash: sharedHash,
          }),
          listing("gamma", "mystery-skill", "https://gamma.example/mystery", {
            repo: "github.com/two/skills",
            path: "skills/mystery-skill",
            contentHash: ambiguousHash,
          }),
        ],
        more: false,
      },
    ],
    delta: [
      {
        results: [listing("delta", "delta-kept", "https://delta.example/kept")],
        more: true,
      },
      { timeout: true },
    ],
  };
  return order.map((name) => ({
    source: name,
    async search(input) {
      const page = pages[name][input.page - 1];
      if (page?.timeout) {
        return new Promise(() => {});
      }
      assert.ok(page, `unexpected ${name} page ${input.page}`);
      return { ok: true, ...page };
    },
  }));
}

async function evolve(order) {
  const sources = sourcePages(order);
  const input = { text: "skill search", page: 1 };
  const query = new CrossPageListings();
  const initial = await searchAllSources(sources, input, { timeLimitMs: 100 });
  let state = {
    ...initial,
    progress: initial.found.map((entry) => ({ page: 1, ...entry })),
  };
  let snapshot = query.add(state);
  assert.equal(snapshot.results.length, 6);

  state = await continueSourcePages(sources, input, state, {
    timeLimitMs: 10,
  });
  snapshot = query.add(state);
  const priorCount = snapshot.results.length;
  const repeated = query.add(state);
  assert.equal(repeated.results.length, priorCount);
  assert.deepEqual(repeated, snapshot);
  return { state, snapshot };
}

test("merges skills as cumulative pages arrive and keeps timeout history", async () => {
  const { state, snapshot } = await evolve(["alpha", "beta", "gamma", "delta"]);
  const shared = snapshot.results.find(
    (result) => result.name === "shared-skill",
  );
  assert.ok(shared);
  assert.deepEqual(shared.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(shared.origin, {
    repo: "github.com/team/skills",
    path: "skills/shared-skill",
  });

  for (const name of ["alpha-only", "gamma-only", "delta-kept"]) {
    assert.ok(
      snapshot.results.some((result) => result.name === name),
      name,
    );
  }
  const sameName = snapshot.results.filter(
    (result) => result.name === "same-name",
  );
  assert.equal(sameName.length, 2);
  assert.deepEqual(sameName.map((result) => result.origin?.path).sort(), [
    "skills/one",
    "skills/two",
  ]);

  const mystery = snapshot.results.filter(
    (result) => result.name === "mystery-skill",
  );
  assert.equal(mystery.length, 3);
  assert.ok(
    mystery.some(
      (result) => result.foundOn.includes("alpha") && result.origin === null,
    ),
  );
  assert.ok(
    mystery.some((result) => result.origin?.repo === "github.com/one/skills"),
  );
  assert.ok(
    mystery.some((result) => result.origin?.repo === "github.com/two/skills"),
  );

  assert.deepEqual(state.skipped, [
    { source: "delta", reason: "timeout", message: "Source search timed out." },
  ]);
  assert.ok(
    snapshot.results.some((result) => result.foundOn.includes("delta")),
  );
  assert.deepEqual(snapshot.skipped, state.skipped);
});

test("equivalent cumulative replies produce the same merged snapshot in either order", async () => {
  const forward = await evolve(["alpha", "beta", "gamma", "delta"]);
  const reverse = await evolve(["delta", "gamma", "beta", "alpha"]);
  assert.deepEqual(forward.snapshot, reverse.snapshot);
});

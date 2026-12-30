import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const listing = (source, listingUrl) => ({
  source,
  name: "shared-skill",
  listingUrl,
  scores: [],
});

function completionGate() {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

async function searchInOrder(order) {
  const names = ["alpha", "beta", "gamma"];
  const gates = new Map(names.map((name) => [name, completionGate()]));
  const sources = names.map((name) => ({
    source: name,
    async search() {
      await gates.get(name).waiting;
      return {
        ok: true,
        results: [listing(name, `https://${name}.example/shared`)],
        more: name !== "beta",
      };
    },
  }));
  const pending = searchAllSources(
    sources,
    { text: "skill" },
    { timeLimitMs: 1_000 },
  );

  for (const name of order) {
    gates.get(name).release();
    await new Promise((resolve) => setImmediate(resolve));
  }

  return combineSearchResults(await pending);
}

test("combines listings identically for explicitly gated source arrival orders", async () => {
  const forward = await searchInOrder(["alpha", "beta", "gamma"]);
  const reverse = await searchInOrder(["gamma", "beta", "alpha"]);

  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward.moreSources, ["alpha", "gamma"]);
  assert.deepEqual(
    forward.results.map((result) => result.foundOn),
    [["alpha"], ["beta"], ["gamma"]],
  );
  assert.equal(forward.results.length, 3);
});

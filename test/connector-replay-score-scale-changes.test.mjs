import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { assertReplayScoreContract } from "../packages/connectors/src/connector-replay-score-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const source = "synthetic-score-catalog";
const listingUrl = "https://scores.example.test/items/alpha";
const searchUrl = (page) => `https://scores.example.test/search?page=${page}`;

const original = {
  source,
  name: "Alpha Tool",
  listingUrl,
  description: "Synthetic listing kept stable across score revisions.",
  provider: "Example Provider",
  repo: "github.com/example-org/alpha-tool",
  path: "skills/alpha-tool",
  sourceVersion: "1.2.3",
  official: { basis: "listed by owner" },
  tags: ["synthetic", "offline"],
  categories: ["testing-and-quality"],
  scores: [
    { label: "rating", value: 0, max: 10 },
    { label: "tier", value: "gold" },
  ],
};

const revised = {
  ...original,
  scores: [
    { label: "tier", value: "gold", max: 4 },
    { label: "rating", value: 0 },
  ],
};

const absentScores = {
  source,
  name: "No Score Tool",
  listingUrl: "https://scores.example.test/items/no-score",
  scores: [],
};

const exchange = (page, status, body) => ({
  request: { method: "GET", url: searchUrl(page), auth: "none" },
  response: { status, body },
});

function createReplayConnector(fixture) {
  const fetch = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = {
    source,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(fetch, searchUrl(input.page), {
        now: () => 0,
      });
      if (!response.ok) return response;
      if (
        typeof response.body !== "object" ||
        response.body === null ||
        !Array.isArray(response.body.results)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Invalid synthetic replay page.",
        };
      }
      const results = response.body.results.map(checkListing);
      if (results.some((item) => item === null)) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Invalid synthetic listing.",
        };
      }
      return {
        ok: true,
        results,
        more: Boolean(response.body.more),
        dropped: 0,
      };
    },
  };
  return { connector, fetch };
}

test("score scale and label revisions replay with values and fields intact", async () => {
  const fixture = {
    exchanges: [
      exchange(1, 200, { results: [original, absentScores], more: true }),
      exchange(2, 200, { results: [revised, absentScores], more: true }),
      exchange(3, 503, { error: "synthetic offline page" }),
      exchange(4, 200, { results: [original, absentScores], more: false }),
    ],
  };
  const { connector, fetch } = createReplayConnector(fixture);

  const report = await assertReplayScoreContract(connector, [
    {
      id: "original-score-meaning",
      input: { text: "alpha", page: 1 },
      expected: { ok: true, listings: [original, absentScores] },
    },
    {
      id: "changed-score-meaning",
      input: { text: "alpha", page: 2 },
      expected: { ok: true, listings: [revised, absentScores] },
    },
    {
      id: "failed-page-between-revisions",
      input: { text: "alpha", page: 3 },
      expected: { ok: false, failureKind: "offline" },
    },
    {
      id: "original-score-meaning-restored",
      input: { text: "alpha", page: 4 },
      expected: { ok: true, listings: [original, absentScores] },
    },
  ]);

  assert.deepEqual(report, {
    ok: true,
    source,
    checked: 4,
    passed: 4,
    failed: 0,
    differences: [],
  });
  assert.doesNotThrow(() => fetch.assertComplete());

  const replay = createReplayConnector(fixture);
  const first = await replay.connector.search({ text: "alpha", page: 1 });
  const second = await replay.connector.search({ text: "alpha", page: 2 });
  const failure = await replay.connector.search({ text: "alpha", page: 3 });
  const restored = await replay.connector.search({ text: "alpha", page: 4 });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(first.results, [
    checkListing(original),
    checkListing(absentScores),
  ]);
  assert.deepEqual(second.results, [
    checkListing(revised),
    checkListing(absentScores),
  ]);
  assert.deepEqual(restored, {
    ok: true,
    results: [checkListing(original), checkListing(absentScores)],
    more: false,
    dropped: 0,
  });
  assert.equal(failure.ok, false);
  assert.equal(failure.kind, "offline");
  assert.doesNotThrow(() => replay.fetch.assertComplete());

  assert.deepEqual(first.results[0].scores, [
    { label: "rating", value: 0, max: 10 },
    { label: "tier", value: "gold" },
  ]);
  assert.deepEqual(second.results[0].scores, [
    { label: "tier", value: "gold", max: 4 },
    { label: "rating", value: 0 },
  ]);
  assert.equal(typeof second.results[0].scores[0].value, "string");
  assert.equal(typeof second.results[0].scores[1].value, "number");
  assert.equal(Object.hasOwn(second.results[0].scores[1], "max"), false);
  assert.deepEqual(
    { ...second.results[0], scores: undefined },
    { ...checkListing(original), scores: undefined },
  );
  assert.equal(first.results[0].scores.length, 2);
  assert.equal(first.results[0].scores[0].value, 0);
  assert.equal(first.results[1].scores.length, 0);
});

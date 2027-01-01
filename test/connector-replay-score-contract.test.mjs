import assert from "node:assert/strict";
import test from "node:test";
import {
  assertReplayScoreContract,
  checkReplayScoreContract,
} from "../packages/connectors/src/connector-replay-score-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const url = (page) => `https://scores.example.test/search?page=${page}`;
const listing = (source, name, scores) => ({
  source,
  name,
  listingUrl: `https://scores.example.test/${name}`,
  scores,
});
const score = (label, value, max) => ({
  label,
  value,
  ...(max === undefined ? {} : { max }),
});
const exchange = (page, status, body) => ({
  request: { method: "GET", url: url(page), auth: "none" },
  response: { status, body },
});

function replayConnector(fixture) {
  const fetch = createReplayFetch(fixture, {
    mode: "sequential",
    trackCompletion: true,
  });
  return {
    connector: {
      source: "synthetic-scores",
      async search(input) {
        const page = input.page ?? 1;
        const response = await fetch(url(page), {
          method: "GET",
          headers: {},
          redirect: "error",
        });
        const body = JSON.parse(await response.text());
        if (response.status !== 200) {
          return { ok: false, kind: body.kind, message: "synthetic failure" };
        }
        return { ok: true, results: body.results, more: false, dropped: 0 };
      },
    },
    fetch,
  };
}

test("checks ordered scores per source and listing across reordered listings", async () => {
  const sameLabelFirst = listing("catalog-a", "shared-name", [
    score("rating", 0.8, 1),
    score("rating", "Top", 5),
  ]);
  const sameLabelSecond = listing("catalog-b", "shared-name", [
    score("rating", 0, 10),
  ]);
  const { connector, fetch } = replayConnector({
    exchanges: [
      exchange(1, 200, { results: [sameLabelSecond, sameLabelFirst] }),
    ],
  });
  const report = await assertReplayScoreContract(connector, [
    {
      id: "same-label-different-sources",
      input: { text: "scores", page: 1 },
      expected: { ok: true, listings: [sameLabelFirst, sameLabelSecond] },
    },
  ]);
  assert.equal(report.passed, 1);
  assert.doesNotThrow(() => fetch.assertComplete());
});

test("diagnoses missing, extra, and changed scores with page and listing identity", async () => {
  const expected = listing("source-a", "alpha", [
    score("rating", 0, 10),
    score("rating", "0", 10),
    score("stars", 4),
  ]);
  const changed = listing("source-a", "alpha", [
    score("rating", "0", 10),
    score("rating", 0, 10),
    score("stars", 4, 0),
    score("extra", 1),
  ]);
  const missing = listing("source-b", "missing", [score("quality", 3)]);
  const extra = listing("source-c", "extra", []);
  const { connector } = replayConnector({
    exchanges: [exchange(7, 200, { results: [changed, extra] })],
  });
  const report = await checkReplayScoreContract(connector, [
    {
      id: "score-changes",
      input: { text: "scores", page: 7 },
      expected: { ok: true, listings: [expected, missing] },
    },
  ]);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.differences.map(({ source, field }) => [source, field]),
    [
      ["source-a", "scores[0].value"],
      ["source-a", "scores[1].value"],
      ["source-a", "scores[2].max"],
      ["source-a", "scores[3]"],
      ["source-b", "listing"],
      ["source-c", "listing"],
    ],
  );
  assert.ok(report.differences.every((difference) => difference.page === 7));
  assert.match(
    (
      await import("../packages/connectors/src/connector-replay-score-contract.ts")
    ).formatReplayScoreReport(report),
    /page 7 case "score-changes" source "source-b" listing "https:\/\/scores\.example\.test\/missing"/,
  );
});

test("keeps a failed page isolated and checks recovery on the following page", async () => {
  const recovered = listing("source-a", "after-failure", [score("rank", 2, 3)]);
  const { connector, fetch } = replayConnector({
    exchanges: [
      exchange(1, 503, { kind: "offline" }),
      exchange(2, 200, { results: [recovered] }),
    ],
  });
  const report = await assertReplayScoreContract(connector, [
    {
      id: "failed-page",
      input: { text: "scores", page: 1 },
      expected: { ok: false, failureKind: "offline" },
    },
    {
      id: "recovery",
      input: { text: "scores", page: 2 },
      expected: { ok: true, listings: [recovered] },
    },
  ]);
  assert.equal(report.passed, 2);
  assert.doesNotThrow(() => fetch.assertComplete());
});

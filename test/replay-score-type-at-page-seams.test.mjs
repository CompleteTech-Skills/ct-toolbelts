import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import {
  assertReplayScoreContract,
  checkReplayScoreContract,
  formatReplayScoreReport,
} from "../packages/connectors/src/connector-replay-score-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const source = "synthetic-seam-catalog";
const endpoint = "https://scores.example.test/search";

const pageUrl = (page) => `${endpoint}?page=${page}&query=toolbelt`;

const score = (label, value, max) => ({
  label,
  value,
  ...(max === undefined ? {} : { max }),
});

const listing = (name, scores) => ({
  source,
  name,
  listingUrl: `https://scores.example.test/items/${name}`,
  scores,
});

const exchange = (page, results, more) => ({
  request: { method: "GET", url: pageUrl(page), auth: "none" },
  response: { status: 200, body: { results, more } },
});

function createBaselineListings() {
  return {
    page1: [
      listing("p1-missing-score", []),
      listing("p1-last-seam", [score("rating", 0, 10), score("rating", "0")]),
    ],
    page2: [
      listing("p2-first-seam", [score("rank", "0"), score("rank", 0, 5)]),
      listing("p2-missing-score", []),
    ],
    page3: [
      listing("p3-independent", [
        score("quality", 0, 1),
        score("quality", "0"),
      ]),
    ],
  };
}

function createBaselineFixture() {
  const baseline = createBaselineListings();
  return {
    exchanges: [
      exchange(1, baseline.page1, true),
      exchange(2, baseline.page2, true),
      exchange(3, baseline.page3, false),
    ],
  };
}

function createBaselineCases() {
  const baseline = createBaselineListings();
  return [
    {
      id: "page-1-seam-end",
      input: { text: "toolbelt", page: 1 },
      expected: { ok: true, listings: baseline.page1 },
    },
    {
      id: "page-2-seam-start",
      input: { text: "toolbelt", page: 2 },
      expected: { ok: true, listings: baseline.page2 },
    },
    {
      id: "page-3-later-independent",
      input: { text: "toolbelt", page: 3 },
      expected: { ok: true, listings: baseline.page3 },
    },
  ];
}

function createReplayConnector(
  fixture,
  options = { mode: "sequential", trackCompletion: true },
) {
  const fetch = createReplayFetch(fixture, options);
  const connector = {
    source,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(fetch, pageUrl(input.page), {
        now: () => 0,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.results)
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "Invalid synthetic replay page.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const item of body.results) {
        const checked = checkListing(item);
        if (checked === null) dropped += 1;
        else results.push(checked);
      }
      return { ok: true, results, more: Boolean(body.more), dropped };
    },
  };
  return { connector, fetch };
}

function cloneWithMutation(fixture, mutate) {
  const copy = structuredClone(fixture);
  mutate(copy);
  return copy;
}

test("identical recordings pass across page seams and remain reusable", async () => {
  const original = createBaselineFixture();
  const snapshot = structuredClone(original);
  const cases = createBaselineCases();

  const first = createReplayConnector(original);
  const firstReport = await assertReplayScoreContract(first.connector, cases);
  assert.equal(firstReport.ok, true);
  assert.equal(firstReport.checked, 3);
  assert.equal(firstReport.passed, 3);
  assert.equal(firstReport.failed, 0);
  assert.doesNotThrow(() => first.fetch.assertComplete());

  assert.deepEqual(original, snapshot);

  const second = createReplayConnector(original);
  const secondReport = await assertReplayScoreContract(second.connector, cases);
  assert.equal(secondReport.ok, true);
  assert.equal(secondReport.passed, 3);
  assert.doesNotThrow(() => second.fetch.assertComplete());
  assert.deepEqual(original, snapshot);
});

test("detects zero score type change on the last listing of page 1", async () => {
  const original = createBaselineFixture();
  const snapshot = structuredClone(original);
  const cases = createBaselineCases();

  const mutated = cloneWithMutation(original, (draft) => {
    draft.exchanges[0].response.body.results[1].scores[0].value = "0";
  });

  const { connector, fetch } = createReplayConnector(mutated);
  const report = await checkReplayScoreContract(connector, cases);
  assert.doesNotThrow(() => fetch.assertComplete());

  assert.equal(report.ok, false);
  assert.equal(report.checked, 3);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 1);
  assert.deepEqual(report.differences, [
    {
      caseId: "page-1-seam-end",
      page: 1,
      source,
      listing: "https://scores.example.test/items/p1-last-seam",
      field: "scores[0].value",
      expected: 0,
      actual: "0",
    },
  ]);

  const formatted = formatReplayScoreReport(report);
  assert.match(
    formatted,
    /page 1 case "page-1-seam-end" source "synthetic-seam-catalog" listing "https:\/\/scores\.example\.test\/items\/p1-last-seam" field "scores\[0\]\.value": expected 0, actual "0"/,
  );

  assert.deepEqual(original, snapshot);
  const reused = createReplayConnector(original);
  const reusedReport = await assertReplayScoreContract(reused.connector, cases);
  assert.equal(reusedReport.passed, 3);
  assert.doesNotThrow(() => reused.fetch.assertComplete());
});

test("detects added maximum on the second same-label zero score of the last listing of page 1", async () => {
  const original = createBaselineFixture();
  const snapshot = structuredClone(original);
  const cases = createBaselineCases();

  const mutated = cloneWithMutation(original, (draft) => {
    draft.exchanges[0].response.body.results[1].scores[1].max = 10;
  });

  const { connector, fetch } = createReplayConnector(mutated);
  const report = await checkReplayScoreContract(connector, cases);
  assert.doesNotThrow(() => fetch.assertComplete());

  assert.equal(report.ok, false);
  assert.equal(report.checked, 3);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 1);
  assert.deepEqual(report.differences, [
    {
      caseId: "page-1-seam-end",
      page: 1,
      source,
      listing: "https://scores.example.test/items/p1-last-seam",
      field: "scores[1].max",
      expected: undefined,
      actual: 10,
    },
  ]);

  assert.deepEqual(original, snapshot);
  const reused = createReplayConnector(original);
  const reusedReport = await assertReplayScoreContract(reused.connector, cases);
  assert.equal(reusedReport.passed, 3);
  assert.doesNotThrow(() => reused.fetch.assertComplete());
});

test("detects zero score type change on the first listing of page 2 while keeping page 3 independent", async () => {
  const original = createBaselineFixture();
  const snapshot = structuredClone(original);
  const cases = createBaselineCases();

  const mutated = cloneWithMutation(original, (draft) => {
    draft.exchanges[1].response.body.results[0].scores[0].value = 0;
  });

  const { connector, fetch } = createReplayConnector(mutated);
  const report = await checkReplayScoreContract(connector, cases);
  assert.doesNotThrow(() => fetch.assertComplete());

  assert.equal(report.ok, false);
  assert.equal(report.checked, 3);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 1);
  assert.deepEqual(report.differences, [
    {
      caseId: "page-2-seam-start",
      page: 2,
      source,
      listing: "https://scores.example.test/items/p2-first-seam",
      field: "scores[0].value",
      expected: "0",
      actual: 0,
    },
  ]);

  const formatted = formatReplayScoreReport(report);
  assert.match(
    formatted,
    /page 2 case "page-2-seam-start" source "synthetic-seam-catalog" listing "https:\/\/scores\.example\.test\/items\/p2-first-seam" field "scores\[0\]\.value": expected "0", actual 0/,
  );

  assert.deepEqual(original, snapshot);
  const reused = createReplayConnector(original);
  const reusedReport = await assertReplayScoreContract(reused.connector, cases);
  assert.equal(reusedReport.passed, 3);
  assert.doesNotThrow(() => reused.fetch.assertComplete());
});

test("detects removed maximum on the first listing of page 2 while keeping page 3 independent", async () => {
  const original = createBaselineFixture();
  const snapshot = structuredClone(original);
  const cases = createBaselineCases();

  const mutated = cloneWithMutation(original, (draft) => {
    delete draft.exchanges[1].response.body.results[0].scores[1].max;
  });

  const { connector, fetch } = createReplayConnector(mutated);
  const report = await checkReplayScoreContract(connector, cases);
  assert.doesNotThrow(() => fetch.assertComplete());

  assert.equal(report.ok, false);
  assert.equal(report.checked, 3);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 1);
  assert.deepEqual(report.differences, [
    {
      caseId: "page-2-seam-start",
      page: 2,
      source,
      listing: "https://scores.example.test/items/p2-first-seam",
      field: "scores[1].max",
      expected: 5,
      actual: undefined,
    },
  ]);

  assert.deepEqual(original, snapshot);
  const reused = createReplayConnector(original);
  const reusedReport = await assertReplayScoreContract(reused.connector, cases);
  assert.equal(reusedReport.passed, 3);
  assert.doesNotThrow(() => reused.fetch.assertComplete());
});

test("detects a missing score turning into numeric zero without affecting the later case", async () => {
  const original = createBaselineFixture();
  const snapshot = structuredClone(original);
  const cases = createBaselineCases();

  const mutated = cloneWithMutation(original, (draft) => {
    draft.exchanges[1].response.body.results[1].scores.push(score("rank", 0));
  });

  const { connector, fetch } = createReplayConnector(mutated);
  const report = await checkReplayScoreContract(connector, cases);
  assert.doesNotThrow(() => fetch.assertComplete());

  assert.equal(report.ok, false);
  assert.equal(report.checked, 3);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 1);
  assert.deepEqual(report.differences, [
    {
      caseId: "page-2-seam-start",
      page: 2,
      source,
      listing: "https://scores.example.test/items/p2-missing-score",
      field: "scores[0]",
      expected: undefined,
      actual: { label: "rank", value: 0 },
    },
  ]);

  assert.deepEqual(original, snapshot);
  const reused = createReplayConnector(original, { mode: "reuse" });
  const reusedFirst = await assertReplayScoreContract(reused.connector, cases);
  const reusedSecond = await assertReplayScoreContract(reused.connector, cases);
  assert.equal(reusedFirst.passed, 3);
  assert.equal(reusedSecond.passed, 3);
  assert.deepEqual(original, snapshot);
});

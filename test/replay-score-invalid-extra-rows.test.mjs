import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import {
  checkReplayScoreContract,
  formatReplayScoreReport,
} from "../packages/connectors/src/connector-replay-score-contract.ts";

const source = "synthetic";
const first = {
  source,
  name: "shared",
  listingUrl: "https://scores.example.test/first",
  scores: [
    { label: "rating", value: 0, max: 10 },
    { label: "rating", value: "0", max: 10 },
  ],
};
const second = {
  source,
  name: "shared",
  listingUrl: "https://scores.example.test/second",
  scores: [{ label: "rank", value: 3 }],
};

function replay(pages) {
  const visited = [];
  return {
    source,
    visited,
    async search({ page = 1 }) {
      visited.push(page);
      return { ok: true, results: pages[page], more: false, dropped: 0 };
    },
  };
}

function pageCase(id, page, listings) {
  return {
    id,
    input: { text: "shared", page },
    expected: { ok: true, listings },
  };
}

test("reports every unidentifiable row, even on an expected empty page, and checks the next pages", async () => {
  const connector = replay({
    4: [
      null,
      ,
      { listingUrl: first.listingUrl },
      { source },
      { ...first, source: 7 },
      { ...second, listingUrl: null },
    ],
    5: [second, { name: "shared", scores: [] }, first],
    6: [second, first],
  });
  const report = await checkReplayScoreContract(connector, [
    pageCase("damaged", 4, []),
    pageCase("extra", 5, [first, second]),
    pageCase("recovered", 6, [first, second]),
  ]);

  assert.deepEqual(connector.visited, [4, 5, 6]);
  const { differences, ...totals } = report;
  assert.deepEqual(totals, {
    ok: false,
    source,
    checked: 3,
    passed: 1,
    failed: 2,
  });
  assert.deepEqual(
    differences.map(({ caseId, page, field }) => [caseId, page, field]),
    [
      ["damaged", 4, "results[0]"],
      ["damaged", 4, "results[1]"],
      ["damaged", 4, "results[2]"],
      ["damaged", 4, "results[3]"],
      ["damaged", 4, "results[4]"],
      ["damaged", 4, "results[5]"],
      ["extra", 5, "results[1]"],
    ],
  );
  assert.match(
    formatReplayScoreReport(report),
    /page 5 case "extra" field "results\[1\]"/,
  );
});

test("an invalid row leaves ordered scores and duplicate, missing and unexpected identities visible", async () => {
  const changed = { ...first, scores: [...first.scores].reverse() };
  const unexpected = { ...second, source: "other" };
  const report = await checkReplayScoreContract(
    replay({ 1: [null, changed, first, unexpected] }),
    [pageCase("mixed", 1, [first, second])],
  );

  const { differences, ...totals } = report;
  assert.deepEqual(totals, {
    ok: false,
    source,
    checked: 1,
    passed: 0,
    failed: 1,
  });
  const row = (field, expected, actual, listing) => ({
    caseId: "mixed",
    page: 1,
    field,
    expected,
    actual,
    ...(listing && { source: listing.source, listing: listing.listingUrl }),
  });
  assert.deepEqual(differences, [
    row(
      "results[0]",
      "listing with string source and listingUrl",
      "invalid-listing",
    ),
    row("scores[0].value", 0, "0", first),
    row("scores[1].value", "0", 0, first),
    row("listing", 1, 2, first),
    row("listing", "present", "missing", second),
    row("listing", "absent", "present", unexpected),
  ]);
});

test("a genuinely empty page passes", async () => {
  const report = await checkReplayScoreContract(replay({ 1: [] }), [
    pageCase("empty", 1, []),
  ]);
  assert.deepEqual(report, {
    ok: true,
    source,
    checked: 1,
    passed: 1,
    failed: 0,
    differences: [],
  });
});

test("unexpected replay requests propagate even after a damaged page", async () => {
  const error = new UnexpectedRequestError("No replay for this page");
  const connector = {
    source,
    async search({ page }) {
      if (page === 1)
        return { ok: true, results: [null], more: false, dropped: 0 };
      throw error;
    },
  };
  await assert.rejects(
    checkReplayScoreContract(connector, [
      pageCase("damaged", 1, []),
      pageCase("unexpected", 2, []),
    ]),
    (caught) => caught === error,
  );
});

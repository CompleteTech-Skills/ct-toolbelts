import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { summarizeConnectorTotalHistory } from "../packages/core/src/connector-total-history.ts";

const fixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/agentskill-sh.json", import.meta.url),
    "utf8",
  ),
);

function exchange(page, { data, total, totalExact, hasMore = false }) {
  const saved = structuredClone(fixture.exchanges[0]);
  const url = new URL(saved.request.url);
  if (page > 1) url.searchParams.set("page", String(page));
  saved.request.url = url.href;
  saved.response.body.data = data;
  if (total === undefined) delete saved.response.body.total;
  else saved.response.body.total = total;
  if (totalExact === undefined) delete saved.response.body.totalExact;
  else saved.response.body.totalExact = totalExact;
  saved.response.body.hasMore = hasMore;
  return saved;
}

function sample(owner, securityScore = 0) {
  return {
    slug: `${owner}/sample-skill`,
    name: "sample-skill",
    githubOwner: owner,
    githubRepo: "sample-repo",
    securityScore,
  };
}

async function searchPages(exchanges, owner = "target-org") {
  const saved = { exchanges };
  const connector = createAgentskillShConnector({
    fetch: createReplayFetch(saved),
    now: () => 0,
  });
  const results = [];
  for (let page = 1; page <= exchanges.length; page += 1) {
    results.push(
      await connector.search({ text: "pdf", owner, limit: 5, page }),
    );
  }
  return results;
}

test("omits unreliable totals across filtered pages without losing page metadata", async () => {
  const first = exchange(1, {
    data: [sample("somewhere-else")],
    total: 2.5,
    totalExact: true,
    hasMore: true,
  });
  const second = exchange(2, {
    data: [sample("target-org", 0)],
    total: Number.MAX_SAFE_INTEGER + 1,
    totalExact: true,
    hasMore: true,
  });
  const final = exchange(3, {
    data: [sample("target-org", 0)],
    total: 0,
    totalExact: true,
  });

  const results = await searchPages([first, second, final]);
  assert.deepEqual(
    results.map((result) =>
      result.ok
        ? {
            count: result.results.length,
            dropped: result.dropped,
            more: result.more,
            total: result.total ?? null,
          }
        : result,
    ),
    [
      { count: 0, dropped: 1, more: true, total: null },
      { count: 1, dropped: 0, more: true, total: null },
      { count: 1, dropped: 0, more: false, total: { count: 0, exact: true } },
    ],
  );
  assert.deepEqual(results[1].results[0].scores[0], {
    label: "agentskill.sh security score",
    value: 0,
    max: 100,
  });

  assert.deepEqual(
    summarizeConnectorTotalHistory(
      results.map((result, index) => ({
        query: "filtered query",
        page: index + 1,
        result,
      })),
    )[0],
    {
      query: "filtered query",
      pages: [
        { page: 1, total: null, returned: 0, dropped: 1, more: true },
        { page: 2, total: null, returned: 1, dropped: 0, more: true },
        {
          page: 3,
          total: { count: 0, exact: true },
          returned: 1,
          dropped: 0,
          more: false,
        },
      ],
      changes: [],
    },
  );
});

test("preserves exactness for valid totals and omits an absent total", async () => {
  const results = await searchPages([
    exchange(1, { data: [], total: 0, totalExact: false, hasMore: true }),
    exchange(2, { data: [], total: undefined, totalExact: true }),
    exchange(3, { data: [], total: 4, totalExact: false }),
  ]);
  assert.deepEqual(
    results.map((result) => (result.ok ? (result.total ?? null) : result)),
    [{ count: 0, exact: false }, null, { count: 4, exact: false }],
  );
});

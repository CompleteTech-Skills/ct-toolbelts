import assert from "node:assert/strict";
import test from "node:test";
import { UnexpectedRequestError } from "../packages/connectors/src/connector-contract.ts";
import {
  createControlledReplayFetch,
  runInterleavedSearches,
} from "../packages/connectors/src/replay-interleaved-searches.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

const endpoint = "https://skillsmp.com/api/v1/skills/search";
const fixedNow = 1_800_000_000_000;
const now = () => fixedNow;

function requestUrl(text, page, limit = 10) {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(limit));
  if (page > 1) url.searchParams.set("page", String(page));
  return url.href;
}

function rawSkill(name, path, stars) {
  return {
    name,
    description: `${name} description`,
    author: `${name} studio`,
    skillUrl: `https://skillsmp.com/creators/${path}`,
    githubUrl: `https://github.com/example-org/${path}`,
    stars,
  };
}

function expectedSkill(name, path, stars) {
  return {
    source: "skillsmp",
    name,
    listingUrl: `https://skillsmp.com/creators/${path}`,
    scores: [{ label: "GitHub stars", value: stars }],
    description: `${name} description`,
    provider: `${name} studio`,
    repo: `github.com/example-org/${path.split("/")[0]}`,
  };
}

function pageBody(skills, hasNext, total, totalIsExact) {
  return {
    success: true,
    data: {
      skills,
      pagination: { hasNext, total, totalIsExact },
    },
  };
}

function exchange(text, page, status, body, headers) {
  return {
    request: { method: "GET", url: requestUrl(text, page), auth: "none" },
    response: {
      status,
      ...(headers === undefined ? {} : { headers }),
      body,
    },
  };
}

function baseScenarioData() {
  const amberOne = rawSkill("Amber One", "amber-repo/amber-one", 42);
  const amberTwo = rawSkill("Amber Two", "amber-repo/amber-two", 19);
  const violetOne = rawSkill("Violet One", "violet-repo/violet-one", 7);
  const violetTwo = rawSkill("Violet Two", "violet-repo/violet-two", 103);
  const dropped = {
    name: "Invalid Row",
    skillUrl: "http://insecure.example.test/drop",
  };

  const saved = {
    exchanges: [
      exchange("amber", 1, 200, pageBody([amberOne, dropped], true, 5, true)),
      exchange("violet", 1, 200, pageBody([violetOne], true, 3, false)),
      exchange("amber", 2, 200, pageBody([amberTwo], false, 5, true)),
      exchange("violet", 2, 200, pageBody([violetTwo], false, 3, false)),
    ],
  };

  const queries = [
    {
      query: "amber",
      pages: [
        {
          page: 1,
          input: { text: "amber", page: 1, limit: 10 },
          expected: {
            ok: true,
            results: [expectedSkill("Amber One", "amber-repo/amber-one", 42)],
            more: true,
            total: { count: 5, exact: true },
            dropped: 1,
          },
        },
        {
          page: 2,
          input: { text: "amber", page: 2, limit: 10 },
          expected: {
            ok: true,
            results: [expectedSkill("Amber Two", "amber-repo/amber-two", 19)],
            more: false,
            total: { count: 5, exact: true },
            dropped: 0,
          },
        },
      ],
    },
    {
      query: "violet",
      pages: [
        {
          page: 1,
          input: { text: "violet", page: 1, limit: 10 },
          expected: {
            ok: true,
            results: [expectedSkill("Violet One", "violet-repo/violet-one", 7)],
            more: true,
            total: { count: 3, exact: false },
            dropped: 0,
          },
        },
        {
          page: 2,
          input: { text: "violet", page: 2, limit: 10 },
          expected: {
            ok: true,
            results: [
              expectedSkill("Violet Two", "violet-repo/violet-two", 103),
            ],
            more: false,
            total: { count: 3, exact: false },
            dropped: 0,
          },
        },
      ],
    },
  ];

  return { saved, queries };
}

test("completes amber before violet finishes while sharing one connector instance", async () => {
  const { saved, queries } = baseScenarioData();
  let created = 0;

  const report = await runInterleavedSearches({
    createConnector: (fetch) => {
      created += 1;
      return createSkillsmpConnector({ fetch, now });
    },
    saved,
    queries,
    settlementOrder: [
      { query: "amber", page: 1 },
      { query: "amber", page: 2 },
      { query: "violet", page: 1 },
      { query: "violet", page: 2 },
    ],
  });

  assert.equal(created, 1);
  assert.equal(report.ok, true, report.message);
  assert.equal(report.firstMismatch, null);
  assert.deepEqual(report.completionOrder, ["amber", "violet"]);
  assert.deepEqual(report.unusedFixturePositions, []);
  assert.deepEqual(
    report.outcomes.map((item) => [item.query, item.page, item.settledOrder]),
    [
      ["amber", 1, 1],
      ["amber", 2, 2],
      ["violet", 1, 3],
      ["violet", 2, 4],
    ],
  );
});

test("completes violet before amber finishes using the reversed completion order", async () => {
  const { saved, queries } = baseScenarioData();
  let created = 0;

  const report = await runInterleavedSearches({
    createConnector: (fetch) => {
      created += 1;
      return createSkillsmpConnector({ fetch, now });
    },
    saved,
    queries,
    settlementOrder: [
      { query: "violet", page: 1 },
      { query: "violet", page: 2 },
      { query: "amber", page: 1 },
      { query: "amber", page: 2 },
    ],
  });

  assert.equal(created, 1);
  assert.equal(report.ok, true, report.message);
  assert.equal(report.firstMismatch, null);
  assert.deepEqual(report.completionOrder, ["violet", "amber"]);
  assert.deepEqual(report.unusedFixturePositions, []);
});

test("handles interleaved page-by-page settlement and empty second page", async () => {
  const amberOne = rawSkill("Amber One", "amber-repo/amber-one", 11);
  const violetOne = rawSkill("Violet One", "violet-repo/violet-one", 22);
  const violetTwo = rawSkill("Violet Two", "violet-repo/violet-two", 33);

  const saved = {
    exchanges: [
      exchange("amber", 1, 200, pageBody([amberOne], true, 1, true)),
      exchange("violet", 1, 200, pageBody([violetOne], true, 2, true)),
      exchange("amber", 2, 200, pageBody([], false, 1, true)),
      exchange("violet", 2, 200, pageBody([violetTwo], false, 2, true)),
    ],
  };

  const report = await runInterleavedSearches({
    createConnector: (fetch) => createSkillsmpConnector({ fetch, now }),
    saved,
    queries: [
      {
        query: "amber",
        pages: [
          {
            page: 1,
            input: { text: "amber", page: 1, limit: 10 },
            expected: {
              ok: true,
              results: [expectedSkill("Amber One", "amber-repo/amber-one", 11)],
              more: true,
              total: { count: 1, exact: true },
              dropped: 0,
            },
          },
          {
            page: 2,
            input: { text: "amber", page: 2, limit: 10 },
            expected: {
              ok: true,
              results: [],
              more: false,
              total: { count: 1, exact: true },
              dropped: 0,
            },
          },
        ],
      },
      {
        query: "violet",
        pages: [
          {
            page: 1,
            input: { text: "violet", page: 1, limit: 10 },
            expected: {
              ok: true,
              results: [
                expectedSkill("Violet One", "violet-repo/violet-one", 22),
              ],
              more: true,
              total: { count: 2, exact: true },
              dropped: 0,
            },
          },
          {
            page: 2,
            input: { text: "violet", page: 2, limit: 10 },
            expected: {
              ok: true,
              results: [
                expectedSkill("Violet Two", "violet-repo/violet-two", 33),
              ],
              more: false,
              total: { count: 2, exact: true },
              dropped: 0,
            },
          },
        ],
      },
    ],
    settlementOrder: [
      { query: "violet", page: 1 },
      { query: "amber", page: 1 },
      { query: "amber", page: 2 },
      { query: "violet", page: 2 },
    ],
  });

  assert.equal(report.ok, true, report.message);
  assert.equal(report.firstMismatch, null);
  assert.deepEqual(report.completionOrder, ["amber", "violet"]);
  assert.deepEqual(report.outcomes[2].result, {
    ok: true,
    results: [],
    more: false,
    total: { count: 1, exact: true },
    dropped: 0,
  });
});

test("isolates a rate-limit failure followed by successful independent pages", async () => {
  const amberOne = rawSkill("Amber One", "amber-repo/amber-one", 5);
  const amberTwo = rawSkill("Amber Two", "amber-repo/amber-two", 6);
  const violetTwo = rawSkill("Violet Two", "violet-repo/violet-two", 9);

  const saved = {
    exchanges: [
      exchange(
        "violet",
        1,
        429,
        { error: { code: "RATE_LIMITED" } },
        { "retry-after": "30" },
      ),
      exchange("amber", 1, 200, pageBody([amberOne], true, 2, true)),
      exchange("amber", 2, 200, pageBody([amberTwo], false, 2, true)),
      exchange("violet", 2, 200, pageBody([violetTwo], false, 2, false)),
    ],
  };

  const report = await runInterleavedSearches({
    createConnector: (fetch) => createSkillsmpConnector({ fetch, now }),
    saved,
    queries: [
      {
        query: "amber",
        pages: [
          {
            page: 1,
            input: { text: "amber", page: 1, limit: 10 },
            expected: {
              ok: true,
              results: [expectedSkill("Amber One", "amber-repo/amber-one", 5)],
              more: true,
              total: { count: 2, exact: true },
              dropped: 0,
            },
          },
          {
            page: 2,
            input: { text: "amber", page: 2, limit: 10 },
            expected: {
              ok: true,
              results: [expectedSkill("Amber Two", "amber-repo/amber-two", 6)],
              more: false,
              total: { count: 2, exact: true },
              dropped: 0,
            },
          },
        ],
      },
      {
        query: "violet",
        pages: [
          {
            page: 1,
            input: { text: "violet", page: 1, limit: 10 },
            expected: {
              ok: false,
              kind: "limit-reached",
              message: "The source rate limit was reached.",
              retryAt: fixedNow + 30_000,
            },
          },
          {
            page: 2,
            input: { text: "violet", page: 2, limit: 10 },
            expected: {
              ok: true,
              results: [
                expectedSkill("Violet Two", "violet-repo/violet-two", 9),
              ],
              more: false,
              total: { count: 2, exact: false },
              dropped: 0,
            },
          },
        ],
      },
    ],
    settlementOrder: [
      { query: "violet", page: 1 },
      { query: "amber", page: 1 },
      { query: "violet", page: 2 },
      { query: "amber", page: 2 },
    ],
  });

  assert.equal(report.ok, true, report.message);
  assert.equal(report.firstMismatch, null);
  assert.deepEqual(report.completionOrder, ["violet", "amber"]);
  assert.deepEqual(report.outcomes[0].result, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: fixedNow + 30_000,
  });
});

test("reports the first wrong row, score, pagination, or failure association by query and page", async (t) => {
  await t.test("swapped row on amber page 2", async () => {
    const { saved, queries } = baseScenarioData();
    const report = await runInterleavedSearches({
      createConnector: (fetch) => {
        const inner = createSkillsmpConnector({ fetch, now });
        return {
          source: inner.source,
          async search(input, signal) {
            const result = await inner.search(input, signal);
            if (result.ok && input.text === "amber" && input.page === 2) {
              return {
                ...result,
                results: [
                  expectedSkill("Violet Two", "violet-repo/violet-two", 19),
                ],
              };
            }
            return result;
          },
        };
      },
      saved,
      queries,
      settlementOrder: [
        { query: "amber", page: 1 },
        { query: "amber", page: 2 },
        { query: "violet", page: 1 },
        { query: "violet", page: 2 },
      ],
    });

    assert.equal(report.ok, false);
    assert.ok(report.firstMismatch);
    assert.equal(report.firstMismatch.query, "amber");
    assert.equal(report.firstMismatch.page, 2);
    assert.equal(report.firstMismatch.field, "results");
  });

  await t.test("swapped score on violet page 1", async () => {
    const { saved, queries } = baseScenarioData();
    const report = await runInterleavedSearches({
      createConnector: (fetch) => {
        const inner = createSkillsmpConnector({ fetch, now });
        return {
          source: inner.source,
          async search(input, signal) {
            const result = await inner.search(input, signal);
            if (result.ok && input.text === "violet" && input.page === 1) {
              return {
                ...result,
                results: result.results.map((item) => ({
                  ...item,
                  scores: [{ label: "GitHub stars", value: 999 }],
                })),
              };
            }
            return result;
          },
        };
      },
      saved,
      queries,
      settlementOrder: [
        { query: "amber", page: 1 },
        { query: "violet", page: 1 },
        { query: "amber", page: 2 },
        { query: "violet", page: 2 },
      ],
    });

    assert.equal(report.ok, false);
    assert.ok(report.firstMismatch);
    assert.equal(report.firstMismatch.query, "violet");
    assert.equal(report.firstMismatch.page, 1);
    assert.equal(report.firstMismatch.field, "scores");
  });

  await t.test("wrong pagination state on amber page 1", async () => {
    const { saved, queries } = baseScenarioData();
    const report = await runInterleavedSearches({
      createConnector: (fetch) => {
        const inner = createSkillsmpConnector({ fetch, now });
        return {
          source: inner.source,
          async search(input, signal) {
            const result = await inner.search(input, signal);
            if (result.ok && input.text === "amber" && input.page === 1) {
              return { ...result, more: false };
            }
            return result;
          },
        };
      },
      saved,
      queries,
      settlementOrder: [
        { query: "amber", page: 1 },
        { query: "violet", page: 1 },
        { query: "amber", page: 2 },
        { query: "violet", page: 2 },
      ],
    });

    assert.equal(report.ok, false);
    assert.ok(report.firstMismatch);
    assert.equal(report.firstMismatch.query, "amber");
    assert.equal(report.firstMismatch.page, 1);
    assert.equal(report.firstMismatch.field, "more");
  });

  await t.test("wrong failure kind on violet page 1", async () => {
    const amberOne = rawSkill("Amber One", "amber-repo/amber-one", 5);
    const saved = {
      exchanges: [
        exchange("amber", 1, 200, pageBody([amberOne], false, 1, true)),
        exchange("violet", 1, 503, { error: "offline" }),
      ],
    };

    const report = await runInterleavedSearches({
      createConnector: (fetch) => {
        const inner = createSkillsmpConnector({ fetch, now });
        return {
          source: inner.source,
          async search(input, signal) {
            const result = await inner.search(input, signal);
            if (!result.ok && input.text === "violet" && input.page === 1) {
              return { ...result, kind: "bad-response" };
            }
            return result;
          },
        };
      },
      saved,
      queries: [
        {
          query: "amber",
          pages: [
            {
              page: 1,
              input: { text: "amber", page: 1, limit: 10 },
              expected: {
                ok: true,
                results: [
                  expectedSkill("Amber One", "amber-repo/amber-one", 5),
                ],
                more: false,
                total: { count: 1, exact: true },
                dropped: 0,
              },
            },
          ],
        },
        {
          query: "violet",
          pages: [
            {
              page: 1,
              input: { text: "violet", page: 1, limit: 10 },
              expected: {
                ok: false,
                kind: "offline",
                message: "The source could not be reached.",
              },
            },
          ],
        },
      ],
      settlementOrder: [
        { query: "amber", page: 1 },
        { query: "violet", page: 1 },
      ],
    });

    assert.equal(report.ok, false);
    assert.ok(report.firstMismatch);
    assert.equal(report.firstMismatch.query, "violet");
    assert.equal(report.firstMismatch.page, 1);
    assert.equal(report.firstMismatch.field, "kind");
  });
});

test("flags unused saved responses even when expected pages match", async () => {
  const { saved, queries } = baseScenarioData();
  saved.exchanges.push(exchange("amber", 3, 200, pageBody([], false, 5, true)));

  const report = await runInterleavedSearches({
    createConnector: (fetch) => createSkillsmpConnector({ fetch, now }),
    saved,
    queries,
    settlementOrder: [
      { query: "amber", page: 1 },
      { query: "violet", page: 1 },
      { query: "amber", page: 2 },
      { query: "violet", page: 2 },
    ],
  });

  assert.equal(report.ok, false);
  assert.equal(report.firstMismatch, null);
  assert.deepEqual(report.unusedFixturePositions, [5]);
});

test("rejects invalid scenario configurations before running the connector", async () => {
  const { saved, queries } = baseScenarioData();
  let created = 0;
  const createConnector = (fetch) => {
    created += 1;
    return createSkillsmpConnector({ fetch, now });
  };

  await assert.rejects(
    runInterleavedSearches({
      createConnector,
      saved,
      queries: [queries[0], queries[0]],
      settlementOrder: [
        { query: "amber", page: 1 },
        { query: "amber", page: 2 },
      ],
    }),
    RangeError,
  );

  await assert.rejects(
    runInterleavedSearches({
      createConnector,
      saved,
      queries: [
        queries[0],
        {
          query: "violet",
          pages: [
            {
              page: 3,
              input: { text: "violet", page: 3, limit: 10 },
              expected: { ok: true, results: [], more: false, dropped: 0 },
            },
          ],
        },
      ],
      settlementOrder: [
        { query: "amber", page: 1 },
        { query: "amber", page: 2 },
        { query: "violet", page: 3 },
      ],
    }),
    RangeError,
  );

  await assert.rejects(
    runInterleavedSearches({
      createConnector,
      saved,
      queries,
      settlementOrder: [
        { query: "amber", page: 1 },
        { query: "amber", page: 1 },
        { query: "violet", page: 1 },
        { query: "violet", page: 2 },
      ],
    }),
    RangeError,
  );

  assert.equal(created, 0);
});

test("controlled transport exposes both pending keys and rejects unexpected requests", async () => {
  const { saved } = baseScenarioData();
  const transport = createControlledReplayFetch(saved);
  const connector = createSkillsmpConnector({ fetch: transport.fetch, now });

  const amberPromise = connector.search({ text: "amber", page: 1, limit: 10 });
  const violetPromise = connector.search({
    text: "violet",
    page: 1,
    limit: 10,
  });

  await Promise.all([
    transport.waitForRequest({ query: "amber", page: 1 }),
    transport.waitForRequest({ query: "violet", page: 1 }),
  ]);
  assert.deepEqual(
    transport.pendingKeys.sort((a, b) => a.query.localeCompare(b.query)),
    [
      { query: "amber", page: 1 },
      { query: "violet", page: 1 },
    ],
  );

  await assert.rejects(
    transport.fetch(requestUrl("amber", 1), {
      method: "GET",
      headers: {},
      redirect: "error",
    }),
    UnexpectedRequestError,
  );

  await transport.settle({ query: "violet", page: 1 });
  await transport.settle({ query: "amber", page: 1 });
  const [amberResult, violetResult] = await Promise.all([
    amberPromise,
    violetPromise,
  ]);
  assert.equal(amberResult.ok, true);
  assert.equal(violetResult.ok, true);
  assert.equal(amberResult.results[0].name, "Amber One");
  assert.equal(violetResult.results[0].name, "Violet One");
});

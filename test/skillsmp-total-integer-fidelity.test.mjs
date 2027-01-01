import test from "node:test";
import assert from "node:assert/strict";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

const now = () => Date.UTC(2026, 11, 29, 12, 0, 0);

const pageUrl = (page, owner) => {
  const params = new URLSearchParams();
  params.set("q", "pdf");
  params.set("limit", "10");
  if (owner !== undefined) params.set("creator", owner);
  if (page > 1) params.set("page", String(page));
  params.sort();
  return `https://skillsmp.com/api/v1/skills/search?${params.toString()}`;
};

const skill = (slug, author) => ({
  name: slug,
  author,
  description: `Replay listing ${slug}.`,
  skillUrl: `https://skillsmp.com/creators/${author.toLowerCase()}/repo/${slug}`,
  githubUrl: `https://github.com/${author}/repo/tree/main/${slug}`,
  stars: 3,
});

const exchange = (url, skills, pagination) => ({
  request: { method: "GET", url, auth: "none" },
  response: {
    status: 200,
    body: {
      success: true,
      data: {
        skills,
        pagination,
      },
    },
  },
});

test("keeps only safe nonnegative integer pagination totals across successive pages", async () => {
  const fetch = createReplayFetch(
    {
      exchanges: [
        exchange(pageUrl(1), [skill("zero-total", "Example-Org")], {
          hasNext: true,
          total: 0,
          totalIsExact: true,
        }),
        exchange(
          pageUrl(2),
          [skill("safe-boundary", "Example-Org"), { bad: true }],
          {
            hasNext: true,
            total: Number.MAX_SAFE_INTEGER,
            totalIsExact: false,
          },
        ),
        exchange(
          pageUrl(3),
          [skill("oversized-total", "Example-Org"), { bad: true }],
          {
            hasNext: true,
            total: 9007199254740992,
            totalIsExact: true,
          },
        ),
        exchange(
          pageUrl(4),
          [skill("fractional-total", "Example-Org"), { bad: true }],
          {
            hasNext: true,
            total: 12.5,
            totalIsExact: true,
          },
        ),
        exchange(
          pageUrl(5),
          [skill("negative-total", "Example-Org"), { bad: true }],
          {
            hasNext: true,
            total: -1,
            totalIsExact: true,
          },
        ),
        exchange(pageUrl(6), [skill("missing-total", "Example-Org")], {
          hasNext: false,
        }),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = createSkillsmpConnector({ fetch, now });

  const results = [];
  for (let page = 1; page <= 6; page += 1) {
    results.push(await connector.search({ text: "pdf", limit: 10, page }));
  }

  fetch.assertComplete();

  const expected = [
    {
      names: ["zero-total"],
      dropped: 0,
      more: true,
      hasTotal: true,
      total: { count: 0, exact: true },
    },
    {
      names: ["safe-boundary"],
      dropped: 1,
      more: true,
      hasTotal: true,
      total: { count: Number.MAX_SAFE_INTEGER, exact: false },
    },
    {
      names: ["oversized-total"],
      dropped: 1,
      more: true,
      hasTotal: false,
      total: undefined,
    },
    {
      names: ["fractional-total"],
      dropped: 1,
      more: true,
      hasTotal: false,
      total: undefined,
    },
    {
      names: ["negative-total"],
      dropped: 1,
      more: true,
      hasTotal: false,
      total: undefined,
    },
    {
      names: ["missing-total"],
      dropped: 0,
      more: false,
      hasTotal: false,
      total: undefined,
    },
  ];

  assert.deepEqual(
    results.map((result) => {
      assert.equal(result.ok, true);
      return {
        names: result.results.map(({ name }) => name),
        dropped: result.dropped,
        more: result.more,
        hasTotal: Object.hasOwn(result, "total"),
        total: result.total,
      };
    }),
    expected,
  );
});

test("keeps an absent total absent after an owner-filtered empty page and preserves a later good total", async () => {
  const fetch = createReplayFetch(
    {
      exchanges: [
        exchange(
          pageUrl(1, "Example-Org"),
          [skill("other-owner", "Other-Org")],
          {
            hasNext: true,
            total: 9007199254740992,
            totalIsExact: true,
          },
        ),
        exchange(
          pageUrl(2, "Example-Org"),
          [
            skill("matching-one", "example-org"),
            skill("matching-two", "EXAMPLE-ORG"),
          ],
          {
            hasNext: false,
            total: 2,
            totalIsExact: true,
          },
        ),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = createSkillsmpConnector({ fetch, now });

  const first = await connector.search({
    text: "pdf",
    owner: "Example-Org",
    limit: 10,
    page: 1,
  });
  const second = await connector.search({
    text: "pdf",
    owner: "Example-Org",
    limit: 10,
    page: 2,
  });

  fetch.assertComplete();

  assert.equal(first.ok, true);
  assert.deepEqual(first.results, []);
  assert.equal(first.dropped, 1);
  assert.equal(first.more, true);
  assert.equal(Object.hasOwn(first, "total"), false);
  assert.equal(first.total, undefined);

  assert.equal(second.ok, true);
  assert.deepEqual(
    second.results.map(({ name }) => name),
    ["matching-one", "matching-two"],
  );
  assert.equal(second.dropped, 0);
  assert.equal(second.more, false);
  assert.equal(Object.hasOwn(second, "total"), true);
  assert.deepEqual(second.total, { count: 2, exact: true });
});

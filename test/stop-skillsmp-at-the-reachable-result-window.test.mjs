import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

function setup(...responses) {
  const requests = [];
  const connector = createSkillsmpConnector({
    now: () => 0,
    fetch: async (url, { headers }) => {
      requests.push({
        ...Object.fromEntries(new URL(url).searchParams),
        headers,
      });
      return responses.shift();
    },
  });
  return { connector, requests };
}

function page(first, count, pagination = { hasNext: true }) {
  const skills = Array.from({ length: count }, (_, index) => ({
    name: `skill-${first + index}`,
    author: "example-org",
    skillUrl: `https://skillsmp.com/skills/skill-${first + index}`,
  }));
  return Response.json({ success: true, data: { skills, pagination } });
}

const exhausted = { ok: true, results: [], more: false, dropped: 0 };

for (const { limit, lastPage, lastSize } of [
  { limit: 50, lastPage: 20, lastSize: 50 },
  { limit: 37, lastPage: 28, lastSize: 1 },
]) {
  test(`SkillsMP stops at result 1,000 and keeps limit=${limit}`, async () => {
    const first = 1001 - lastSize;
    const { connector, requests } = setup(
      page(first - limit, limit),
      page(first, lastSize, {
        hasNext: true,
        total: 1201,
        totalIsExact: false,
      }),
    );
    const search = (page) => connector.search({ text: "pdf", limit, page });

    const previous = await search(lastPage - 1);
    assert.equal(previous.more, true);
    assert.equal(requests.length, 1);

    const last = await search(lastPage);
    assert.equal(last.more, false);
    assert.equal(last.results.length, lastSize);
    assert.equal(last.results.at(-1).name, "skill-1000");
    assert.deepEqual(last.total, { count: 1201, exact: false });
    assert.equal(last.dropped, 0);
    assert.deepEqual(
      requests,
      [lastPage - 1, lastPage].map((number) => ({
        q: "pdf",
        limit: String(limit),
        page: String(number),
        headers: {},
      })),
    );

    assert.deepEqual(await search(lastPage + 1), exhausted);
    assert.equal(requests.length, 2);
  });
}

test("SkillsMP respects an early end even on a full page", async () => {
  const { connector, requests } = setup(page(1, 10, { hasNext: false }));
  const result = await connector.search({ text: "pdf" });
  assert.equal(result.more, false);
  assert.equal(result.results.length, 10);
  assert.deepEqual(requests, [{ q: "pdf", limit: "10", headers: {} }]);
});

test("filtering out every listing leaves continuation tied to the source page", async () => {
  const { connector, requests } = setup(page(981, 10), page(991, 10));
  for (const number of [99, 100]) {
    const result = await connector.search({
      text: "pdf",
      owner: "other-org",
      page: number,
    });
    assert.deepEqual(result, {
      ok: true,
      results: [],
      dropped: 10,
      more: number === 99,
    });
  }
  assert.equal(requests.length, 2);
  assert.deepEqual(
    requests.map((request) => request.creator),
    ["other-org", "other-org"],
  );
});

test("only a reachable request can report the daily limit", async () => {
  const { connector, requests } = setup(
    Response.json(
      { error: { code: "DAILY_QUOTA_EXCEEDED" } },
      { status: 403, headers: { "Retry-After": "30" } },
    ),
  );
  const search = (page) => connector.search({ text: "pdf", page });
  assert.deepEqual(await search(101), exhausted);
  assert.deepEqual(await search(Number.MAX_SAFE_INTEGER), exhausted);
  await assert.rejects(search(Number.MAX_SAFE_INTEGER + 1), RangeError);
  assert.equal(requests.length, 0);

  const result = await search(100);
  assert.equal(result.ok, false);
  assert.equal(result.kind, "limit-reached");
  assert.equal(result.retryAt, 30_000);
  assert.equal(requests.length, 1);
});

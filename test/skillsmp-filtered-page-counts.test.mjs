import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const response = (skills, pagination) => ({
  status: 200,
  headers: { get: () => null },
  text: async () =>
    JSON.stringify({ success: true, data: { skills, pagination } }),
});

const skill = (name, author) => ({
  name,
  author,
  description: `Synthetic ${name}`,
  skillUrl: `https://skillsmp.com/creators/${author}/repo/${name}`,
  githubUrl: `https://github.com/${author}/repo/tree/main/${name}`,
});

test("continues owner-filtered empty pages while keeping source totals separate", async () => {
  const pages = new Map([
    [
      1,
      response(
        [skill("other-one", "other-org"), skill("other-two", "elsewhere")],
        { hasNext: true, total: 11, totalIsExact: false },
      ),
    ],
    [
      2,
      response(
        [
          skill("lower-case-owner", "example-org"),
          skill("upper-case-owner", "EXAMPLE-ORG"),
        ],
        { hasNext: true, total: 5, totalIsExact: true },
      ),
    ],
    [3, response([skill("other-three", "other-org")], { hasNext: true })],
    [4, response([], { hasNext: false, total: 0, totalIsExact: true })],
  ]);
  const requests = [];
  const connector = createSkillsmpConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      const page = Number(parsed.searchParams.get("page") ?? "1");
      requests.push({
        query: parsed.searchParams.get("q"),
        owner: parsed.searchParams.get("creator"),
        limit: parsed.searchParams.get("limit"),
        page,
      });
      return pages.get(page);
    },
    now: () => 0,
  });
  const input = { text: "synthetic query", owner: "Example-Org", limit: 7 };
  const first = await connector.search({ ...input, page: 1 });
  assert.equal(first.ok, true);
  if (!first.ok) return;

  const observed = [first];
  let state = {
    progress: [
      {
        source: connector.source,
        page: 1,
        results: first.results,
        more: first.more,
      },
    ],
    skipped: [],
  };
  const source = {
    source: connector.source,
    async search(pageInput) {
      const result = await connector.search(pageInput);
      observed.push(result);
      return result;
    },
  };
  while (state.progress[0].more) {
    const next = await continueSourcePages([source], input, state, {
      timeLimitMs: 100,
    });
    state = next;
  }

  assert.deepEqual(
    observed.map((page) =>
      page.ok
        ? {
            names: page.results.map(({ name }) => name),
            accepted: page.results.length,
            dropped: page.dropped,
            ...(page.total === undefined ? {} : { total: page.total }),
            more: page.more,
          }
        : page,
    ),
    [
      {
        names: [],
        accepted: 0,
        dropped: 2,
        total: { count: 11, exact: false },
        more: true,
      },
      {
        names: ["lower-case-owner", "upper-case-owner"],
        accepted: 2,
        dropped: 0,
        total: { count: 5, exact: true },
        more: true,
      },
      { names: [], accepted: 0, dropped: 1, more: true },
      {
        names: [],
        accepted: 0,
        dropped: 0,
        total: { count: 0, exact: true },
        more: false,
      },
    ],
  );
  assert.deepEqual(
    requests,
    [1, 2, 3, 4].map((page) => ({
      query: "synthetic query",
      owner: "Example-Org",
      limit: "7",
      page,
    })),
  );
  assert.deepEqual(
    state.progress[0].results.map(({ name }) => name),
    ["lower-case-owner", "upper-case-owner"],
  );
  assert.equal(state.progress[0].more, false);
});

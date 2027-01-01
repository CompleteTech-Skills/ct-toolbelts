import assert from "node:assert/strict";
import test from "node:test";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const query = "same synthetic query";
const limit = 4;
const owners = { advancing: "owner-a", ending: "owner-b" };
const searchUrl = (owner, page) => {
  const url = new URL("https://skillsmp.com/api/v1/skills/search");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("creator", owner);
  if (page > 1) url.searchParams.set("page", String(page));
  return url.href;
};

const skill = (name, owner) => ({
  name,
  author: owner,
  description: `Synthetic ${name}`,
  skillUrl: `https://skillsmp.com/creators/${owner}/repo/${name}`,
  githubUrl: `https://github.com/${owner}/repo/tree/main/${name}`,
});

const exchange = (owner, page, response) => ({
  request: { method: "GET", url: searchUrl(owner, page), auth: "none" },
  response: { status: 200, body: response },
});

const success = (skills, hasNext) => ({
  success: true,
  data: { skills, pagination: { hasNext } },
});

function setup(exchanges) {
  const replay = createReplayFetch(
    { exchanges },
    {
      mode: "sequential",
      trackCompletion: true,
    },
  );
  const requests = [];
  const connector = createSkillsmpConnector({
    fetch: async (url, init) => {
      requests.push({ url, method: init.method, headers: init.headers });
      return replay(url, init);
    },
    now: () => 0,
  });
  const source = {
    source: connector.source,
    search: (input, signal) => connector.search(input, signal),
  };
  return { connector, source, replay, requests };
}

async function start(connector, owner) {
  const input = { text: query, owner, limit, page: 1 };
  const first = await connector.search(input);
  assert.equal(first.ok, true);
  return {
    input,
    state: {
      progress: [
        {
          source: connector.source,
          page: 1,
          results: first.results,
          more: first.more,
        },
      ],
      skipped: [],
    },
  };
}

test("replay keeps identical owner queries on their own continuation pages", async () => {
  const { connector, source, replay, requests } = setup([
    exchange(
      owners.advancing,
      1,
      success([skill("a-one", owners.advancing)], true),
    ),
    exchange(owners.ending, 1, success([skill("b-one", owners.ending)], true)),
    exchange(owners.advancing, 2, success([], true)),
    exchange(owners.ending, 2, success([skill("b-two", owners.ending)], false)),
    exchange(
      owners.advancing,
      3,
      success([skill("a-three", owners.advancing)], false),
    ),
  ]);

  const a = await start(connector, owners.advancing);
  const b = await start(connector, owners.ending);
  const aPage2 = await continueSourcePages([source], a.input, a.state, {
    timeLimitMs: 100,
  });
  const bPage2 = await continueSourcePages([source], b.input, b.state, {
    timeLimitMs: 100,
  });
  const aPage3 = await continueSourcePages([source], a.input, aPage2, {
    timeLimitMs: 100,
  });

  assert.deepEqual(
    aPage2.progress.map(({ page, results, more }) => ({
      page,
      results: results.map(({ name }) => name),
      more,
    })),
    [{ page: 2, results: ["a-one"], more: true }],
  );
  assert.deepEqual(
    bPage2.progress.map(({ page, results, more }) => ({
      page,
      results: results.map(({ name }) => name),
      more,
    })),
    [{ page: 2, results: ["b-one", "b-two"], more: false }],
  );
  assert.deepEqual(
    aPage3.progress.map(({ page, results, more }) => ({
      page,
      results: results.map(({ name }) => name),
      more,
    })),
    [{ page: 3, results: ["a-one", "a-three"], more: false }],
  );
  assert.deepEqual(
    requests.map(({ url }) => url),
    [
      searchUrl(owners.advancing, 1),
      searchUrl(owners.ending, 1),
      searchUrl(owners.advancing, 2),
      searchUrl(owners.ending, 2),
      searchUrl(owners.advancing, 3),
    ],
  );
  assert.ok(
    requests.every(
      ({ method, headers }) =>
        method === "GET" && Object.keys(headers).length === 0,
    ),
  );
  replay.assertComplete();
});

test("saved intermediate failure stays with its owner and leaves the other reply available", async () => {
  const failed = exchange(owners.advancing, 2, {
    error: "service_unavailable",
  });
  failed.response.status = 503;
  const { connector, source, replay, requests } = setup([
    exchange(
      owners.advancing,
      1,
      success([skill("a-one", owners.advancing)], true),
    ),
    exchange(owners.ending, 1, success([skill("b-one", owners.ending)], true)),
    failed,
    exchange(owners.ending, 2, success([skill("b-two", owners.ending)], false)),
  ]);

  const a = await start(connector, owners.advancing);
  const b = await start(connector, owners.ending);
  const aPage2 = await continueSourcePages([source], a.input, a.state, {
    timeLimitMs: 100,
  });
  const bPage2 = await continueSourcePages([source], b.input, b.state, {
    timeLimitMs: 100,
  });

  assert.deepEqual(aPage2.skipped, [
    { source: "skillsmp", reason: "offline", message: "Source is offline." },
  ]);
  assert.deepEqual(aPage2.lastSuccessfulMoreBySource, { skillsmp: true });
  assert.deepEqual(
    bPage2.progress.map(({ page, results, more }) => ({
      page,
      results: results.map(({ name }) => name),
      more,
    })),
    [{ page: 2, results: ["b-one", "b-two"], more: false }],
  );
  assert.deepEqual(
    requests.map(({ url }) => url),
    [
      searchUrl(owners.advancing, 1),
      searchUrl(owners.ending, 1),
      searchUrl(owners.advancing, 2),
      searchUrl(owners.ending, 2),
    ],
  );
  replay.assertComplete();
});

import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import {
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const FIRST_UNSAFE = Number.MAX_SAFE_INTEGER + 1;
const fixedNow = () => Date.UTC(2026, 0, 1);

function agentskillExchange({ text, limit = 10, page, name }) {
  const url = new URL("https://agentskill.sh/api/skills");
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(limit));
  if (page !== undefined && page > 1) {
    url.searchParams.set("page", String(page));
  }
  return {
    request: { method: "GET", url: url.href, auth: "none" },
    response: {
      status: 200,
      body: {
        data: [{ slug: `example/${name}`, name }],
        hasMore: false,
      },
    },
  };
}

function skillsmpExchange({ text, limit = 10, page, name }) {
  const url = new URL("https://skillsmp.com/api/v1/skills/search");
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(limit));
  if (page !== undefined && page > 1) {
    url.searchParams.set("page", String(page));
  }
  return {
    request: { method: "GET", url: url.href, auth: "none" },
    response: {
      status: 200,
      body: {
        success: true,
        data: {
          skills: [
            {
              name,
              skillUrl: `https://skillsmp.com/skills/${name}`,
              stars: 1,
            },
          ],
          pagination: { hasNext: false },
        },
      },
    },
  };
}

test("checkSearchInput keeps exact safe page numbers and rejects unsafe or fractional pages", () => {
  assert.deepEqual(checkSearchInput({ text: "pdf" }), {
    text: "pdf",
    limit: 10,
    page: 1,
  });
  assert.deepEqual(checkSearchInput({ text: "pdf", page: undefined }), {
    text: "pdf",
    limit: 10,
    page: 1,
  });
  assert.deepEqual(checkSearchInput({ text: "pdf", page: 1 }), {
    text: "pdf",
    limit: 10,
    page: 1,
  });
  assert.deepEqual(checkSearchInput({ text: "pdf", page: MAX_SAFE }), {
    text: "pdf",
    limit: 10,
    page: MAX_SAFE,
  });

  for (const page of [
    0,
    -1,
    0.5,
    1.5,
    2 ** 52 - 0.5,
    FIRST_UNSAFE,
    FIRST_UNSAFE + 2,
    1e20,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NaN,
    "2",
  ]) {
    assert.throws(
      () => checkSearchInput({ text: "pdf", page }),
      RangeError,
      `expected RangeError for page=${String(page)}`,
    );
  }
});

test("checkSearchInput preserves the existing limit range", () => {
  assert.deepEqual(checkSearchInput({ text: "pdf", limit: 1 }), {
    text: "pdf",
    limit: 1,
    page: 1,
  });
  assert.deepEqual(checkSearchInput({ text: "pdf", limit: 50 }), {
    text: "pdf",
    limit: 50,
    page: 1,
  });
  for (const limit of [0, -1, 1.5, 51, FIRST_UNSAFE, Number.NaN]) {
    assert.throws(
      () => checkSearchInput({ text: "pdf", limit }),
      RangeError,
      `expected RangeError for limit=${String(limit)}`,
    );
  }
});

test("agentskill.sh replays safe max page, rejects unsafe/fractional pages without consuming fixtures, and serves later page", async () => {
  const replay = createReplayFetch(
    {
      exchanges: [
        agentskillExchange({ text: "pdf", name: "default-page" }),
        agentskillExchange({
          text: "pdf",
          page: MAX_SAFE,
          name: "max-safe-page",
        }),
        agentskillExchange({ text: "pdf", page: 2, name: "ordinary-page-2" }),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  let calls = 0;
  const fetch = (url, init) => {
    calls += 1;
    return replay(url, init);
  };
  const connector = createAgentskillShConnector({ fetch, now: fixedNow });

  const first = await connector.search({ text: "pdf" });
  assert.equal(first.ok, true);
  assert.deepEqual(
    first.results.map((item) => item.name),
    ["default-page"],
  );
  assert.equal(calls, 1);
  assert.deepEqual(replay.remainingPositions, [2, 3]);

  const maxSafe = await connector.search({ text: "pdf", page: MAX_SAFE });
  assert.equal(maxSafe.ok, true);
  assert.deepEqual(
    maxSafe.results.map((item) => item.name),
    ["max-safe-page"],
  );
  assert.equal(calls, 2);
  assert.deepEqual(replay.remainingPositions, [3]);

  await assert.rejects(
    connector.search({ text: "pdf", page: FIRST_UNSAFE }),
    RangeError,
  );
  await assert.rejects(
    connector.search({ text: "pdf", page: 1.5 }),
    RangeError,
  );
  assert.equal(calls, 2);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [3]);

  const second = await connector.search({ text: "pdf", page: 2 });
  assert.equal(second.ok, true);
  assert.deepEqual(
    second.results.map((item) => item.name),
    ["ordinary-page-2"],
  );
  assert.equal(calls, 3);
  replay.assertComplete();
});

test("skillsmp replays safe max page, rejects unsafe/fractional pages without consuming fixtures, and serves later page", async () => {
  const replay = createReplayFetch(
    {
      exchanges: [
        skillsmpExchange({ text: "pdf", name: "default-page" }),
        skillsmpExchange({
          text: "pdf",
          page: MAX_SAFE,
          name: "max-safe-page",
        }),
        skillsmpExchange({ text: "pdf", page: 2, name: "ordinary-page-2" }),
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  let calls = 0;
  const fetch = (url, init) => {
    calls += 1;
    return replay(url, init);
  };
  const connector = createSkillsmpConnector({ fetch, now: fixedNow });

  const first = await connector.search({ text: "pdf" });
  assert.equal(first.ok, true);
  assert.deepEqual(
    first.results.map((item) => item.name),
    ["default-page"],
  );
  assert.equal(calls, 1);
  assert.deepEqual(replay.remainingPositions, [2, 3]);

  const maxSafe = await connector.search({ text: "pdf", page: MAX_SAFE });
  assert.equal(maxSafe.ok, true);
  assert.deepEqual(
    maxSafe.results.map((item) => item.name),
    ["max-safe-page"],
  );
  assert.equal(calls, 2);
  assert.deepEqual(replay.remainingPositions, [3]);

  await assert.rejects(
    connector.search({ text: "pdf", page: FIRST_UNSAFE }),
    RangeError,
  );
  await assert.rejects(
    connector.search({ text: "pdf", page: 2.25 }),
    RangeError,
  );
  assert.equal(calls, 2);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [3]);

  const second = await connector.search({ text: "pdf", page: 2 });
  assert.equal(second.ok, true);
  assert.deepEqual(
    second.results.map((item) => item.name),
    ["ordinary-page-2"],
  );
  assert.equal(calls, 3);
  replay.assertComplete();
});

test("skills.sh rejects unsafe/fractional pages and preserves unsupported pagination handling", async () => {
  let loadCalls = 0;
  let searchCalls = 0;
  const connector = createSkillsShConnector({
    loadSearch: async () => {
      loadCalls += 1;
      return async (query, options) => {
        searchCalls += 1;
        assert.equal(query, "pdf");
        assert.equal(options.limit, 10);
        return [{ name: "skill-one", source: "example/repo", installs: 5 }];
      };
    },
  });

  await assert.rejects(
    connector.search({ text: "pdf", page: FIRST_UNSAFE }),
    RangeError,
  );
  await assert.rejects(
    connector.search({ text: "pdf", page: 1.5 }),
    RangeError,
  );
  assert.equal(loadCalls, 0);
  assert.equal(searchCalls, 0);

  assert.deepEqual(await connector.search({ text: "pdf", page: 2 }), {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.deepEqual(await connector.search({ text: "pdf", page: MAX_SAFE }), {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.equal(loadCalls, 0);
  assert.equal(searchCalls, 0);

  const first = await connector.search({ text: "pdf" });
  assert.equal(first.ok, true);
  assert.deepEqual(
    first.results.map((item) => item.name),
    ["skill-one"],
  );
  assert.equal(loadCalls, 1);
  assert.equal(searchCalls, 1);
});

test("direct contract helper rejects unsafe pages before requestJson or replay runs", async () => {
  const replay = createReplayFetch(
    {
      exchanges: [
        {
          request: {
            method: "GET",
            url: "https://catalog.example.test/search?page=2&q=pdf",
            auth: "none",
          },
          response: { status: 200, body: { page: 2 } },
        },
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const runSearch = async (rawInput) => {
    const checked = checkSearchInput(rawInput);
    const url = new URL("https://catalog.example.test/search");
    url.searchParams.set("q", checked.text);
    url.searchParams.set("page", String(checked.page));
    return requestJson(replay, url.href, { now: fixedNow });
  };

  await assert.rejects(
    runSearch({ text: "pdf", page: FIRST_UNSAFE }),
    RangeError,
  );
  await assert.rejects(runSearch({ text: "pdf", page: 1.5 }), RangeError);
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [1]);

  const result = await runSearch({ text: "pdf", page: 2 });
  assert.deepEqual(result, { ok: true, body: { page: 2 } });
  replay.assertComplete();
});

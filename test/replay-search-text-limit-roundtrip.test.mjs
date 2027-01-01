import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const ENDPOINT = "https://skillsmp.com/api/v1/skills/search";
const FIXED_NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const MAX_TEXT_UTF16 = 200;
const SUPPLEMENTARY = "🧵";

const neighborA = `${"a".repeat(MAX_TEXT_UTF16 - 1)}x`;
const neighborB = `${"a".repeat(MAX_TEXT_UTF16 - 1)}y`;
const supplementaryText = `${"b".repeat(MAX_TEXT_UTF16 - SUPPLEMENTARY.length)}${SUPPLEMENTARY}`;
const paddedNeighborA = ` \t${neighborA}\r\n `;
const paddedSupplementary = `\u00a0${supplementaryText}  `;
const tooLongAscii = `${neighborA}z`;
const tooLongSplitSurrogate = `${"b".repeat(MAX_TEXT_UTF16 - 1)}${SUPPLEMENTARY}`;

assert.equal(neighborA.length, MAX_TEXT_UTF16);
assert.equal(neighborB.length, MAX_TEXT_UTF16);
assert.equal(supplementaryText.length, MAX_TEXT_UTF16);
assert.equal(paddedNeighborA.trim(), neighborA);
assert.equal(paddedSupplementary.trim(), supplementaryText);
assert.equal(tooLongAscii.length, MAX_TEXT_UTF16 + 1);
assert.equal(tooLongSplitSurrogate.length, MAX_TEXT_UTF16 + 1);

function buildSearchUrl(text, options = {}) {
  const limit = options.limit ?? 10;
  const page = options.page ?? 1;
  const url = new URL(ENDPOINT);
  url.searchParams.set("q", text);
  url.searchParams.set("limit", String(limit));
  if (options.owner !== undefined)
    url.searchParams.set("creator", options.owner);
  if (page > 1) url.searchParams.set("page", String(page));
  return url.href;
}

function makeRawSkill(name, owner, repoName, stars) {
  return {
    name,
    description: `${name} synthetic fixture description`,
    author: owner,
    skillUrl: `https://skillsmp.com/creators/${owner}/${repoName}`,
    githubUrl: `https://github.com/${owner}/${repoName}`,
    stars,
  };
}

function makeExpectedListing(name, owner, repoName, stars) {
  return {
    source: "skillsmp",
    name,
    description: `${name} synthetic fixture description`,
    provider: owner,
    listingUrl: `https://skillsmp.com/creators/${owner}/${repoName}`,
    repo: `github.com/${owner}/${repoName}`,
    scores: [{ label: "GitHub stars", value: stars }],
  };
}

function makeExchange(text, options, skill, pagination) {
  return {
    request: {
      method: "GET",
      url: buildSearchUrl(text, options),
      auth: "none",
    },
    response: {
      status: 200,
      headers: { "content-type": "application/json" },
      body: {
        success: true,
        data: {
          skills: [skill],
          pagination,
        },
      },
    },
  };
}

function disableNetwork(t) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("Network access is disabled in offline replay tests.");
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

function createObservedConnector(exchanges) {
  const replay = createReplayFetch(
    { exchanges },
    { mode: "sequential", trackCompletion: true },
  );
  const ledger = createConnectorReplayRequestLedger({ exchanges });
  const observed = [];

  const connector = createSkillsmpConnector({
    now: () => FIXED_NOW,
    fetch: async (url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "error");
      assert.deepEqual(init.headers, {});
      const parsed = new URL(url);
      observed.push({
        origin: parsed.origin,
        pathname: parsed.pathname,
        q: parsed.searchParams.get("q"),
        creator: parsed.searchParams.get("creator"),
        limit: parsed.searchParams.get("limit"),
        page: parsed.searchParams.get("page"),
      });
      const [replayResponse, ledgerResponse] = await Promise.all([
        replay(url, init),
        ledger.fetch(url, init),
      ]);
      assert.equal(ledgerResponse.status, replayResponse.status);
      return replayResponse;
    },
  });

  return { connector, replay, ledger, observed };
}

test("replays distinct fixtures at the UTF-16 search text limit including supplementary ending and trimmed copies", async (t) => {
  disableNetwork(t);

  const entries = [
    {
      input: { text: neighborA, owner: "alpha-org", limit: 5, page: 1 },
      expectedQuery: neighborA,
      skill: makeRawSkill("Neighbor X", "alpha-org", "neighbor-x", 11),
      expectedListing: makeExpectedListing(
        "Neighbor X",
        "alpha-org",
        "neighbor-x",
        11,
      ),
      pagination: { hasNext: true, total: 8, totalIsExact: true },
    },
    {
      input: { text: neighborB, owner: "beta-org", limit: 5, page: 1 },
      expectedQuery: neighborB,
      skill: makeRawSkill("Neighbor Y", "beta-org", "neighbor-y", 22),
      expectedListing: makeExpectedListing(
        "Neighbor Y",
        "beta-org",
        "neighbor-y",
        22,
      ),
      pagination: { hasNext: false, total: 1, totalIsExact: true },
    },
    {
      input: {
        text: supplementaryText,
        owner: "gamma-org",
        limit: 5,
        page: 1,
      },
      expectedQuery: supplementaryText,
      skill: makeRawSkill(
        "Supplementary End",
        "gamma-org",
        "supplementary-end",
        33,
      ),
      expectedListing: makeExpectedListing(
        "Supplementary End",
        "gamma-org",
        "supplementary-end",
        33,
      ),
      pagination: { hasNext: true, total: 4, totalIsExact: false },
    },
    {
      input: { text: paddedNeighborA, owner: "alpha-org", limit: 5, page: 2 },
      expectedQuery: neighborA,
      skill: makeRawSkill(
        "Neighbor X Trimmed Page 2",
        "alpha-org",
        "neighbor-x-page-2",
        44,
      ),
      expectedListing: makeExpectedListing(
        "Neighbor X Trimmed Page 2",
        "alpha-org",
        "neighbor-x-page-2",
        44,
      ),
      pagination: { hasNext: false, total: 8, totalIsExact: true },
    },
    {
      input: {
        text: paddedSupplementary,
        owner: "gamma-org",
        limit: 5,
        page: 2,
      },
      expectedQuery: supplementaryText,
      skill: makeRawSkill(
        "Supplementary Trimmed Page 2",
        "gamma-org",
        "supplementary-page-2",
        55,
      ),
      expectedListing: makeExpectedListing(
        "Supplementary Trimmed Page 2",
        "gamma-org",
        "supplementary-page-2",
        55,
      ),
      pagination: { hasNext: false, total: 4, totalIsExact: false },
    },
  ];

  const exchanges = entries.map((entry) =>
    makeExchange(
      entry.expectedQuery,
      entry.input,
      entry.skill,
      entry.pagination,
    ),
  );
  const { connector, replay, ledger, observed } =
    createObservedConnector(exchanges);

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const result = await connector.search(entry.input);
    assert.deepEqual(result, {
      ok: true,
      results: [entry.expectedListing],
      more: entry.pagination.hasNext,
      total: {
        count: entry.pagination.total,
        exact: entry.pagination.totalIsExact,
      },
      dropped: 0,
    });
    assert.equal(replay.remainingCount, entries.length - index - 1);
  }

  assert.equal(observed.length, entries.length);
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const expectedPage = entry.input.page > 1 ? String(entry.input.page) : null;
    assert.deepEqual(observed[index], {
      origin: "https://skillsmp.com",
      pathname: "/api/v1/skills/search",
      q: entry.expectedQuery,
      creator: entry.input.owner,
      limit: String(entry.input.limit),
      page: expectedPage,
    });
  }

  assert.equal(replay.remainingCount, 0);
  replay.assertComplete?.();
  assert.deepEqual(ledger.compare(), { equal: true });
});

test("queries beyond the UTF-16 limit fail before consuming a fixture and leave the valid neighbor intact", async (t) => {
  disableNetwork(t);

  const neighborInput = {
    text: neighborA,
    owner: "alpha-org",
    limit: 5,
    page: 2,
  };
  const supplementaryInput = {
    text: supplementaryText,
    owner: "gamma-org",
    limit: 5,
    page: 3,
  };

  const neighborSkill = makeRawSkill(
    "Valid Neighbor After Reject",
    "alpha-org",
    "valid-neighbor",
    101,
  );
  const supplementarySkill = makeRawSkill(
    "Valid Supplementary After Reject",
    "gamma-org",
    "valid-supplementary",
    202,
  );

  const exchanges = [
    makeExchange(neighborA, neighborInput, neighborSkill, {
      hasNext: true,
      total: 12,
      totalIsExact: true,
    }),
    makeExchange(supplementaryText, supplementaryInput, supplementarySkill, {
      hasNext: false,
      total: 15,
      totalIsExact: false,
    }),
  ];

  const { connector, replay, ledger, observed } =
    createObservedConnector(exchanges);

  for (const invalidText of [
    tooLongAscii,
    ` ${tooLongAscii} `,
    tooLongSplitSurrogate,
  ]) {
    await assert.rejects(
      connector.search({
        text: invalidText,
        owner: "alpha-org",
        limit: 5,
        page: 2,
      }),
      RangeError,
    );
    assert.equal(observed.length, 0);
    assert.equal(replay.remainingCount, 2);
    assert.deepEqual(replay.remainingPositions, [1, 2]);
  }

  const neighborResult = await connector.search(neighborInput);
  assert.deepEqual(neighborResult, {
    ok: true,
    results: [
      makeExpectedListing(
        "Valid Neighbor After Reject",
        "alpha-org",
        "valid-neighbor",
        101,
      ),
    ],
    more: true,
    total: { count: 12, exact: true },
    dropped: 0,
  });
  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0], {
    origin: "https://skillsmp.com",
    pathname: "/api/v1/skills/search",
    q: neighborA,
    creator: "alpha-org",
    limit: "5",
    page: "2",
  });
  assert.equal(replay.remainingCount, 1);
  assert.deepEqual(replay.remainingPositions, [2]);

  const supplementaryResult = await connector.search({
    ...supplementaryInput,
    text: paddedSupplementary,
  });
  assert.deepEqual(supplementaryResult, {
    ok: true,
    results: [
      makeExpectedListing(
        "Valid Supplementary After Reject",
        "gamma-org",
        "valid-supplementary",
        202,
      ),
    ],
    more: false,
    total: { count: 15, exact: false },
    dropped: 0,
  });
  assert.equal(observed.length, 2);
  assert.deepEqual(observed[1], {
    origin: "https://skillsmp.com",
    pathname: "/api/v1/skills/search",
    q: supplementaryText,
    creator: "gamma-org",
    limit: "5",
    page: "3",
  });
  assert.equal(replay.remainingCount, 0);
  replay.assertComplete?.();
  assert.deepEqual(ledger.compare(), { equal: true });
});

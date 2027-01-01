import assert from "node:assert/strict";
import test from "node:test";
import {
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const source = "synthetic-ownership";
const endpoint = "https://catalog.example.test/search";
const fixedNow = Date.UTC(2026, 11, 30, 12, 0, 0);

function pageUrl(text, page) {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  url.searchParams.set("page", String(page));
  return url.href;
}

function makeExchange(text, page, status, body, headers = {}) {
  return {
    request: {
      method: "GET",
      url: pageUrl(text, page),
      auth: "none",
    },
    response: {
      status,
      headers: {
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body }),
    },
  };
}

function createConnector(fetch) {
  return {
    source,
    async search(rawInput) {
      const input = checkSearchInput(rawInput);
      const response = await requestJson(
        fetch,
        pageUrl(input.text, input.page),
        {
          now: () => fixedNow,
          limitCodes: ["RATE_LIMITED"],
        },
      );
      if (!response.ok) return response;
      const body = response.body;
      if (
        typeof body !== "object" ||
        body === null ||
        !Array.isArray(body.results) ||
        typeof body.more !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      const checked = body.results.map(checkListing);
      const results = checked.filter((item) => item !== null);
      const dropped = checked.length - results.length;
      return {
        ok: true,
        results,
        more: body.more,
        ...(body.total === undefined ? {} : { total: body.total }),
        dropped,
      };
    },
  };
}

function assertListingOmissions(item, omittedFields) {
  for (const field of omittedFields) {
    assert.equal(
      Object.hasOwn(item, field),
      false,
      `${item.name} should omit ${field}`,
    );
  }
}

test("reused replay isolates downstream mutations across nested scores, markers, tags, categories, and page totals", async () => {
  const sharedScores = [
    { label: "relevance", value: 0.85, max: 1 },
    { label: "freshness", value: "recent" },
  ];
  const sharedOfficial = { basis: "publisher-verified" };
  const sharedTags = ["offline", "testing"];
  const sharedCategories = ["quality", "developer-tools"];

  const saved = {
    exchanges: [
      makeExchange("ownership", 1, 200, {
        results: [
          {
            source,
            name: "Alpha Tool",
            listingUrl: "https://items.example.test/alpha",
            provider: "Example Org",
            repo: "github.com/example-org/alpha",
            path: "skills/alpha",
            sourceVersion: "1.2.0",
            scores: sharedScores,
            official: sharedOfficial,
            tags: sharedTags,
            categories: sharedCategories,
          },
          {
            source,
            name: "Alpha Mirror",
            listingUrl: "https://items.example.test/alpha-mirror",
            provider: "Example Org",
            scores: sharedScores,
            official: sharedOfficial,
            tags: sharedTags,
            categories: sharedCategories,
          },
          {
            source,
            name: "Minimal Entry",
            listingUrl: "https://items.example.test/minimal",
            scores: [{ label: "rank", value: 0, max: 10 }],
          },
        ],
        more: true,
        total: { count: 12, exact: true },
      }),
    ],
  };

  const fixtureSnapshot = structuredClone(saved);
  const replay = createReplayFetch(saved, { mode: "reuse" });
  const connector = createConnector(replay);

  const first = await connector.search({ text: "ownership", page: 1 });
  assert.equal(first.ok, true);
  assert.equal(first.results.length, 3);
  assert.deepEqual(first.total, { count: 12, exact: true });

  // Mutate arrays and nested records returned to the first consumer.
  const [firstAlpha, firstMirror, firstMinimal] = first.results;
  firstAlpha.name = "Mutated Alpha";
  firstAlpha.provider = "Other Org";
  firstAlpha.scores[0].label = "tampered";
  firstAlpha.scores[0].value = 999;
  firstAlpha.scores[0].max = 1000;
  firstAlpha.scores.push({ label: "injected", value: 42 });
  firstAlpha.official.basis = "forged-claim";
  firstAlpha.tags[0] = "mutated-tag";
  firstAlpha.tags.push("extra-tag");
  firstAlpha.categories.splice(0, 1, "mutated-category");
  firstAlpha.categories.push("extra-category");

  // Shared metadata on the repeated sibling entry must remain isolated.
  assert.equal(firstMirror.name, "Alpha Mirror");
  assert.deepEqual(firstMirror.scores, [
    { label: "relevance", value: 0.85, max: 1 },
    { label: "freshness", value: "recent" },
  ]);
  assert.deepEqual(firstMirror.official, { basis: "publisher-verified" });
  assert.deepEqual(firstMirror.tags, ["offline", "testing"]);
  assert.deepEqual(firstMirror.categories, ["quality", "developer-tools"]);

  // Add previously omitted optional fields on Minimal Entry and mutate totals/envelope.
  firstMinimal.official = { basis: "added-by-consumer" };
  firstMinimal.tags = ["added-tag"];
  firstMinimal.categories = ["added-category"];
  firstMinimal.scores[0].value = 7;
  first.total.count = 0;
  first.total.exact = false;
  first.more = false;
  first.dropped = 9;
  first.results.push({
    source,
    name: "Injected Entry",
    listingUrl: "https://items.example.test/injected",
    scores: [],
  });

  // The original fixture object must remain unchanged.
  assert.deepEqual(saved, fixtureSnapshot);

  // Replay the same fixture through the same reuse fetch for a second consumer.
  const second = await connector.search({ text: "ownership", page: 1 });
  assert.equal(second.ok, true);
  assert.equal(second.more, true);
  assert.equal(second.dropped, 0);
  assert.deepEqual(second.total, { count: 12, exact: true });
  assert.equal(second.results.length, 3);

  const [secondAlpha, secondMirror, secondMinimal] = second.results;
  assert.deepEqual(secondAlpha, {
    source,
    name: "Alpha Tool",
    listingUrl: "https://items.example.test/alpha",
    provider: "Example Org",
    repo: "github.com/example-org/alpha",
    path: "skills/alpha",
    sourceVersion: "1.2.0",
    scores: [
      { label: "relevance", value: 0.85, max: 1 },
      { label: "freshness", value: "recent" },
    ],
    official: { basis: "publisher-verified" },
    tags: ["offline", "testing"],
    categories: ["quality", "developer-tools"],
  });
  assert.deepEqual(secondMirror, {
    source,
    name: "Alpha Mirror",
    listingUrl: "https://items.example.test/alpha-mirror",
    provider: "Example Org",
    scores: [
      { label: "relevance", value: 0.85, max: 1 },
      { label: "freshness", value: "recent" },
    ],
    official: { basis: "publisher-verified" },
    tags: ["offline", "testing"],
    categories: ["quality", "developer-tools"],
  });
  assertListingOmissions(secondMirror, ["repo", "path", "sourceVersion"]);

  assert.deepEqual(secondMinimal, {
    source,
    name: "Minimal Entry",
    listingUrl: "https://items.example.test/minimal",
    scores: [{ label: "rank", value: 0, max: 10 }],
  });
  assertListingOmissions(secondMinimal, [
    "provider",
    "repo",
    "path",
    "sourceVersion",
    "official",
    "tags",
    "categories",
  ]);
  assert.deepEqual(saved, fixtureSnapshot);
});

test("sequential replay preserves a failure followed by a successful page across consumers", async () => {
  const sharedMeta = {
    provider: "Shared Provider",
    official: { basis: "catalog-maintainer" },
    tags: ["shared-tag"],
    categories: ["shared-category"],
  };
  const saved = {
    exchanges: [
      makeExchange(
        "paged",
        1,
        429,
        { error: { code: "RATE_LIMITED" } },
        { "retry-after": "30" },
      ),
      makeExchange("paged", 1, 200, {
        results: [
          {
            source,
            name: "Page One First",
            listingUrl: "https://items.example.test/page-one-first",
            scores: [{ label: "fit", value: 3, max: 5 }],
            ...sharedMeta,
          },
          {
            source,
            name: "Page One Second",
            listingUrl: "https://items.example.test/page-one-second",
            scores: [{ label: "fit", value: 4, max: 5 }],
            ...sharedMeta,
          },
        ],
        more: true,
        total: { count: 2, exact: false },
      }),
      makeExchange("paged", 2, 200, {
        results: [
          {
            source,
            name: "Page Two Only",
            listingUrl: "https://items.example.test/page-two-only",
            scores: [{ label: "fit", value: 1 }],
          },
        ],
        more: false,
      }),
    ],
  };

  const fixtureSnapshot = structuredClone(saved);

  // Consumer 1 executes sequential replay and mutates every returned value.
  const firstReplay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const firstConnector = createConnector(firstReplay);

  const firstFailure = await firstConnector.search({ text: "paged", page: 1 });
  assert.deepEqual(firstFailure, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: fixedNow + 30_000,
  });
  firstFailure.kind = "offline";
  firstFailure.message = "consumer edited failure";
  firstFailure.retryAt = 0;

  const firstPageOne = await firstConnector.search({ text: "paged", page: 1 });
  assert.equal(firstPageOne.ok, true);
  assert.equal(firstPageOne.results.length, 2);
  firstPageOne.results[0].official.basis = "edited-basis";
  firstPageOne.results[0].tags.push("mutated");
  firstPageOne.results[0].categories.length = 0;
  firstPageOne.results[0].scores[0].value = -1;
  firstPageOne.total.count = 99;
  firstPageOne.total.exact = true;

  // Repeated sibling entry in the same page stays isolated from edits to entry 0.
  assert.deepEqual(firstPageOne.results[1].official, {
    basis: "catalog-maintainer",
  });
  assert.deepEqual(firstPageOne.results[1].tags, ["shared-tag"]);
  assert.deepEqual(firstPageOne.results[1].categories, ["shared-category"]);

  const firstPageTwo = await firstConnector.search({ text: "paged", page: 2 });
  assert.equal(firstPageTwo.ok, true);
  assert.equal(Object.hasOwn(firstPageTwo, "total"), false);
  firstPageTwo.total = { count: 1, exact: true };
  firstPageTwo.results[0].scores[0].max = 99;
  firstPageTwo.results[0].official = { basis: "invented" };

  assert.equal(firstReplay.remainingCount, 0);
  assert.doesNotThrow(() => firstReplay.assertComplete());
  assert.deepEqual(saved, fixtureSnapshot);

  // Consumer 2 replays the same fixture from the beginning.
  const secondReplay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const secondConnector = createConnector(secondReplay);

  const secondFailure = await secondConnector.search({
    text: "paged",
    page: 1,
  });
  assert.deepEqual(secondFailure, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: fixedNow + 30_000,
  });

  const secondPageOne = await secondConnector.search({
    text: "paged",
    page: 1,
  });
  assert.deepEqual(secondPageOne, {
    ok: true,
    results: [
      {
        source,
        name: "Page One First",
        listingUrl: "https://items.example.test/page-one-first",
        provider: "Shared Provider",
        scores: [{ label: "fit", value: 3, max: 5 }],
        official: { basis: "catalog-maintainer" },
        tags: ["shared-tag"],
        categories: ["shared-category"],
      },
      {
        source,
        name: "Page One Second",
        listingUrl: "https://items.example.test/page-one-second",
        provider: "Shared Provider",
        scores: [{ label: "fit", value: 4, max: 5 }],
        official: { basis: "catalog-maintainer" },
        tags: ["shared-tag"],
        categories: ["shared-category"],
      },
    ],
    more: true,
    total: { count: 2, exact: false },
    dropped: 0,
  });

  const secondPageTwo = await secondConnector.search({
    text: "paged",
    page: 2,
  });
  assert.deepEqual(secondPageTwo, {
    ok: true,
    results: [
      {
        source,
        name: "Page Two Only",
        listingUrl: "https://items.example.test/page-two-only",
        scores: [{ label: "fit", value: 1 }],
      },
    ],
    more: false,
    dropped: 0,
  });
  assert.equal(Object.hasOwn(secondPageTwo, "total"), false);
  assert.equal(Object.hasOwn(secondPageTwo.results[0].scores[0], "max"), false);
  assertListingOmissions(secondPageTwo.results[0], [
    "provider",
    "official",
    "tags",
    "categories",
  ]);

  assert.equal(secondReplay.remainingCount, 0);
  assert.doesNotThrow(() => secondReplay.assertComplete());
  assert.deepEqual(saved, fixtureSnapshot);
});

test("requestJson returns independent parsed bodies when consumers mutate nested raw data", async () => {
  const saved = {
    exchanges: [
      makeExchange("raw", 1, 200, {
        results: [
          {
            scores: [
              { label: "detail", value: { parts: [1, 2], weight: 0.5 } },
            ],
            tags: ["alpha"],
          },
        ],
        total: { count: 1, exact: true },
      }),
    ],
  };
  const fixtureSnapshot = structuredClone(saved);
  const replay = createReplayFetch(saved);

  const first = await requestJson(replay, pageUrl("raw", 1), {
    now: () => fixedNow,
  });
  assert.equal(first.ok, true);
  first.body.results[0].scores[0].value.parts.push(99);
  first.body.results[0].scores[0].value.weight = 10;
  first.body.results[0].tags.push("beta");
  first.body.total.count = 0;
  delete first.body.total.exact;

  assert.deepEqual(saved, fixtureSnapshot);

  const second = await requestJson(replay, pageUrl("raw", 1), {
    now: () => fixedNow,
  });
  assert.deepEqual(second, {
    ok: true,
    body: {
      results: [
        {
          scores: [{ label: "detail", value: { parts: [1, 2], weight: 0.5 } }],
          tags: ["alpha"],
        },
      ],
      total: { count: 1, exact: true },
    },
  });
  assert.deepEqual(saved, fixtureSnapshot);
});

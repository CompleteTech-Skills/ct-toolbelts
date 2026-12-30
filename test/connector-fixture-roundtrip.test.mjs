import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  UnexpectedRequestError,
  checkListing,
  checkSearchInput,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const SOURCE = "synthetic.example";
const BASE_URL = "https://example.test/search";
const FIXED_NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

const OPTIONAL_LISTING_FIELDS = [
  "description",
  "provider",
  "repo",
  "path",
  "refAndPath",
  "sourceVersion",
  "contentHash",
  "official",
  "tags",
  "categories",
];

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildSearchUrl(input) {
  const checked = checkSearchInput(input);
  const url = new URL(BASE_URL);
  url.searchParams.set("q", checked.text);
  if (checked.owner !== undefined) url.searchParams.set("owner", checked.owner);
  url.searchParams.set("limit", String(checked.limit));
  url.searchParams.set("page", String(checked.page));
  return url.href;
}

function createFixtureConnector(fetch, options = {}) {
  return {
    source: SOURCE,
    async search(input, signal) {
      const checked = checkSearchInput(input);
      if (options.installed === false) {
        return {
          ok: false,
          kind: "not-installed",
          message: "This source is not installed.",
        };
      }
      const response = await requestJson(fetch, buildSearchUrl(checked), {
        signal,
        now: options.now ?? (() => FIXED_NOW),
        limitCodes: options.limitCodes,
      });
      if (!response.ok) return response;
      const body = response.body;
      if (
        !isRecord(body) ||
        !Array.isArray(body.results) ||
        typeof body.more !== "boolean"
      ) {
        return {
          ok: false,
          kind: "bad-response",
          message: "The source returned an invalid response.",
        };
      }
      const results = [];
      let dropped = 0;
      for (const rawItem of body.results) {
        const listing = checkListing(rawItem);
        if (!listing) {
          dropped += 1;
          continue;
        }
        results.push(listing);
      }
      const result = {
        ok: true,
        results,
        more: body.more,
        dropped,
      };
      if (
        isRecord(body.total) &&
        typeof body.total.count === "number" &&
        Number.isInteger(body.total.count) &&
        body.total.count >= 0 &&
        typeof body.total.exact === "boolean"
      ) {
        result.total = { count: body.total.count, exact: body.total.exact };
      }
      return result;
    },
  };
}

function makeFixture(kind, query, exchanges) {
  return {
    source: SOURCE,
    retrieved: "2026-12-30",
    kind,
    query,
    note: "Synthetic offline fixture using the connector contract representation.",
    exchanges,
  };
}

function makeExchange(purpose, url, status, body, headers = {}) {
  return {
    purpose,
    request: { method: "GET", url, auth: "none" },
    response: {
      status,
      headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body }),
    },
    trimmed: [],
  };
}

async function roundTripFixture(dir, fileName, fixture) {
  const filePath = join(dir, fileName);
  const serialized = `${JSON.stringify(fixture, null, 2)}\n`;
  await writeFile(filePath, serialized, "utf8");
  const reopenedText = await readFile(filePath, "utf8");
  return { filePath, reopened: JSON.parse(reopenedText) };
}

test("saved fixtures survive a JSON file round trip and match the independent expected table", async (t) => {
  const tempRoot = await realpath(
    await mkdtemp(join(tmpdir(), "connector-fixture-roundtrip-")),
  );
  t.after(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  const richListing = {
    source: SOURCE,
    name: "Résumé Helper",
    listingUrl: "https://example.test/items/resume-helper",
    description: "Formats notes with café, 日本語, and кириллица labels.",
    provider: "Example Org",
    repo: "github.com/example-org/example-skills",
    path: "skills/resume-helper",
    refAndPath: "main:skills/resume-helper/SKILL.md",
    sourceVersion: "1.2.3",
    contentHash: "a".repeat(64),
    scores: [
      { label: "évaluations", value: 42, max: 50 },
      { label: "星数", value: 0, max: 100 },
      { label: "Рейтинг", value: "A+" },
    ],
    official: { basis: "listed by owner" },
    tags: ["résumé", "文書"],
    categories: ["writing-and-editing", "ドキュメント"],
  };

  const minimalListing = {
    source: SOURCE,
    name: "Minimal Item",
    listingUrl: "https://example.test/items/minimal-item",
    scores: [],
  };

  const zeroScoreListing = {
    source: SOURCE,
    name: "Zero Score Item",
    listingUrl: "https://example.test/items/zero-score",
    scores: [{ label: "installs", value: 0, max: 10 }],
  };

  const page2Listing = {
    source: SOURCE,
    name: "Continuation Item",
    listingUrl: "https://example.test/items/continuation-item",
    scores: [{ label: "⭐ stars", value: 7 }],
  };

  const scenarios = [
    {
      name: "empty page",
      fileName: "empty-page.json",
      input: { text: "empty", limit: 10, page: 1 },
      fixture: makeFixture("search", "empty", [
        makeExchange(
          "successful empty page",
          buildSearchUrl({ text: "empty", limit: 10, page: 1 }),
          200,
          { results: [], more: false, total: { count: 0, exact: true } },
        ),
      ]),
    },
    {
      name: "rich optional listing data and minimal listing",
      fileName: "rich-and-minimal.json",
      input: { text: "rich", limit: 10, page: 1 },
      fixture: makeFixture("search", "rich", [
        makeExchange(
          "rich optional fields, zero score, missing score, and unicode labels",
          buildSearchUrl({ text: "rich", limit: 10, page: 1 }),
          200,
          {
            results: [richListing, minimalListing, zeroScoreListing],
            more: false,
          },
        ),
      ]),
    },
    {
      name: "continuation page 1",
      fileName: "continuation.json",
      input: { text: "paged", limit: 1, page: 1 },
      fixture: makeFixture("search", "paged", [
        makeExchange(
          "continuation page 1",
          buildSearchUrl({ text: "paged", limit: 1, page: 1 }),
          200,
          {
            results: [minimalListing],
            more: true,
            total: { count: 2, exact: false },
          },
        ),
        makeExchange(
          "continuation page 2",
          buildSearchUrl({ text: "paged", limit: 1, page: 2 }),
          200,
          {
            results: [page2Listing],
            more: false,
            total: { count: 2, exact: false },
          },
        ),
      ]),
    },
    {
      name: "continuation page 2",
      fileName: "continuation.json",
      input: { text: "paged", limit: 1, page: 2 },
      reuseFile: true,
    },
    {
      name: "failure offline",
      fileName: "failure-offline.json",
      input: { text: "offline", limit: 10, page: 1 },
      fixture: makeFixture("failure", "offline", [
        makeExchange(
          "failure kind: offline (503)",
          buildSearchUrl({ text: "offline", limit: 10, page: 1 }),
          503,
          { error: "service_unavailable" },
        ),
      ]),
    },
    {
      name: "failure limit-reached",
      fileName: "failure-limit-reached.json",
      input: { text: "limit", limit: 10, page: 1 },
      fixture: makeFixture("failure", "limit", [
        makeExchange(
          "failure kind: limit-reached (429)",
          buildSearchUrl({ text: "limit", limit: 10, page: 1 }),
          429,
          { error: "rate_limited" },
          { "retry-after": "15" },
        ),
      ]),
    },
    {
      name: "failure sign-in-needed",
      fileName: "failure-sign-in-needed.json",
      input: { text: "signin", limit: 10, page: 1 },
      fixture: makeFixture("failure", "signin", [
        makeExchange(
          "failure kind: sign-in-needed (401)",
          buildSearchUrl({ text: "signin", limit: 10, page: 1 }),
          401,
          { error: "authentication_required" },
        ),
      ]),
    },
    {
      name: "failure bad-response (non-2xx)",
      fileName: "failure-bad-response.json",
      input: { text: "bad", limit: 10, page: 1 },
      fixture: makeFixture("failure", "bad", [
        makeExchange(
          "failure kind: bad-response (404)",
          buildSearchUrl({ text: "bad", limit: 10, page: 1 }),
          404,
          { error: "not_found" },
        ),
      ]),
    },
    {
      name: "failure bad-response (invalid contract body)",
      fileName: "failure-bad-body.json",
      input: { text: "badbody", limit: 10, page: 1 },
      fixture: makeFixture("failure", "badbody", [
        makeExchange(
          "failure kind: bad-response (missing results array)",
          buildSearchUrl({ text: "badbody", limit: 10, page: 1 }),
          200,
          { more: false },
        ),
      ]),
    },
    {
      name: "failure not-installed",
      fileName: "empty-page.json",
      input: { text: "empty", limit: 10, page: 1 },
      reuseFile: true,
      connectorOptions: { installed: false },
    },
  ];

  // Independent expected results keyed by scenario name.
  const expectedTable = {
    "empty page": {
      ok: true,
      results: [],
      more: false,
      total: { count: 0, exact: true },
      dropped: 0,
    },
    "rich optional listing data and minimal listing": {
      ok: true,
      results: [
        {
          source: "synthetic.example",
          name: "Résumé Helper",
          listingUrl: "https://example.test/items/resume-helper",
          description: "Formats notes with café, 日本語, and кириллица labels.",
          provider: "Example Org",
          repo: "github.com/example-org/example-skills",
          path: "skills/resume-helper",
          refAndPath: "main:skills/resume-helper/SKILL.md",
          sourceVersion: "1.2.3",
          contentHash:
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          scores: [
            { label: "évaluations", value: 42, max: 50 },
            { label: "星数", value: 0, max: 100 },
            { label: "Рейтинг", value: "A+" },
          ],
          official: { basis: "listed by owner" },
          tags: ["résumé", "文書"],
          categories: ["writing-and-editing", "ドキュメント"],
        },
        {
          source: "synthetic.example",
          name: "Minimal Item",
          listingUrl: "https://example.test/items/minimal-item",
          scores: [],
        },
        {
          source: "synthetic.example",
          name: "Zero Score Item",
          listingUrl: "https://example.test/items/zero-score",
          scores: [{ label: "installs", value: 0, max: 10 }],
        },
      ],
      more: false,
      dropped: 0,
    },
    "continuation page 1": {
      ok: true,
      results: [
        {
          source: "synthetic.example",
          name: "Minimal Item",
          listingUrl: "https://example.test/items/minimal-item",
          scores: [],
        },
      ],
      more: true,
      total: { count: 2, exact: false },
      dropped: 0,
    },
    "continuation page 2": {
      ok: true,
      results: [
        {
          source: "synthetic.example",
          name: "Continuation Item",
          listingUrl: "https://example.test/items/continuation-item",
          scores: [{ label: "⭐ stars", value: 7 }],
        },
      ],
      more: false,
      total: { count: 2, exact: false },
      dropped: 0,
    },
    "failure offline": {
      ok: false,
      kind: "offline",
      message: "The source could not be reached.",
    },
    "failure limit-reached": {
      ok: false,
      kind: "limit-reached",
      message: "The source rate limit was reached.",
      retryAt: FIXED_NOW + 15000,
    },
    "failure sign-in-needed": {
      ok: false,
      kind: "sign-in-needed",
      message: "The source requires sign-in.",
    },
    "failure bad-response (non-2xx)": {
      ok: false,
      kind: "bad-response",
      message: "The source returned an invalid response.",
    },
    "failure bad-response (invalid contract body)": {
      ok: false,
      kind: "bad-response",
      message: "The source returned an invalid response.",
    },
    "failure not-installed": {
      ok: false,
      kind: "not-installed",
      message: "This source is not installed.",
    },
  };

  const reopenedByFile = new Map();
  for (const scenario of scenarios) {
    if (!scenario.reuseFile) {
      const { reopened } = await roundTripFixture(
        tempRoot,
        scenario.fileName,
        scenario.fixture,
      );
      reopenedByFile.set(scenario.fileName, reopened);
    }
  }

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const saved = reopenedByFile.get(scenario.fileName);
      assert.ok(saved, `fixture not reopened for ${scenario.fileName}`);
      const fetch = createReplayFetch(saved);
      const connector = createFixtureConnector(
        fetch,
        scenario.connectorOptions,
      );
      const actual = await connector.search(scenario.input);
      assert.deepEqual(actual, expectedTable[scenario.name]);
    });
  }

  await t.test(
    "absent optional fields stay absent, zero scores differ from missing scores, and Unicode labels survive",
    async () => {
      const saved = reopenedByFile.get("rich-and-minimal.json");
      const connector = createFixtureConnector(createReplayFetch(saved));
      const actual = await connector.search({
        text: "rich",
        limit: 10,
        page: 1,
      });
      assert.equal(actual.ok, true);
      assert.equal(Object.hasOwn(actual, "total"), false);

      const [rich, minimal, zero] = actual.results;
      for (const field of OPTIONAL_LISTING_FIELDS) {
        assert.equal(
          Object.hasOwn(minimal, field),
          false,
          `minimal listing should not own ${field}`,
        );
        assert.equal(
          Object.hasOwn(zero, field),
          false,
          `zero-score listing should not own ${field}`,
        );
        assert.equal(
          Object.hasOwn(rich, field),
          true,
          `rich listing should own ${field}`,
        );
      }

      // Zero score is distinct from missing score.
      assert.equal(minimal.scores.length, 0);
      assert.equal(zero.scores.length, 1);
      assert.equal(zero.scores[0].value, 0);
      assert.equal(typeof zero.scores[0].value, "number");
      assert.equal(rich.scores[1].value, 0);
      assert.equal(Object.hasOwn(rich.scores[2], "max"), false);

      // Unicode labels and text survive JSON round trip without modification.
      assert.deepEqual(
        rich.scores.map((score) => score.label),
        ["évaluations", "星数", "Рейтинг"],
      );
      assert.equal(rich.name, "Résumé Helper");
      assert.deepEqual(rich.tags, ["résumé", "文書"]);
      assert.deepEqual(rich.categories, [
        "writing-and-editing",
        "ドキュメント",
      ]);
    },
  );

  await t.test(
    "sequential replay of reopened continuation fixture serves pages in order and rejects exhaustion",
    async () => {
      const saved = reopenedByFile.get("continuation.json");
      const connector = createFixtureConnector(
        createReplayFetch(saved, { mode: "sequential" }),
      );
      const first = await connector.search({
        text: "paged",
        limit: 1,
        page: 1,
      });
      const second = await connector.search({
        text: "paged",
        limit: 1,
        page: 2,
      });
      assert.deepEqual(first, expectedTable["continuation page 1"]);
      assert.deepEqual(second, expectedTable["continuation page 2"]);
      await assert.rejects(
        connector.search({ text: "paged", limit: 1, page: 1 }),
        UnexpectedRequestError,
      );
    },
  );
});

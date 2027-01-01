import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const SCORE_LABEL = "skills.sh installs";
const OFFICIAL_BASIS = "skills.sh official list";

test("drops fractional and imprecise install counts without shifting scores across repeated names", async () => {
  const calls = [];
  let loadCalls = 0;

  const rawPage = [
    { name: "shared-name", source: "Official-Owner/alpha", installs: 0 },
    { name: "shared-name", source: "Official-Owner/frac", installs: 12.5 },
    {
      name: "shared-name",
      source: "Official-Owner/safe-max",
      installs: MAX_SAFE,
    },
    {
      name: "shared-name",
      source: "ordinary-owner/unsafe-plus-one",
      installs: MAX_SAFE + 1,
    },
    {
      name: "shared-name",
      source: "ordinary-owner/safe-minus-one",
      installs: MAX_SAFE - 1,
    },
    { name: "shared-name", source: "ordinary-owner/tiny-frac", installs: 0.25 },
    { name: "shared-name", source: "ordinary-owner/huge", installs: 1e20 },
    { name: "shared-name", source: "docs.example.com", installs: 3.14 },
    { name: "shared-name", source: "docs.example.com", installs: 7 },
    { name: "ordinary-valid", source: "ordinary-owner/neg", installs: -1 },
    {
      name: "ordinary-valid",
      source: "ordinary-owner/nan",
      installs: Number.NaN,
    },
    {
      name: "ordinary-valid",
      source: "ordinary-owner/inf",
      installs: Number.POSITIVE_INFINITY,
    },
    { name: "ordinary-valid", source: "ordinary-owner/str", installs: "42" },
    { name: "ordinary-valid", source: "ordinary-owner/beta", installs: 15 },
  ];

  const connector = createSkillsShConnector({
    official: {
      owners: ["Official-Owner", "docs.example.com"],
    },
    loadSearch: async () => {
      loadCalls += 1;
      return async (query, options) => {
        calls.push({ query, options });
        return rawPage;
      };
    },
  });

  const result = await connector.search({
    text: "shared-name",
    limit: rawPage.length,
  });

  assert.equal(loadCalls, 1);
  assert.deepEqual(calls, [
    { query: "shared-name", options: { limit: rawPage.length } },
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.dropped, 9);
  assert.equal(result.more, true);
  assert.deepEqual(result.results, [
    {
      source: "skills.sh",
      name: "shared-name",
      listingUrl: "https://skills.sh/Official-Owner/alpha/shared-name",
      scores: [{ label: SCORE_LABEL, value: 0 }],
      provider: "Official-Owner",
      repo: "github.com/official-owner/alpha",
      official: { basis: OFFICIAL_BASIS },
    },
    {
      source: "skills.sh",
      name: "shared-name",
      listingUrl: "https://skills.sh/Official-Owner/safe-max/shared-name",
      scores: [{ label: SCORE_LABEL, value: MAX_SAFE }],
      provider: "Official-Owner",
      repo: "github.com/official-owner/safe-max",
      official: { basis: OFFICIAL_BASIS },
    },
    {
      source: "skills.sh",
      name: "shared-name",
      listingUrl: "https://skills.sh/ordinary-owner/safe-minus-one/shared-name",
      scores: [{ label: SCORE_LABEL, value: MAX_SAFE - 1 }],
      provider: "ordinary-owner",
      repo: "github.com/ordinary-owner/safe-minus-one",
    },
    {
      source: "skills.sh",
      name: "shared-name",
      listingUrl: "https://skills.sh/",
      scores: [{ label: SCORE_LABEL, value: 7 }],
    },
    {
      source: "skills.sh",
      name: "ordinary-valid",
      listingUrl: "https://skills.sh/ordinary-owner/beta/ordinary-valid",
      scores: [{ label: SCORE_LABEL, value: 15 }],
      provider: "ordinary-owner",
      repo: "github.com/ordinary-owner/beta",
    },
  ]);

  const domainListing = result.results[3];
  assert.equal(Object.hasOwn(domainListing, "provider"), false);
  assert.equal(Object.hasOwn(domainListing, "repo"), false);
  assert.equal(Object.hasOwn(domainListing, "official"), false);
  assert.equal(Object.hasOwn(result.results[2], "official"), false);
  assert.equal(Object.hasOwn(result.results[4], "official"), false);
});

test("all-invalid install page preserves raw page fullness and subsequent search recovers", async () => {
  const calls = [];
  let loadCalls = 0;

  const connector = createSkillsShConnector({
    official: { repos: ["official-org/trusted"] },
    loadSearch: async () => {
      loadCalls += 1;
      return async (query, options) => {
        calls.push({ query, options });
        if (query === "invalid-only") {
          return [
            {
              name: "frac-row",
              source: "official-org/trusted",
              installs: 1.5,
            },
            {
              name: "unsafe-row",
              source: "other-org/repo",
              installs: MAX_SAFE + 1,
            },
            {
              name: "domain-frac",
              source: "skills.example.org",
              installs: 9.9,
            },
          ];
        }
        return [
          {
            name: "recovered-zero",
            source: "official-org/trusted",
            installs: 0,
          },
          {
            name: "recovered-domain",
            source: "skills.example.org",
            installs: MAX_SAFE,
          },
        ];
      };
    },
  });

  const first = await connector.search({ text: "invalid-only", limit: 3 });
  assert.deepEqual(first, {
    ok: true,
    results: [],
    more: true,
    dropped: 3,
  });

  const second = await connector.search({ text: "valid-next", limit: 5 });
  assert.equal(loadCalls, 1);
  assert.deepEqual(calls, [
    { query: "invalid-only", options: { limit: 3 } },
    { query: "valid-next", options: { limit: 5 } },
  ]);
  assert.deepEqual(second, {
    ok: true,
    results: [
      {
        source: "skills.sh",
        name: "recovered-zero",
        listingUrl: "https://skills.sh/official-org/trusted/recovered-zero",
        scores: [{ label: SCORE_LABEL, value: 0 }],
        provider: "official-org",
        repo: "github.com/official-org/trusted",
        official: { basis: OFFICIAL_BASIS },
      },
      {
        source: "skills.sh",
        name: "recovered-domain",
        listingUrl: "https://skills.sh/",
        scores: [{ label: SCORE_LABEL, value: MAX_SAFE }],
      },
    ],
    more: false,
    dropped: 0,
  });
});

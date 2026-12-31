import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";

test("filters scoped search results to exact owner case-insensitively and preserves raw page accounting", async () => {
  const calls = [];
  const connector = createSkillsShConnector({
    official: {
      owners: ["Verified-Org"],
      repos: ["acme-tools/shared-skill", "acme/official-repo"],
    },
    loadSearch: async () => async (query, options) => {
      calls.push({ query, options });
      return [
        // Exact owner match with different casing, unofficial.
        {
          name: "pdf-helper",
          source: "acme/toolkit@pdf-helper",
          installs: 120,
        },
        // Exact owner match with repo-specific official marker.
        {
          name: "official-skill",
          source: "ACME/Official-Repo@official-skill",
          installs: 55,
        },
        // Similar login with suffix.
        {
          name: "acme-tools-skill",
          source: "acme-tools/shared-skill@acme-tools-skill",
          installs: 900,
        },
        // Similar login with prefix.
        {
          name: "my-acme-skill",
          source: "my-acme/toolkit@my-acme-skill",
          installs: 40,
        },
        // Unrelated owner that is on official owners list.
        {
          name: "verified-skill",
          source: "verified-org/skills@verified-skill",
          installs: 1000,
        },
        // Name suffix matches requested owner, provider does not.
        {
          name: "pdf-acme",
          source: "other-org/repo@pdf-acme",
          installs: 15,
        },
        // Domain-only row (missing provider) matching owner text.
        {
          name: "domain-docs",
          source: "acme.com",
          installs: 7,
        },
        // Domain-only row with subdomain.
        {
          name: "sub-domain-docs",
          source: "docs.acme.com",
          installs: 3,
        },
        // Exact owner match with zero installs.
        {
          name: "zero-installs",
          source: "Acme/Zero",
          installs: 0,
        },
      ];
    },
  });

  const result = await connector.search({
    text: "pdf",
    owner: "AcMe",
    limit: 9,
  });

  assert.deepEqual(calls, [
    { query: "pdf", options: { owner: "AcMe", limit: 9 } },
  ]);
  assert.equal(result.ok, true);
  // Raw page length is 9 and limit is 9, so more remains true despite drops.
  assert.equal(result.more, true);
  assert.equal(result.dropped, 6);
  assert.deepEqual(result.results, [
    {
      source: "skills.sh",
      name: "pdf-helper",
      listingUrl: "https://skills.sh/acme/toolkit/pdf-helper",
      provider: "acme",
      repo: "github.com/acme/toolkit",
      scores: [{ label: "skills.sh installs", value: 120 }],
    },
    {
      source: "skills.sh",
      name: "official-skill",
      listingUrl: "https://skills.sh/ACME/Official-Repo/official-skill",
      provider: "ACME",
      repo: "github.com/acme/official-repo",
      scores: [{ label: "skills.sh installs", value: 55 }],
      official: { basis: "skills.sh official list" },
    },
    {
      source: "skills.sh",
      name: "zero-installs",
      listingUrl: "https://skills.sh/Acme/Zero/zero-installs",
      provider: "Acme",
      repo: "github.com/acme/zero",
      scores: [{ label: "skills.sh installs", value: 0 }],
    },
  ]);

  // Official marker stays distinct from publisher identity.
  assert.equal(Object.hasOwn(result.results[0], "official"), false);
  assert.deepEqual(result.results[1].official, {
    basis: "skills.sh official list",
  });
  assert.equal(Object.hasOwn(result.results[2], "official"), false);
});

test("preserves unfiltered results including domain-only rows and unrelated owners", async () => {
  const connector = createSkillsShConnector({
    official: {
      owners: ["verified-org"],
      repos: ["other/official-repo"],
    },
    loadSearch: async () => async () => [
      {
        name: "community",
        source: "someone/repo@community",
        installs: 12,
      },
      {
        name: "official-repo-skill",
        source: "other/official-repo@skill",
        installs: 88,
      },
      {
        name: "verified-owner-skill",
        source: "verified-org/tools@skill",
        installs: 200,
      },
      {
        name: "docs",
        source: "docs.example.com",
        installs: 4,
      },
    ],
  });

  const result = await connector.search({ text: "docs", limit: 10 });

  assert.equal(result.ok, true);
  assert.equal(result.more, false);
  assert.equal(result.dropped, 0);
  assert.equal(result.results.length, 4);
  assert.equal(result.results[0].provider, "someone");
  assert.equal(Object.hasOwn(result.results[0], "official"), false);
  assert.deepEqual(result.results[1].official, {
    basis: "skills.sh official list",
  });
  assert.deepEqual(result.results[2].official, {
    basis: "skills.sh official list",
  });
  assert.equal(Object.hasOwn(result.results[3], "provider"), false);
  assert.equal(Object.hasOwn(result.results[3], "repo"), false);
  assert.equal(Object.hasOwn(result.results[3], "official"), false);
  assert.deepEqual(result.results[3].scores, [
    { label: "skills.sh installs", value: 4 },
  ]);
});

test("reuses one loaded search function across different owner scopes without cross-call leakage", async () => {
  let loadCount = 0;
  const seenOptions = [];
  const mixedItems = [
    { name: "alpha-tool", source: "alpha/kit@alpha-tool", installs: 10 },
    { name: "alpha-2-tool", source: "alpha-2/kit@alpha-2-tool", installs: 20 },
    { name: "beta-tool", source: "Beta/Kit@beta-tool", installs: 30 },
    { name: "beta-domain", source: "beta.example.com", installs: 5 },
    { name: "beta-official", source: "alpha/official@beta", installs: 50 },
  ];

  const connector = createSkillsShConnector({
    official: {
      owners: [],
      repos: ["alpha/official"],
    },
    loadSearch: async () => {
      loadCount += 1;
      return async (_query, options) => {
        seenOptions.push(options);
        return mixedItems;
      };
    },
  });

  const alphaRes = await connector.search({
    text: "tool",
    owner: "alpha",
    limit: 5,
  });
  const betaRes = await connector.search({
    text: "tool",
    owner: "beta",
    limit: 6,
  });
  const allRes = await connector.search({
    text: "tool",
    limit: 5,
  });

  assert.equal(loadCount, 1);
  assert.deepEqual(seenOptions, [
    { owner: "alpha", limit: 5 },
    { owner: "beta", limit: 6 },
    { limit: 5 },
  ]);

  assert.equal(alphaRes.ok, true);
  assert.equal(alphaRes.more, true);
  assert.equal(alphaRes.dropped, 3);
  assert.deepEqual(
    alphaRes.results.map((r) => r.name),
    ["alpha-tool", "beta-official"],
  );
  assert.equal(Object.hasOwn(alphaRes.results[0], "official"), false);
  assert.deepEqual(alphaRes.results[1].official, {
    basis: "skills.sh official list",
  });

  assert.equal(betaRes.ok, true);
  assert.equal(betaRes.more, false);
  assert.equal(betaRes.dropped, 4);
  assert.deepEqual(
    betaRes.results.map((r) => r.name),
    ["beta-tool"],
  );
  assert.equal(betaRes.results[0].provider, "Beta");
  assert.deepEqual(betaRes.results[0].scores, [
    { label: "skills.sh installs", value: 30 },
  ]);

  assert.equal(allRes.ok, true);
  assert.equal(allRes.more, true);
  assert.equal(allRes.dropped, 0);
  assert.equal(allRes.results.length, 5);
});

test("counts malformed rows and owner mismatches together in dropped", async () => {
  const connector = createSkillsShConnector({
    loadSearch: async () => async () => [
      null,
      { name: "bad-installs", source: "acme/tool", installs: -1 },
      { name: "wrong-owner", source: "other/tool", installs: 10 },
      { name: "domain-only", source: "acme.dev", installs: 10 },
      { name: "valid-match", source: "ACME/tool", installs: 1 },
    ],
  });

  const result = await connector.search({
    text: "tool",
    owner: "acme",
    limit: 10,
  });

  assert.equal(result.ok, true);
  assert.equal(result.more, false);
  assert.equal(result.dropped, 4);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].name, "valid-match");
  assert.equal(result.results[0].provider, "ACME");
});

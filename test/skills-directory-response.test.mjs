import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  mapSkillsDirectoryMainApiResponse,
  mapSkillsDirectoryRegistryResponse,
} from "../packages/connectors/src/skills-directory-response.ts";

const fixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/skills-directory.json", import.meta.url),
    "utf8",
  ),
);
const registryExchange = fixture.exchanges.find(
  (exchange) => exchange.purpose === "search, registry endpoint",
);
const missingKeyExchange = fixture.exchanges.find((exchange) =>
  exchange.purpose.includes("v1 endpoint without a key"),
);

test("maps the recorded main API missing-key response to sign-in-needed without setup steps", () => {
  const result = mapSkillsDirectoryMainApiResponse(missingKeyExchange.response);
  assert.equal(result.ok, false);
  assert.equal(result.kind, "sign-in-needed");
  assert.match(result.message, /skipped/i);
  assert.match(result.message, /key/i);
  assert.doesNotMatch(result.message, /https?:\/\//i);
  assert.doesNotMatch(result.message, /bearer|x-api-key|header/i);
  assert.equal("retryAt" in result, false);
});

test("rejects malformed or non-missing-key main API responses as bad-response", () => {
  const expected = {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  };
  for (const response of [
    null,
    undefined,
    { status: 200, body: { error: { code: "MISSING_API_KEY" } } },
    { status: 401, body: null },
    { status: 401, body: [] },
    { status: 401, body: {} },
    { status: 401, body: { error: "MISSING_API_KEY" } },
    { status: 401, body: { error: { code: "INVALID_KEY" } } },
    { status: 500, body: { error: { code: "MISSING_API_KEY" } } },
  ]) {
    assert.deepEqual(mapSkillsDirectoryMainApiResponse(response), expected);
  }
});

test("maps the recorded registry response preserving fields and public grade page links", () => {
  const result = mapSkillsDirectoryRegistryResponse(
    registryExchange.response.body,
  );
  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.more, true);
  assert.deepEqual(result.total, { count: 6, exact: false });
  assert.equal(result.results.length, 3);

  assert.deepEqual(result.results[0], {
    source: "skills-directory",
    name: "example-skill-1",
    listingUrl:
      "https://www.skillsdirectory.com/skills/example-org-1-example-skill-1",
    description: "Made-up description of a skill that works with PDF files.",
    provider: "example-org-1",
    repo: "github.com/example-org-1/example-skills",
    scores: [{ label: "GitHub stars", value: 10 }],
    tags: [
      "pdf",
      "example-tag-1",
      "example-tag-2",
      "example-tag-3",
      "example-tag-4",
    ],
    categories: ["ai-agents"],
  });

  for (const listing of result.results) {
    assert.equal("official" in listing, false);
    assert.equal("path" in listing, false);
    assert.equal("refAndPath" in listing, false);
    assert.equal("sourceVersion" in listing, false);
    assert.equal("contentHash" in listing, false);
    assert.equal("commit" in listing, false);
    assert.equal("grade" in listing, false);
    assert.equal(
      listing.scores.some((score) => /grade|security/i.test(score.label)),
      false,
    );
  }
});

test("never interprets verified as official and ignores unavailable grades, paths and commits", () => {
  const body = structuredClone(registryExchange.response.body);
  body.skills[0].verified = true;
  body.skills[0].grade = "A";
  body.skills[0].securityGrade = "A";
  body.skills[0].securityScore = 99;
  body.skills[0].path = "skills/example-skill-1";
  body.skills[0].commit = "0123456789abcdef0123456789abcdef01234567";

  const result = mapSkillsDirectoryRegistryResponse(body);
  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  const listing = result.results[0];
  assert.equal("official" in listing, false);
  assert.equal("path" in listing, false);
  assert.equal("commit" in listing, false);
  assert.equal("grade" in listing, false);
  assert.deepEqual(listing.scores, [{ label: "GitHub stars", value: 10 }]);
});

test("drops invalid rows and counts them while preserving valid rows", () => {
  const body = structuredClone(registryExchange.response.body);
  body.skills.push(
    null,
    "not-an-object",
    [],
    { name: "missing-slug" },
    { name: "empty-slug", slug: "   " },
    { name: "slash-slug", slug: "org/skill" },
    { name: "backslash-slug", slug: "org\\skill" },
    { name: "dot-slug", slug: ".." },
    { name: "surrogate-slug", slug: "\ud800" },
    { slug: "missing-name" },
    { name: "   ", slug: "blank-name" },
  );

  const result = mapSkillsDirectoryRegistryResponse(body);
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 3);
  assert.equal(result.dropped, 11);
});

test("handles missing optional values, zero stars, invalid repos and missing pagination", () => {
  const result = mapSkillsDirectoryRegistryResponse({
    registry: "skillsdirectory",
    skills: [
      {
        name: "minimal-skill",
        slug: "minimal skill+1",
      },
      {
        name: "zero-stars-skill",
        slug: "zero-stars-skill",
        stars: 0,
        repository: "not-a-repo",
        tags: ["", 42, "  valid-tag  "],
        category: "   ",
        author: "   ",
        description: "   ",
      },
      {
        name: "bad-stars-skill",
        slug: "bad-stars-skill",
        stars: -1,
        repository: "OrgName/RepoName",
      },
    ],
  });

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.more, false);
  assert.equal("total" in result, false);

  assert.deepEqual(result.results[0], {
    source: "skills-directory",
    name: "minimal-skill",
    listingUrl: "https://www.skillsdirectory.com/skills/minimal%20skill%2B1",
    scores: [],
  });

  assert.deepEqual(result.results[1], {
    source: "skills-directory",
    name: "zero-stars-skill",
    listingUrl: "https://www.skillsdirectory.com/skills/zero-stars-skill",
    scores: [{ label: "GitHub stars", value: 0 }],
    tags: ["valid-tag"],
  });

  assert.deepEqual(result.results[2], {
    source: "skills-directory",
    name: "bad-stars-skill",
    listingUrl: "https://www.skillsdirectory.com/skills/bad-stars-skill",
    provider: "orgname",
    repo: "github.com/orgname/reponame",
    scores: [],
  });
});

test("uses the GitHub repository owner as provider and omits provider for invalid repositories", () => {
  const result = mapSkillsDirectoryRegistryResponse({
    registry: "skillsdirectory",
    skills: [
      {
        name: "mismatched-author-skill",
        slug: "mismatched-author-skill",
        author: "example-org-9",
        repository: "Example-Org-1/example-skills",
      },
      {
        name: "invalid-repository-skill",
        slug: "invalid-repository-skill",
        author: "example-org-9",
        repository: "not-a-repository",
      },
      {
        name: "missing-repository-skill",
        slug: "missing-repository-skill",
        author: "example-org-9",
      },
    ],
  });

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.results[0].provider, "example-org-1");
  assert.equal(
    result.results[0].repo,
    "github.com/example-org-1/example-skills",
  );
  assert.equal("provider" in result.results[1], false);
  assert.equal("provider" in result.results[2], false);
});

test("rejects malformed registry bodies as bad-response", () => {
  const expected = {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  };
  for (const body of [
    null,
    undefined,
    "string",
    42,
    [],
    {},
    { registry: "other", skills: [] },
    { registry: "skillsdirectory", skills: {} },
    { registry: "skillsdirectory" },
  ]) {
    assert.deepEqual(mapSkillsDirectoryRegistryResponse(body), expected);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { createOwnOrganizationConnector } from "../packages/connectors/src/own-organizations.ts";

function makeResponse(status, body) {
  return {
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  };
}

function identity(listing) {
  return `${listing.repo}#${listing.path}`;
}

function expectedCalls(...owners) {
  return owners.flatMap((owner) => [
    `/orgs/${owner}/repos`,
    `/repos/${owner}/shared/git/trees/main`,
    `/repos/${owner}/nested-skills/git/trees/main`,
  ]);
}

test("public organization pages turn over when marked organizations change", async () => {
  let marked = [{ login: "alpha" }, { login: "beta" }];
  const calls = [];
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (
        parsed.pathname === "/orgs/alpha/repos" ||
        parsed.pathname === "/orgs/beta/repos"
      ) {
        const owner = parsed.pathname.split("/")[2];
        return makeResponse(200, [
          {
            full_name: `${owner}/shared`,
            default_branch: "main",
            private: false,
          },
          {
            full_name: `${owner}/nested-skills`,
            default_branch: "main",
            private: false,
          },
        ]);
      }
      const match = parsed.pathname.match(
        /^\/repos\/(alpha|beta)\/(shared|nested-skills)\/git\/trees\/main$/,
      );
      assert.ok(match, `unexpected request ${parsed.href}`);
      const [, owner, repo] = match;
      const path = repo === "shared" ? "SKILL.md" : "skills/shared/SKILL.md";
      return makeResponse(200, {
        truncated: owner === "beta" && repo === "nested-skills",
        tree: [{ path, type: "blob" }],
      });
    },
    now: () => 1_800_000_000_000,
    organizations: async () => marked,
    token: async () => null,
  });

  const firstPage = await connector.search({
    text: "shared",
    limit: 2,
    page: 1,
  });
  const secondPage = await connector.search({
    text: "shared",
    limit: 2,
    page: 2,
  });
  assert.equal(firstPage.ok, true);
  assert.equal(secondPage.ok, true);
  if (!firstPage.ok || !secondPage.ok) return;
  assert.deepEqual(firstPage.results.map(identity), [
    "github.com/alpha/shared#.",
    "github.com/alpha/nested-skills#skills/shared",
  ]);
  assert.deepEqual(secondPage.results.map(identity), [
    "github.com/beta/shared#.",
    "github.com/beta/nested-skills#skills/shared",
  ]);
  assert.equal(
    secondPage.more,
    true,
    "truncated public tree keeps search incomplete",
  );
  assert.deepEqual(calls, [
    ...expectedCalls("alpha", "beta"),
    ...expectedCalls("alpha", "beta"),
  ]);

  calls.length = 0;
  marked = [{ login: "beta" }];
  const turnedPageOne = await connector.search({
    text: "shared",
    limit: 1,
    page: 1,
  });
  const turnedPageTwo = await connector.search({
    text: "shared",
    limit: 1,
    page: 2,
  });
  assert.equal(turnedPageOne.ok, true);
  assert.equal(turnedPageTwo.ok, true);
  if (!turnedPageOne.ok || !turnedPageTwo.ok) return;
  assert.deepEqual(turnedPageOne.results.map(identity), [
    "github.com/beta/shared#.",
  ]);
  assert.deepEqual(turnedPageTwo.results.map(identity), [
    "github.com/beta/nested-skills#skills/shared",
  ]);
  assert.equal(turnedPageOne.more, true);
  assert.equal(turnedPageTwo.more, true);
  assert.deepEqual(calls, [...expectedCalls("beta"), ...expectedCalls("beta")]);
  assert.equal(
    calls.some((call) => call.includes("alpha")),
    false,
  );

  calls.length = 0;
  marked = [];
  const noMarks = await connector.search({ text: "shared", limit: 1, page: 1 });
  assert.deepEqual(noMarks, { ok: true, results: [], more: false, dropped: 0 });
  assert.deepEqual(calls, []);

  marked = [{ login: "alpha" }, { login: "beta" }];
  calls.length = 0;
  const exactOwner = await connector.search({
    text: "shared",
    owner: "beta",
    limit: 2,
    page: 1,
  });
  assert.equal(exactOwner.ok, true);
  if (!exactOwner.ok) return;
  assert.deepEqual(exactOwner.results.map(identity), [
    "github.com/beta/shared#.",
    "github.com/beta/nested-skills#skills/shared",
  ]);
  assert.deepEqual(calls, expectedCalls("beta"));

  calls.length = 0;
  marked = [{ login: "beta" }];
  const incomplete = await connector.search({
    text: "not-present",
    limit: 2,
    page: 1,
  });
  assert.equal(incomplete.ok, true);
  if (!incomplete.ok) return;
  assert.deepEqual(incomplete.results, []);
  assert.equal(
    incomplete.more,
    true,
    "truncated tree with no matching skills is incomplete, not empty",
  );
  assert.deepEqual(calls, expectedCalls("beta"));
});

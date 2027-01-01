import test from "node:test";
import assert from "node:assert/strict";
import { createOwnOrganizationConnector } from "../packages/connectors/src/own-organizations.ts";

function response(body) {
  return {
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  };
}

test("public search deduplicates repositories before its cap for each search", async () => {
  let markedOrganizations = ["First-Org"];
  const treeReads = [];
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname.startsWith("/orgs/")) {
        const owner = parsed.pathname.split("/")[2];
        if (owner.toLowerCase() === "first-org") {
          return response([
            { full_name: "First-Org/Repeated", default_branch: "main" },
            { full_name: "first-org/repeated", default_branch: "main" },
            { full_name: "FIRST-ORG/Later", default_branch: "main" },
          ]);
        }
        return response([
          { full_name: "Second-Org/Selected", default_branch: "main" },
        ]);
      }
      const match = parsed.pathname.match(
        /^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/(.+)$/,
      );
      assert.ok(match, `unexpected URL: ${url}`);
      const [, owner, repo] = match;
      treeReads.push(`${owner.toLowerCase()}/${repo.toLowerCase()}`);
      if (repo.toLowerCase() === "repeated") {
        return response({
          tree: [
            { path: "skills/one/SKILL.md", type: "blob" },
            { path: "skills/two/SKILL.md", type: "blob" },
          ],
        });
      }
      return response({
        tree: [{ path: "skills/selected/SKILL.md", type: "blob" }],
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => markedOrganizations.map((login) => ({ login })),
    token: async () => null,
    maxRepositories: 2,
  });

  const first = await connector.search({ text: "skills" });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.deepEqual(treeReads, ["first-org/repeated", "first-org/later"]);
  assert.deepEqual(
    first.results.map(({ repo, path }) => `${repo}#${path}`),
    [
      "github.com/first-org/repeated#skills/one",
      "github.com/first-org/repeated#skills/two",
      "github.com/first-org/later#skills/selected",
    ],
  );

  markedOrganizations = ["Second-Org"];
  const second = await connector.search({ text: "skills" });
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.deepEqual(treeReads, [
    "first-org/repeated",
    "first-org/later",
    "second-org/selected",
  ]);
  assert.deepEqual(
    second.results.map(({ repo }) => repo),
    ["github.com/second-org/selected"],
  );
});

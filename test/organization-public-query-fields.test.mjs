import test from "node:test";
import assert from "node:assert/strict";
import { createOwnOrganizationConnector } from "../packages/connectors/src/own-organizations.ts";

function response(status, body) {
  return {
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  };
}

test("public organization search matches fields on one repository and paginates exact folders offline", async () => {
  const requests = [];
  const repositories = [
    {
      full_name: "Marked-Org/Quartz-Repo",
      default_branch: "main",
      private: false,
      description: "Canvas utilities",
    },
    {
      full_name: "Marked-Org/Quartz-Missing",
      default_branch: "main",
      private: false,
      description: "General helpers",
    },
    {
      full_name: "Marked-Org/Canvas-Lantern",
      default_branch: "main",
      private: false,
      description: "General helpers",
    },
    {
      full_name: "Marked-Org/Quartz-No-Folder",
      default_branch: "main",
      private: false,
      description: "Canvas utilities",
    },
  ];
  const trees = new Map([
    [
      "Quartz-Repo",
      [
        { path: "lantern-one/SKILL.md", type: "blob" },
        { path: "lantern-two/SKILL.md", type: "blob" },
        { path: "not-lantern/README.md", type: "blob" },
      ],
    ],
    ["Quartz-Missing", [{ path: "lantern/SKILL.md", type: "blob" }]],
    ["Canvas-Lantern", [{ path: "SKILL.md", type: "blob" }]],
    ["Quartz-No-Folder", [{ path: "SKILL.md", type: "blob" }]],
  ]);
  const connector = createOwnOrganizationConnector({
    fetch: async (url, init) => {
      const parsed = new URL(url);
      requests.push({ url, authorization: init.headers.Authorization });
      assert.equal(parsed.origin, "https://api.github.com");
      assert.equal(init.headers.Authorization, undefined);
      if (parsed.pathname === "/orgs/Marked-Org/repos") {
        assert.equal(parsed.searchParams.get("type"), "public");
        return response(200, repositories);
      }
      const match = parsed.pathname.match(
        /^\/repos\/Marked-Org\/([^/]+)\/git\/trees\/main$/,
      );
      assert.ok(match, `unexpected request: ${url}`);
      assert.equal(parsed.searchParams.get("recursive"), "1");
      return response(200, { tree: trees.get(match[1]) ?? [] });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [
      { login: "Marked-Org" },
      { login: "Unmarked-Org" },
    ],
    token: async () => null,
  });

  const secondPage = await connector.search({
    text: "QUARTZ canvas LANTERN",
    owner: "marked-org",
    limit: 1,
    page: 2,
  });
  assert.equal(secondPage.ok, true);
  if (!secondPage.ok) return;
  assert.equal(secondPage.more, false);
  assert.deepEqual(secondPage.results, [
    {
      source: "github",
      name: "lantern-two",
      listingUrl:
        "https://github.com/Marked-Org/Quartz-Repo/blob/main/lantern-two/SKILL.md",
      description: "Canvas utilities",
      provider: "Marked-Org",
      repo: "github.com/marked-org/quartz-repo",
      path: "lantern-two",
      scores: [],
      private: false,
    },
  ]);

  const rootSkill = await connector.search({
    text: "quartz canvas",
    owner: "Marked-Org",
    limit: 10,
  });
  assert.equal(rootSkill.ok, true);
  if (!rootSkill.ok) return;
  assert.ok(
    rootSkill.results.some(
      (listing) =>
        listing.repo === "github.com/marked-org/quartz-no-folder" &&
        listing.path === "." &&
        listing.listingUrl ===
          "https://github.com/Marked-Org/Quartz-No-Folder/blob/main/SKILL.md",
    ),
  );

  assert.equal(
    requests.some((request) => request.url.includes("Unmarked-Org")),
    false,
  );
  assert.ok(requests.length > 0);
});

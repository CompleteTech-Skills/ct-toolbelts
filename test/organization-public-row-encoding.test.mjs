import assert from "node:assert/strict";
import test from "node:test";
import { createOwnOrganizationConnector } from "../packages/connectors/src/own-organizations.ts";

const api = "https://api.github.com";
const reposUrl = (org) =>
  `${api}/orgs/${org}/repos?type=public&sort=pushed&per_page=100`;
const branch = "release/🚀";
const encodedBranch = "release%2F%F0%9F%9A%80";
const firstTree = `${api}/repos/First/Kit/git/trees/${encodedBranch}?recursive=1`;

function publicSearch(logins, responses, maxRepositories) {
  const requests = [];
  const connector = createOwnOrganizationConnector({
    organizations: async () => logins.map((login) => ({ login })),
    token: async () => null,
    now: () => 0,
    maxRepositories,
    fetch: async (url, init) => {
      requests.push(url);
      assert.equal(new Headers(init.headers).has("authorization"), false);
      return Response.json(responses.get(url));
    },
  });
  return { connector, requests };
}

for (const [field, invalid] of [
  ["repository", { full_name: "First/Bad\ud800🚀", default_branch: "main" }],
  ["branch", { full_name: "First/Kit", default_branch: "release/🚀\udc00" }],
]) {
  test(`an unencodable public ${field} leaves the tree request for the next valid row`, async () => {
    const responses = new Map([
      [
        reposUrl("First"),
        [invalid, { full_name: "First/Kit", default_branch: branch }],
      ],
      [firstTree, { tree: [{ path: "SKILL.md", type: "blob" }] }],
    ]);
    const { connector, requests } = publicSearch(["First"], responses, 1);

    const result = await connector.search({ text: "kit" });
    assert.deepEqual(requests, [...responses.keys()]);
    assert.deepEqual(result, {
      ok: true,
      dropped: 1,
      more: false,
      results: [
        {
          source: "github",
          provider: "First",
          repo: "github.com/first/kit",
          path: ".",
          name: "Kit",
          listingUrl: `https://github.com/First/Kit/blob/${encodedBranch}/SKILL.md`,
          scores: [],
          private: false,
        },
      ],
    });
  });
}

test("public search counts bad rows across organizations and pages valid skills in order", async () => {
  const responses = new Map([
    [
      reposUrl("First"),
      [
        { full_name: "First/Kit", default_branch: branch },
        { full_name: "first/KIT", default_branch: "other" },
        { full_name: "First/Other", default_branch: "bad\udc00" },
        { full_name: "First/Hidden", default_branch: "main", private: true },
      ],
    ],
    [
      firstTree,
      {
        tree: [
          { path: "skills/start/SKILL.md", type: "blob" },
          { path: "skills/\ud800🚀/bad/SKILL.md", type: "blob" },
          { path: "skills/next/SKILL.md", type: "blob" },
          { path: "skills/\ud800/README.md", type: "blob" },
        ],
      },
    ],
    [
      reposUrl("Later"),
      [
        { full_name: "Later/Bad\ud800", default_branch: "main" },
        { full_name: "Later/Kit", default_branch: "main" },
      ],
    ],
    [
      `${api}/repos/Later/Kit/git/trees/main?recursive=1`,
      { tree: [{ path: "skills/end/SKILL.md", type: "blob" }] },
    ],
  ]);
  const { connector, requests } = publicSearch(
    ["First", "Later"],
    responses,
    2,
  );
  const base = `https://github.com/First/Kit/blob/${encodedBranch}`;
  for (const [page, more, urls] of [
    [
      1,
      true,
      [`${base}/skills/start/SKILL.md`, `${base}/skills/next/SKILL.md`],
    ],
    [2, false, ["https://github.com/Later/Kit/blob/main/skills/end/SKILL.md"]],
    [3, false, []],
  ]) {
    const result = await connector.search({ text: "skills", limit: 2, page });
    assert.deepEqual(requests.splice(0), [...responses.keys()]);
    assert.equal(result.ok, true);
    assert.equal(result.dropped, 3);
    assert.equal(result.more, more);
    assert.deepEqual(
      result.results.map((item) => item.listingUrl),
      urls,
    );
  }
});

test("no marked organizations means no sign-in lookup or requests", async () => {
  const connector = createOwnOrganizationConnector({
    organizations: async () => [],
    token: async () => assert.fail("unexpected sign-in lookup"),
    fetch: async () => assert.fail("unexpected request"),
    now: () => assert.fail("unexpected clock read"),
  });
  assert.deepEqual(await connector.search({ text: "skills" }), {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
});

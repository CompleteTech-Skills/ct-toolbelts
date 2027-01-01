import assert from "node:assert/strict";
import test from "node:test";
import { createOwnOrganizationConnector } from "../packages/connectors/src/own-organizations.ts";

const now = 1_700_000_000_000;
const tree = [{ path: "skills/pdf/SKILL.md", type: "blob" }];
const oversized = JSON.stringify({
  tree,
  padding: "x".repeat(2 * 1024 * 1024),
});

async function search(firstTree) {
  const requests = [];
  const connector = createOwnOrganizationConnector({
    organizations: async () => [{ login: "example-org" }],
    token: async () => null,
    now: () => now,
    fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      requests.push({
        pathname,
        authorization: new Headers(init.headers).has("authorization"),
        type: searchParams.get("type"),
        recursive: searchParams.get("recursive"),
      });
      if (pathname === "/orgs/example-org/repos") {
        return Response.json(
          ["first", "later"].map((name) => ({
            full_name: `example-org/${name}`,
            default_branch: "main",
            private: false,
          })),
        );
      }
      if (pathname === "/repos/example-org/first/git/trees/main")
        return firstTree;
      return Response.json({ tree });
    },
  });

  const result = await connector.search({ text: "pdf" });
  assert.ok(requests.every((request) => !request.authorization));
  assert.equal(requests[0].type, "public");
  assert.ok(requests.slice(1).every((request) => request.recursive === "1"));
  assert.deepEqual(
    requests.map(({ pathname }) => pathname),
    [
      "/orgs/example-org/repos",
      "/repos/example-org/first/git/trees/main",
      ...(result.ok ? ["/repos/example-org/later/git/trees/main"] : []),
    ],
  );
  return result;
}

function assertDiscovery(result, repos, more) {
  assert.equal(result.ok, true);
  assert.equal(result.more, more);
  assert.equal(result.dropped, 0);
  assert.deepEqual(
    result.results.map(({ repo, path, private: isPrivate }) => [
      repo,
      path,
      isPrivate,
    ]),
    repos.map((name) => [
      `github.com/example-org/${name}`,
      "skills/pdf",
      false,
    ]),
  );
}

test("an empty public repository allows discovery in the next repository", async () => {
  const empty = Response.json(
    { message: "Git Repository is empty." },
    { status: 409 },
  );
  assertDiscovery(await search(empty), ["later"], false);
});

test("a truncated public tree keeps visible skills and signals more", async () => {
  const partial = Response.json({ truncated: true, tree });
  assertDiscovery(await search(partial), ["first", "later"], true);
});

test("an oversized public tree is skipped and discovery continues", async () => {
  assertDiscovery(await search(new Response(oversized)), ["later"], true);
});

for (const [condition, body] of [
  ["ordinary", "slow down"],
  ["oversized", oversized],
  [
    "unreadable",
    new ReadableStream({
      start(controller) {
        controller.error(new Error("Interrupted tree response"));
      },
    }),
  ],
]) {
  test(`a public tree rate limit retains Retry-After with an ${condition} body`, async () => {
    const limited = new Response(body, {
      status: 429,
      headers: { "Retry-After": "17" },
    });
    assert.deepEqual(await search(limited), {
      ok: false,
      kind: "limit-reached",
      message: "The source rate limit was reached.",
      retryAt: now + 17_000,
    });
  });
}

for (const [status, kind] of [
  [404, "bad-response"],
  [503, "offline"],
]) {
  test(`a public tree with status ${status} fails even with a valid skill`, async () => {
    const result = await search(Response.json({ tree }, { status }));
    assert.equal(result.ok, false);
    assert.equal(result.kind, kind);
    assert.equal("results" in result, false);
  });
}

import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "../packages/connectors/src/connector-contract.ts";
import { createReplayInterruptionFixture } from "../packages/connectors/src/connector-replay-interruption-contract.ts";
import { checkOwnerPageGrid } from "../packages/connectors/src/replay-owner-page-grid.ts";

const endpoint = "https://catalog.example.test/search";
const requestUrl = ({ text = "shared", owner, page }) => {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  url.searchParams.set("owner", owner);
  url.searchParams.set("page", String(page));
  return url.href;
};
const listing = (owner, repo, path, sourceVersion) => ({
  source: "synthetic.example",
  name: "shared",
  listingUrl: `https://items.example.test/${owner}/shared`,
  repo,
  path,
  sourceVersion,
  scores: [],
});
const body = (item) => ({ items: [item], more: false });
const expectedCase = (id, owner, item) => ({
  id,
  input: { text: "shared", owner, page: 2 },
  expected: {
    names: ["shared"],
    dropped: 0,
    more: false,
    identities: [
      {
        listingUrl: item.listingUrl,
        repo: item.repo,
        path: item.path,
        sourceVersion: item.sourceVersion,
      },
    ],
  },
});

function makeConnector() {
  const interruptedUrl = requestUrl({ owner: "acme", page: 2 });
  const siblingUrl = requestUrl({ owner: "acme-tools", page: 2 });
  const interrupted = createReplayInterruptionFixture({
    url: interruptedUrl,
    pause: "before-response",
    status: 200,
    body: body(
      listing("acme", "github.com/acme/repo", "skills/shared", "acme-v3"),
    ),
  });
  const sibling = createReplayInterruptionFixture({
    url: siblingUrl,
    status: 200,
    body: body(
      listing(
        "acme-tools",
        "github.com/acme-tools/repo",
        "skills/shared",
        "tools-v8",
      ),
    ),
  });
  const retry = createReplayInterruptionFixture({
    url: interruptedUrl,
    status: 200,
    body: body(
      listing("acme", "github.com/acme/repo", "skills/shared", "acme-v3"),
    ),
  });
  let siblingResult;
  let coordinated = false;

  async function searchWith(fetch, input, signal) {
    const response = await requestJson(fetch, requestUrl(input), {
      now: () => 1_800_000_000_000,
      signal,
    });
    if (!response.ok) return response;
    return {
      ok: true,
      results: response.body.items,
      dropped: 0,
      more: response.body.more,
    };
  }

  const connector = {
    source: "synthetic.example",
    async search(input) {
      if (input.owner === "acme-tools" && siblingResult !== undefined) {
        const result = siblingResult;
        siblingResult = undefined;
        return result;
      }
      if (input.owner === "acme" && !coordinated) {
        coordinated = true;
        const controller = new AbortController();
        const interruptedSearch = searchWith(
          interrupted.fetch,
          input,
          controller.signal,
        );
        siblingResult = await searchWith(sibling.fetch, {
          text: input.text,
          owner: "acme-tools",
          page: input.page,
        });
        controller.abort(new Error("synthetic response interruption"));
        return interruptedSearch;
      }
      if (input.owner === "acme") return searchWith(retry.fetch, input);
      return searchWith(sibling.fetch, input);
    },
  };

  return { connector, interrupted, sibling, retry };
}

test("owner page grid accounts for a controlled interruption, sibling, and retry", async () => {
  const { connector, interrupted, sibling, retry } = makeConnector();
  const acme = listing(
    "acme",
    "github.com/acme/repo",
    "skills/shared",
    "acme-v3",
  );
  const tools = listing(
    "acme-tools",
    "github.com/acme-tools/repo",
    "skills/shared",
    "tools-v8",
  );
  const cases = [
    {
      id: "acme-page-2-interrupted",
      input: { text: "shared", owner: "acme", page: 2 },
      expected: { ok: false, failureKind: "offline" },
    },
    expectedCase("acme-tools-page-2", "acme-tools", tools),
    expectedCase("acme-page-2-replayed", "acme", acme),
  ];

  const report = await checkOwnerPageGrid(connector, cases);

  assert.equal(report.ok, true);
  assert.equal(report.accounting.checked, 3);
  assert.equal(report.accounting.passed, 3);
  assert.equal(report.accounting.failed, 0);
  assert.deepEqual(report.accounting.differences, []);
  assert.deepEqual(report.identityDifferences, []);
  assert.deepEqual(interrupted.requestsStarted, [
    requestUrl({ owner: "acme", page: 2 }),
  ]);
  assert.deepEqual(interrupted.requestsSettled, [
    { url: requestUrl({ owner: "acme", page: 2 }), outcome: "aborted" },
  ]);
  assert.deepEqual(sibling.requestsStarted, [
    requestUrl({ owner: "acme-tools", page: 2 }),
  ]);
  assert.deepEqual(sibling.requestsSettled, [
    { url: requestUrl({ owner: "acme-tools", page: 2 }), outcome: "completed" },
  ]);
  assert.deepEqual(retry.requestsStarted, [
    requestUrl({ owner: "acme", page: 2 }),
  ]);
  assert.deepEqual(retry.requestsSettled, [
    { url: requestUrl({ owner: "acme", page: 2 }), outcome: "completed" },
  ]);
});

test("negative control reports the incorrect owner at its exact case and row", async () => {
  const actual = listing(
    "acme-tools",
    "github.com/acme-tools/repo",
    "skills/shared",
    "tools-v8",
  );
  const connector = {
    source: "synthetic.example",
    async search() {
      return { ok: true, results: [actual], dropped: 0, more: false };
    },
  };
  const wrongExpected = listing(
    "acme-tools",
    "github.com/acme/repo",
    "skills/shared",
    "tools-v8",
  );
  const report = await checkOwnerPageGrid(connector, [
    expectedCase("acme-tools-page-2-wrong-owner", "acme-tools", wrongExpected),
  ]);

  assert.equal(report.ok, false);
  assert.equal(report.accounting.ok, true);
  assert.deepEqual(
    report.identityDifferences.map(({ caseId, page, position, field }) => ({
      caseId,
      page,
      position,
      field,
    })),
    [
      {
        caseId: "acme-tools-page-2-wrong-owner",
        page: 2,
        position: 1,
        field: "repo",
      },
    ],
  );
  assert.match(
    report.message,
    /acme-tools-page-2-wrong-owner, page 2, listing 1, field "repo"/,
  );
});

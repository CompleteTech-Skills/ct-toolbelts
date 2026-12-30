import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const fixture = JSON.parse(
  await readFile(
    new URL("./fixtures/sources/agentskill-sh.json", import.meta.url),
    "utf8",
  ),
);
const makeConnector = (saved = fixture, fetch = createReplayFetch(saved)) =>
  createAgentskillShConnector({ fetch, now: () => 1234 });

test("searches page 1, maps listings and preserves the security score", async () => {
  const connector = makeConnector();
  const result = await connector.search({ text: " pdf ", limit: 5 });
  assert.equal(result.ok, true);
  assert.equal(result.more, true);
  assert.deepEqual(result.total, { count: 6, exact: false });
  assert.equal(result.dropped, 0);
  assert.equal(result.results[0].provider, "example-org-1");
  assert.equal(
    result.results[0].repo,
    "github.com/example-org-1/example-skills",
  );
  assert.equal(result.results[0].path, "skills/example-skill-1");
  assert.equal(
    result.results[0].listingUrl,
    "https://agentskill.sh/example-org-1/example-skill-1",
  );
  assert.deepEqual(result.results[0].scores, [
    { label: "agentskill.sh security score", value: 100, max: 100 },
    { label: "installCount", value: 1 },
    { label: "githubStars", value: 10 },
  ]);
  assert.deepEqual(result.results[0].categories, [
    "data-analytics",
    "development",
    "content-media",
  ]);
  assert.equal("official" in result.results[0], false);
  assert.equal("sourceVersion" in result.results[0], false);
  assert.equal("contentHash" in result.results[0], false);
});

test("requests page 2 and encodes each slug component", async () => {
  const saved = structuredClone(fixture);
  saved.exchanges[1].response.body.data[0].slug = "example org/skill+one";
  let requested;
  const fetch = async (url, init) => {
    requested = { url: new URL(url), init };
    return createReplayFetch(saved)(url, init);
  };
  const controller = new AbortController();
  const result = await makeConnector(fixture, fetch).search(
    { text: "pdf", limit: 5, page: 2 },
    controller.signal,
  );
  assert.equal(result.ok, true);
  assert.equal(result.results[0].name, "example-skill-4");
  assert.equal(
    result.results[0].listingUrl,
    "https://agentskill.sh/example%20org/skill%2Bone",
  );
  assert.equal(requested.url.searchParams.get("page"), "2");
  assert.equal(requested.url.searchParams.get("q"), "pdf");
  assert.equal(requested.url.searchParams.get("limit"), "5");
  assert.equal(requested.url.searchParams.has("fields"), false);
  assert.equal(requested.url.searchParams.has("offset"), false);
  assert.equal(requested.init.signal, controller.signal);
});

test("keeps zero and omits missing or out-of-range security scores", async () => {
  const saved = structuredClone(fixture);
  const data = saved.exchanges[0].response.body.data;
  data[0].securityScore = 0;
  delete data[1].securityScore;
  data[2].securityScore = 101;
  const result = await makeConnector(saved).search({ text: "pdf", limit: 5 });
  assert.equal(result.ok, true);
  assert.deepEqual(result.results[0].scores[0], {
    label: "agentskill.sh security score",
    value: 0,
    max: 100,
  });
  assert.equal(
    result.results[1].scores.some((score) => score.label.includes("security")),
    false,
  );
  assert.equal(
    result.results[2].scores.some((score) => score.label.includes("security")),
    false,
  );
});

test("maps a repository root to dot and omits repo and path without both GitHub fields", async () => {
  const saved = structuredClone(fixture);
  const data = saved.exchanges[0].response.body.data;
  data[0].githubPath = "SKILL.md";
  delete data[1].githubRepo;
  const result = await makeConnector(saved).search({ text: "pdf", limit: 5 });
  assert.equal(result.ok, true);
  assert.equal(result.results[0].path, ".");
  assert.equal("repo" in result.results[1], false);
  assert.equal("path" in result.results[1], false);
});

test("filters by provider without a source owner filter and counts dropped listings", async () => {
  const saved = structuredClone(fixture);
  saved.exchanges[0].response.body.data.push({ name: "broken" }, null);
  const result = await makeConnector(saved).search({
    text: "pdf",
    owner: "EXAMPLE-ORG-3",
    limit: 5,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.results.map((listing) => listing.provider),
    ["example-org-3"],
  );
  assert.equal(result.dropped, 4);
});

test("reports absent data as a bad response", async () => {
  const saved = {
    exchanges: [
      {
        request: {
          method: "GET",
          url: "https://agentskill.sh/api/skills?q=pdf&limit=10",
          auth: "none",
        },
        response: { status: 200, body: { results: [] } },
      },
    ],
  };
  const result = await makeConnector(saved).search({ text: "pdf" });
  assert.deepEqual(result, {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });
});

test("maps server and fetch failures to offline", async () => {
  const saved = {
    exchanges: [
      {
        request: {
          method: "GET",
          url: "https://agentskill.sh/api/skills?q=pdf&limit=10",
          auth: "none",
        },
        response: { status: 503, body: {} },
      },
    ],
  };
  assert.equal(
    (await makeConnector(saved).search({ text: "pdf" })).kind,
    "offline",
  );
  const thrown = makeConnector(fixture, async () => {
    throw new Error("network down");
  });
  assert.equal((await thrown.search({ text: "pdf" })).kind, "offline");
});

import assert from "node:assert/strict";
import test from "node:test";
import { checkReplayPageFieldContinuity } from "../packages/connectors/src/replay-page-field-continuity.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const url = (page) => `https://continuity.example.test/search?page=${page}`;
const base = {
  source: "synthetic-catalog",
  name: "Shared result",
  listingUrl: "https://continuity.example.test/shared",
  repo: "github.com/example/project",
  path: "skills/shared",
  sourceVersion: "v1",
  description: "Original description",
  scores: [{ label: "quality", value: 0 }],
  tags: ["alpha", "beta"],
};
const exchange = (page, status, body) => ({
  request: { method: "GET", url: url(page), auth: "none" },
  response: { status, body },
});

function connectorFor(exchanges) {
  const fetch = createReplayFetch(
    { exchanges },
    {
      mode: "sequential",
      trackCompletion: true,
    },
  );
  return {
    fetch,
    connector: {
      source: "synthetic-catalog",
      async search(input) {
        const response = await fetch(url(input.page), {
          method: "GET",
          headers: {},
          redirect: "error",
        });
        const body = JSON.parse(await response.text());
        if (response.status !== 200) {
          return { ok: false, kind: body.kind, message: "synthetic failure" };
        }
        if (!Array.isArray(body.results)) {
          return {
            ok: false,
            kind: "bad-response",
            message: "synthetic parse error",
          };
        }
        return { ok: true, results: body.results, more: false, dropped: 0 };
      },
    },
  };
}

const pages = [1, 2, 3].map((page) => ({ text: "synthetic", page }));

test("reports changed, disappeared, appeared, and reordered stated fields across pages", async () => {
  const changed = {
    ...base,
    description: "Updated description",
    scores: [{ label: "quality", value: 0 }],
    tags: ["beta", "alpha"],
  };
  delete changed.scores[0].value;
  const appeared = { ...changed, categories: ["testing"] };
  const { connector, fetch } = connectorFor([
    exchange(1, 200, { results: [base] }),
    exchange(2, 200, { results: [changed] }),
    exchange(3, 200, { results: [appeared] }),
  ]);
  const report = await checkReplayPageFieldContinuity(connector, pages);
  fetch.assertComplete();
  assert.equal(report.errors.length, 0);
  assert.deepEqual(
    report.variations.map(({ fromPage, toPage, field, kind }) => [
      fromPage,
      toPage,
      field,
      kind,
    ]),
    [
      [1, 2, "description", "changed"],
      [1, 2, "scores[0].value", "disappeared"],
      [1, 2, "tags", "changed"],
      [2, 3, "categories", "appeared"],
    ],
  );
});

test("keeps missing identities, duplicate rows, and revision changes visible and unpaired", async () => {
  const noIdentity = { ...base };
  delete noIdentity.repo;
  const revised = { ...base, sourceVersion: "v2" };
  const { connector, fetch } = connectorFor([
    exchange(1, 200, { results: [base, base, noIdentity] }),
    exchange(2, 200, { results: [revised, noIdentity] }),
    exchange(3, 200, { results: [] }),
  ]);
  const report = await checkReplayPageFieldContinuity(connector, pages);
  fetch.assertComplete();
  assert.equal(report.observations.length, 5);
  assert.deepEqual(report.duplicates, [
    {
      repo: base.repo,
      path: base.path,
      version: base.sourceVersion,
      page: 1,
      positions: [1, 2],
    },
  ]);
  assert.equal(report.unpaired.length, 5);
  assert.ok(report.unpaired.some((row) => row.reason === "missing-identity"));
  assert.ok(report.unpaired.some((row) => row.version === "v2"));
});

test("keeps a failed middle page as an error and compares successful pages", async () => {
  const later = { ...base, description: "Later description" };
  const { connector, fetch } = connectorFor([
    exchange(1, 200, { results: [base] }),
    exchange(2, 503, { kind: "offline" }),
    exchange(3, 200, { results: [later] }),
  ]);
  const report = await checkReplayPageFieldContinuity(connector, pages);
  fetch.assertComplete();
  assert.deepEqual(report.errors, [
    { page: 2, kind: "offline", message: "synthetic failure" },
  ]);
  assert.deepEqual(
    report.variations.map((item) => [item.field, item.fromPage, item.toPage]),
    [["description", 1, 3]],
  );
});

test("keeps invalid connector results in parser errors instead of field variations", async () => {
  const connector = {
    source: "synthetic-catalog",
    async search() {
      return { ok: true, results: "invalid", more: false, dropped: 0 };
    },
  };
  const report = await checkReplayPageFieldContinuity(connector, [pages[0]]);
  assert.deepEqual(report.variations, []);
  assert.deepEqual(report.errors, [
    {
      page: 1,
      kind: "bad-response",
      message: "Connector returned invalid results.",
    },
  ]);
});

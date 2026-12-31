import assert from "node:assert/strict";
import test from "node:test";
import { checkOwnerPageGrid } from "../packages/connectors/src/replay-owner-page-grid.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

const row = (listingUrl, extra = {}) => ({
  source: "synthetic.example",
  name: "shared",
  listingUrl,
  scores: [],
  ...extra,
});

const page = (owner, pageNumber, identities) => ({
  id: `${owner}-page-${pageNumber}`,
  input: { text: "shared", owner, page: pageNumber },
  expected: {
    names: identities.map(() => "shared"),
    dropped: 0,
    more: false,
    identities,
  },
});

const identity = (listingUrl, repo, path, sourceVersion) => ({
  listingUrl,
  ...(repo === undefined ? {} : { repo }),
  ...(path === undefined ? {} : { path }),
  ...(sourceVersion === undefined ? {} : { sourceVersion }),
});

test("detects same-name rows swapped across owner filters and pages", async () => {
  const expected = [
    page("alice", 1, [
      identity("https://example.test/a", "github.com/a/repo", "skills/a", "v1"),
    ]),
    page("bob", 2, [
      identity("https://example.test/b", "github.com/b/repo", "skills/b", "v2"),
    ]),
  ];
  const connector = {
    source: "synthetic.example",
    async search(input) {
      const index = input.owner === "alice" ? 0 : 1;
      const values = [
        row("https://example.test/b", {
          repo: "github.com/b/repo",
          path: "skills/b",
          sourceVersion: "v2",
        }),
        row("https://example.test/a", {
          repo: "github.com/a/repo",
          path: "skills/a",
          sourceVersion: "v1",
        }),
      ][index];
      return { ok: true, results: [values], dropped: 0, more: false };
    },
  };

  const report = await checkOwnerPageGrid(connector, expected);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.identityDifferences.map(({ caseId, page, position, field }) => ({
      caseId,
      page,
      position,
      field,
    })),
    [
      { caseId: "alice-page-1", page: 1, position: 1, field: "listingUrl" },
      { caseId: "alice-page-1", page: 1, position: 1, field: "repo" },
      { caseId: "alice-page-1", page: 1, position: 1, field: "path" },
      { caseId: "alice-page-1", page: 1, position: 1, field: "sourceVersion" },
      { caseId: "bob-page-2", page: 2, position: 1, field: "listingUrl" },
      { caseId: "bob-page-2", page: 2, position: 1, field: "repo" },
      { caseId: "bob-page-2", page: 2, position: 1, field: "path" },
      { caseId: "bob-page-2", page: 2, position: 1, field: "sourceVersion" },
    ],
  );
  assert.equal(report.accounting.differences.length, 0);
  assert.match(report.message, /alice-page-1.*page 1.*listing 1.*listingUrl/);
});

test("detects a path dropped on retry while preserving expected field absence", async () => {
  const expected = [
    {
      ...page("alice", 1, [
        identity(
          "https://example.test/a",
          "github.com/a/repo",
          "skills/a",
          "v1",
        ),
      ]),
      id: "retry-first",
    },
    {
      ...page("alice", 1, [
        identity(
          "https://example.test/a",
          "github.com/a/repo",
          "skills/a",
          "v1",
        ),
      ]),
      id: "retry-second",
    },
  ];
  let call = 0;
  const connector = {
    source: "synthetic.example",
    async search() {
      call += 1;
      return {
        ok: true,
        results: [
          row("https://example.test/a", {
            repo: "github.com/a/repo",
            ...(call === 1 ? { path: "skills/a" } : {}),
            sourceVersion: "v1",
          }),
        ],
        dropped: 0,
        more: false,
      };
    },
  };
  const report = await checkOwnerPageGrid(connector, expected);
  assert.equal(report.ok, false);
  assert.equal(report.identityDifferences.length, 1);
  assert.equal(report.identityDifferences[0].caseId, "retry-second");
  assert.equal(report.identityDifferences[0].field, "path");
  assert.equal(report.identityDifferences[0].position, 1);
  assert.equal(report.identityDifferences[0].actual, undefined);
});

test("snapshots identity fields before a reused row changes on retry", async () => {
  const expected = [
    {
      ...page("alice", 1, [
        identity(
          "https://example.test/a",
          "github.com/a/repo",
          "skills/a",
          "v1",
        ),
      ]),
      id: "retry-first",
    },
    {
      ...page("alice", 1, [
        identity(
          "https://example.test/a",
          "github.com/a/repo",
          "skills/a",
          "v1",
        ),
      ]),
      id: "retry-second",
    },
  ];
  const shared = row("https://example.test/a", {
    repo: "github.com/a/repo",
    sourceVersion: "v1",
  });
  let call = 0;
  const connector = {
    source: "synthetic.example",
    async search() {
      call += 1;
      if (call === 2) shared.path = "skills/a";
      return { ok: true, results: [shared], dropped: 0, more: false };
    },
  };

  const report = await checkOwnerPageGrid(connector, expected);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.identityDifferences.map(({ caseId, field, actual }) => ({
      caseId,
      field,
      actual,
    })),
    [{ caseId: "retry-first", field: "path", actual: undefined }],
  );
});

test("accepts repeated identities and preserves absent fields", async () => {
  const expected = [
    page("alice", 1, [
      identity("https://example.test/a", undefined, undefined, "v1"),
      identity("https://example.test/a", undefined, undefined, "v1"),
    ]),
  ];
  const replay = createReplayFetch(
    {
      exchanges: [
        {
          request: {
            method: "GET",
            url: "https://example.test/search?q=shared&owner=alice&page=1",
            auth: "none",
          },
          response: {
            status: 200,
            body: {
              rows: [
                row("https://example.test/a", { sourceVersion: "v1" }),
                row("https://example.test/a", { sourceVersion: "v1" }),
              ],
            },
          },
        },
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = {
    source: "synthetic.example",
    async search() {
      const response = await replay(
        "https://example.test/search?q=shared&owner=alice&page=1",
        {
          method: "GET",
          headers: {},
          redirect: "error",
        },
      );
      const body = JSON.parse(await response.text());
      return { ok: true, results: body.rows, dropped: 0, more: false };
    },
  };
  const report = await checkOwnerPageGrid(connector, expected);
  assert.equal(report.ok, true);
  assert.equal(report.accounting.passed, 1);
  assert.deepEqual(report.identityDifferences, []);
  replay.assertComplete();
});

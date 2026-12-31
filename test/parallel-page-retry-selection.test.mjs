import assert from "node:assert/strict";
import test from "node:test";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";

function source(sourceName) {
  return {
    source: sourceName,
    search: async () => ({ ok: true, results: [] }),
  };
}

test("selects due failures by identity and keeps their original query and page", () => {
  const now = 100;
  const sources = [source("alpha"), source("beta"), source("gamma")];
  const requests = [
    { source: "gamma", input: { text: "original query", page: 4 } },
    { source: "alpha", input: { text: "other query", page: 2 } },
  ];
  const completed = {
    found: [
      { source: "beta", results: [], more: false },
      { source: "alpha", results: [], more: true },
    ],
    skipped: [
      { source: "gamma", reason: "timeout", message: "timed out" },
      {
        source: "alpha",
        reason: "limit-reached",
        message: "limited",
        retryAt: 99,
      },
    ],
  };

  const selected = selectParallelPageRetries(sources, requests, completed, now);

  assert.deepEqual(
    selected.requests.map(({ source: selectedSource, input }) => ({
      source: selectedSource.source,
      input,
    })),
    [{ source: "gamma", input: { text: "original query", page: 4 } }],
  );
  assert.deepEqual(selected.unavailable, [
    { source: "alpha", reason: "already-succeeded" },
  ]);
});

test("reports future retry dates and unavailable source requests", () => {
  const sources = [source("alpha"), source("beta"), source("gamma")];
  const requests = [
    { source: "gamma", input: { text: "q", page: 3 } },
    { source: "beta", input: { text: "q", page: 2 } },
  ];
  const completed = {
    found: [],
    skipped: [
      { source: "alpha", reason: "offline", message: "offline" },
      {
        source: "beta",
        reason: "limit-reached",
        message: "limited",
        retryAt: 101,
      },
      {
        source: "gamma",
        reason: "limit-reached",
        message: "limited",
        retryAt: 100,
      },
    ],
  };

  const selected = selectParallelPageRetries(sources, requests, completed, 100);

  assert.deepEqual(selected.requests, [
    { source: sources[2], input: { text: "q", page: 3 } },
  ]);
  assert.deepEqual(selected.unavailable, [
    { source: "alpha", reason: "request-unavailable" },
    { source: "beta", reason: "retry-not-due", retryAt: 101 },
  ]);
});

test("a second failure remains retryable with its updated retry date", () => {
  const sources = [source("alpha")];
  const request = { source: "alpha", input: { text: "same query", page: 5 } };
  const firstSelection = selectParallelPageRetries(
    sources,
    [request],
    {
      found: [],
      skipped: [{ source: "alpha", reason: "timeout", message: "timed out" }],
    },
    200,
  );
  assert.deepEqual(firstSelection.requests, [
    { source: sources[0], input: request.input },
  ]);

  const secondSelection = selectParallelPageRetries(
    sources,
    firstSelection.requests.map(({ source: retrySource, input }) => ({
      source: retrySource.source,
      input,
    })),
    {
      found: [],
      skipped: [
        {
          source: "alpha",
          reason: "limit-reached",
          message: "limited again",
          retryAt: 250,
        },
      ],
    },
    225,
  );

  assert.deepEqual(secondSelection.requests, []);
  assert.deepEqual(secondSelection.unavailable, [
    { source: "alpha", reason: "retry-not-due", retryAt: 250 },
  ]);
});

test("rejects duplicate identities and invalid time", () => {
  const alpha = source("alpha");
  const result = { found: [], skipped: [] };
  assert.throws(
    () => selectParallelPageRetries([alpha, alpha], [], result, 0),
    RangeError,
  );
  assert.throws(
    () =>
      selectParallelPageRetries(
        [alpha],
        [{ source: "alpha", input: { text: "q", page: 1 } }],
        result,
        Number.NaN,
      ),
    RangeError,
  );
});

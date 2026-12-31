import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { searchSkippedSourceReturn } from "../packages/picker/src/search-skipped-source-return.ts";

const duplicate = {
  source: "fixture-base",
  name: "Release audit",
  listingUrl: "https://base.example.test/release-audit",
  repo: "github.com/example/toolkit",
  path: "skills/release-audit",
  scores: [],
};

function source(name, search) {
  return { source: name, search };
}

const timeoutFixture = source("fixture-timeout", async (_, signal) => {
  if (signal.aborted) throw signal.reason;
  return await new Promise(() => {});
});
const unavailableFixture = source("fixture-unavailable", async () => ({
  ok: false,
  kind: "offline",
  message: "fixture offline detail is intentionally normalized",
}));
const removedFixture = source("fixture-removed", async () => ({
  ok: false,
  kind: "sign-in-needed",
  message: "fixture sign-in detail is intentionally normalized",
}));
const newFailureFixture = source("fixture-new-failure", async () => ({
  ok: true,
  results: [duplicate],
}));

async function search(sources, query) {
  return searchAllSources(sources, { text: query }, { timeLimitMs: 5 });
}

test("reports source recovery, empty replies, removals, and current failures", async () => {
  const previousSources = [
    timeoutFixture,
    unavailableFixture,
    removedFixture,
    newFailureFixture,
  ];
  const previousOutcome = await search(previousSources, "release audit");

  const currentSources = [
    source("fixture-timeout", async () => ({ ok: true, results: [] })),
    source("fixture-unavailable", async () => ({
      ok: true,
      results: [
        { ...duplicate, source: "fixture-unavailable" },
        { ...duplicate, source: "fixture-unavailable" },
      ],
    })),
    source("fixture-new-failure", async () => ({
      ok: false,
      kind: "limit-reached",
      message: "fixture rate limit detail is intentionally normalized",
      retryAt: 1234,
    })),
  ];
  const currentOutcome = await search(currentSources, "release audit");
  const summary = searchSkippedSourceReturn(
    {
      query: "release audit",
      requestedSources: previousSources.map(({ source: name }) => name),
      outcome: previousOutcome,
    },
    {
      query: "release audit",
      requestedSources: currentSources.map(({ source: name }) => name),
      outcome: currentOutcome,
    },
  );

  assert.deepEqual(previousOutcome.skipped, [
    {
      source: "fixture-timeout",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "fixture-unavailable",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "fixture-removed",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
  ]);
  assert.deepEqual(summary, {
    queryChanged: false,
    contributingMatches: [{ source: "fixture-unavailable", count: 2 }],
    answeredWithoutMatches: ["fixture-timeout"],
    continuingFailures: [],
    removedSources: ["fixture-removed"],
    newlySkippedSources: [
      {
        source: "fixture-new-failure",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: 1234,
      },
    ],
  });

  const combined = combineSearchResults(currentOutcome);
  assert.equal(combined.results.length, 1);
  assert.equal(combined.results[0].listings.length, 2);
  assert.deepEqual(combined.results[0].foundOn, ["fixture-unavailable"]);
});

test("retains current failure reasons and makes no recovery claims for a changed query", () => {
  const previous = {
    query: "release audit",
    requestedSources: ["old", "still-failing", "removed"],
    outcome: {
      found: [],
      skipped: [
        { source: "old", reason: "timeout", message: "Timed out." },
        { source: "still-failing", reason: "offline", message: "Offline." },
        { source: "removed", reason: "bad-response", message: "Invalid." },
      ],
    },
  };
  const current = {
    query: "release tooling",
    requestedSources: ["old", "still-failing"],
    outcome: {
      found: [
        { source: "old", results: [{ id: "new-query-hit" }], more: false },
      ],
      skipped: [
        {
          source: "still-failing",
          reason: "sign-in-needed",
          message: "Sign-in is required.",
          retryAt: 77,
        },
      ],
    },
  };

  assert.deepEqual(searchSkippedSourceReturn(previous, current), {
    queryChanged: true,
    contributingMatches: [],
    answeredWithoutMatches: [],
    continuingFailures: [
      {
        source: "still-failing",
        reason: "sign-in-needed",
        message: "Sign-in is required.",
        retryAt: 77,
      },
    ],
    removedSources: ["removed"],
    newlySkippedSources: [],
  });
});

test("reports a continuing failure with its current reason and retry time", () => {
  const summary = searchSkippedSourceReturn(
    {
      query: "same",
      requestedSources: ["one"],
      outcome: {
        found: [],
        skipped: [{ source: "one", reason: "offline", message: "Offline." }],
      },
    },
    {
      query: "same",
      requestedSources: ["one"],
      outcome: {
        found: [],
        skipped: [
          {
            source: "one",
            reason: "limit-reached",
            message: "Source rate limit reached.",
            retryAt: 99,
          },
        ],
      },
    },
  );

  assert.deepEqual(summary.continuingFailures, [
    {
      source: "one",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 99,
    },
  ]);
});

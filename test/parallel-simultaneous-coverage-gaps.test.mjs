import assert from "node:assert/strict";
import test from "node:test";
import { summarizeSimultaneousCoverageGaps } from "../packages/core/src/parallel-simultaneous-coverage-gaps.ts";

const found = (source, results = [], more = false) => ({
  source,
  results,
  more,
});

const skipped = (source, reason, message = reason, retryAt = undefined) => ({
  source,
  reason,
  message,
  ...(retryAt === undefined ? {} : { retryAt }),
});

const snapshot = (foundEntries = [], skippedEntries = []) => ({
  found: foundEntries,
  skipped: skippedEntries,
});

test("returns an empty report when given no snapshots", () => {
  assert.deepEqual(summarizeSimultaneousCoverageGaps([]), {
    knownSources: [],
    totalAttempts: 0,
    completeAttempts: [],
    totalOutageAttempts: [],
    attempts: [],
    groups: [],
  });
});

test("groups rotating pairs of simultaneously skipped sources", () => {
  const report = summarizeSimultaneousCoverageGaps([
    snapshot(
      [found("gamma", [{ id: "g1" }])],
      [skipped("alpha", "offline"), skipped("beta", "timeout")],
    ),
    snapshot(
      [found("alpha", [{ id: "a1" }])],
      [skipped("beta", "timeout"), skipped("gamma", "bad-response")],
    ),
    snapshot(
      [found("beta", [{ id: "b1" }])],
      [skipped("alpha", "not-installed"), skipped("gamma", "offline")],
    ),
    snapshot(
      [found("gamma", [{ id: "g2" }])],
      [skipped("beta", "error"), skipped("alpha", "sign-in-needed")],
    ),
  ]);

  assert.deepEqual(report.knownSources, ["alpha", "beta", "gamma"]);
  assert.equal(report.totalAttempts, 4);
  assert.deepEqual(report.completeAttempts, []);
  assert.deepEqual(report.totalOutageAttempts, []);
  assert.deepEqual(
    report.groups.map((group) => ({
      sources: group.sources,
      attempts: group.attempts,
      totalOutageAttempts: group.totalOutageAttempts,
    })),
    [
      { sources: ["alpha", "beta"], attempts: [1, 4], totalOutageAttempts: [] },
      { sources: ["beta", "gamma"], attempts: [2], totalOutageAttempts: [] },
      { sources: ["alpha", "gamma"], attempts: [3], totalOutageAttempts: [] },
    ],
  );
  assert.deepEqual(
    report.groups[0].occurrences.map((occurrence) => occurrence.reasons),
    [
      [
        { source: "alpha", reason: "offline", message: "offline" },
        { source: "beta", reason: "timeout", message: "timeout" },
      ],
      [
        {
          source: "alpha",
          reason: "sign-in-needed",
          message: "sign-in-needed",
        },
        { source: "beta", reason: "error", message: "error" },
      ],
    ],
  );
});

test("treats reordered responses as the same group with deterministic ordering", () => {
  const first = summarizeSimultaneousCoverageGaps([
    snapshot(
      [found("zeta", [{ id: 1 }]), found("delta", [{ id: 2 }])],
      [skipped("beta", "timeout"), skipped("alpha", "offline")],
    ),
  ]);
  const second = summarizeSimultaneousCoverageGaps([
    snapshot(
      [found("delta", [{ id: 2 }]), found("zeta", [{ id: 1 }])],
      [skipped("alpha", "offline"), skipped("beta", "timeout")],
    ),
  ]);

  assert.deepEqual(first, second);
  assert.deepEqual(first.groups[0].sources, ["alpha", "beta"]);
  assert.deepEqual(first.groups[0].occurrences[0].respondingSources, [
    "delta",
    "zeta",
  ]);
});

test("distinguishes a total outage from a responding round with zero listings", () => {
  const report = summarizeSimultaneousCoverageGaps([
    snapshot(
      [found("alpha", [], false)],
      [skipped("beta", "timeout"), skipped("gamma", "offline")],
    ),
    snapshot(
      [],
      [
        skipped("alpha", "offline"),
        skipped("beta", "timeout"),
        skipped("gamma", "error"),
      ],
    ),
  ]);

  assert.deepEqual(report.totalOutageAttempts, [2]);
  assert.deepEqual(report.completeAttempts, []);

  assert.equal(report.attempts[0].outcome, "partial");
  assert.equal(report.attempts[0].totalOutage, false);
  assert.deepEqual(report.attempts[0].respondingSources, ["alpha"]);
  assert.equal(report.attempts[0].listingCount, 0);

  assert.equal(report.attempts[1].outcome, "total-outage");
  assert.equal(report.attempts[1].totalOutage, true);
  assert.deepEqual(report.attempts[1].respondingSources, []);
  assert.equal(report.attempts[1].listingCount, 0);

  assert.deepEqual(report.groups[0].totalOutageAttempts, []);
  assert.deepEqual(report.groups[1].totalOutageAttempts, [2]);
});

test("treats an empty successful page across all sources as complete recovery", () => {
  const report = summarizeSimultaneousCoverageGaps([
    snapshot(
      [found("alpha", [{ id: "1" }])],
      [skipped("beta", "limit-reached", "Rate limit reached.", 1_700_000_010)],
    ),
    snapshot([found("alpha", []), found("beta", [])], []),
  ]);

  assert.deepEqual(report.completeAttempts, [2]);
  assert.deepEqual(report.totalOutageAttempts, []);
  assert.equal(report.attempts[1].outcome, "complete");
  assert.equal(report.attempts[1].totalOutage, false);
  assert.equal(report.attempts[1].listingCount, 0);
  assert.deepEqual(report.attempts[1].respondingSources, ["alpha", "beta"]);
  assert.deepEqual(report.attempts[1].skippedSources, []);
  assert.deepEqual(report.attempts[1].omittedSources, []);
  assert.equal(report.groups.length, 1);
  assert.deepEqual(report.groups[0].sources, ["beta"]);
  assert.deepEqual(report.groups[0].attempts, [1]);
});

test("preserves timeouts alongside reported limits and tracks reason changes in the same group", () => {
  const report = summarizeSimultaneousCoverageGaps([
    snapshot(
      [found("healthy", [{ id: "h1" }])],
      [
        skipped("slow", "timeout", "Source search timed out."),
        skipped(
          "limited",
          "limit-reached",
          "Source rate limit reached.",
          1_700_000_100,
        ),
      ],
    ),
    snapshot(
      [found("healthy", [{ id: "h2" }])],
      [
        skipped(
          "slow",
          "limit-reached",
          "Source rate limit reached.",
          1_700_000_200,
        ),
        skipped("limited", "timeout", "Source search timed out."),
      ],
    ),
  ]);

  assert.equal(report.groups.length, 1);
  assert.deepEqual(report.groups[0].sources, ["limited", "slow"]);
  assert.deepEqual(report.groups[0].attempts, [1, 2]);
  assert.deepEqual(report.groups[0].occurrences[0].reasons, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1_700_000_100,
    },
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(report.groups[0].occurrences[1].reasons, [
    {
      source: "limited",
      reason: "timeout",
      message: "Source search timed out.",
    },
    {
      source: "slow",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1_700_000_200,
    },
  ]);
});

test("keeps omitted sources separate from reported failures and empty rounds", () => {
  const report = summarizeSimultaneousCoverageGaps([
    snapshot([found("alpha", [{ id: "a1" }])], [skipped("beta", "offline")]),
    snapshot([], [skipped("beta", "timeout")]),
    snapshot([], []),
    snapshot([found("alpha", []), found("beta", [])], []),
  ]);

  assert.deepEqual(report.knownSources, ["alpha", "beta"]);
  assert.deepEqual(report.groups.length, 1);
  assert.deepEqual(report.groups[0].sources, ["beta"]);
  assert.deepEqual(report.groups[0].attempts, [1, 2]);
  assert.deepEqual(report.groups[0].totalOutageAttempts, [2]);

  assert.deepEqual(report.attempts[0].omittedSources, []);
  assert.deepEqual(report.attempts[1].omittedSources, ["alpha"]);
  assert.deepEqual(report.attempts[1].skippedSources, ["beta"]);
  assert.equal(report.attempts[1].outcome, "total-outage");

  assert.equal(report.attempts[2].outcome, "no-sources");
  assert.equal(report.attempts[2].totalOutage, false);
  assert.deepEqual(report.attempts[2].skippedSources, []);
  assert.deepEqual(report.attempts[2].omittedSources, ["alpha", "beta"]);

  assert.deepEqual(report.completeAttempts, [4]);
});

test("reconciles every group occurrence against the original source outcomes", () => {
  const attempts = [
    snapshot(
      [found("gamma", [{ id: 1 }, { id: 2 }]), found("delta", [])],
      [
        skipped("alpha", "timeout", "Source search timed out."),
        skipped(
          "beta",
          "limit-reached",
          "Source rate limit reached.",
          1_700_000_500,
        ),
      ],
    ),
    snapshot(
      [],
      [
        skipped("alpha", "offline", "Source is offline."),
        skipped("beta", "error", "Source search failed."),
        skipped(
          "gamma",
          "bad-response",
          "Source returned an invalid response.",
        ),
      ],
    ),
    snapshot(
      [found("alpha", [{ id: 3 }])],
      [
        skipped("beta", "timeout", "Source search timed out."),
        skipped("alpha-skip", "sign-in-needed", "Source requires sign-in."),
      ],
    ),
    snapshot(
      [
        found("alpha", [{ id: 4 }]),
        found("alpha-skip", []),
        found("beta", [{ id: 5 }]),
        found("delta", []),
        found("gamma", [{ id: 6 }]),
      ],
      [],
    ),
  ];

  const report = summarizeSimultaneousCoverageGaps(attempts);
  const seenAttemptNumbers = [];

  for (const group of report.groups) {
    assert.deepEqual(
      group.attempts,
      group.occurrences.map((occurrence) => occurrence.attempt),
    );
    for (const occurrence of group.occurrences) {
      seenAttemptNumbers.push(occurrence.attempt);
      const original = attempts[occurrence.attempt - 1];
      const expectedSkipped = [...original.skipped].sort((a, b) =>
        a.source < b.source ? -1 : a.source > b.source ? 1 : 0,
      );
      const expectedFound = [...original.found].sort((a, b) =>
        a.source < b.source ? -1 : a.source > b.source ? 1 : 0,
      );

      assert.deepEqual(
        group.sources,
        expectedSkipped.map((entry) => entry.source),
      );
      assert.deepEqual(
        occurrence.reasons,
        expectedSkipped.map((entry) => ({
          source: entry.source,
          reason: entry.reason,
          message: entry.message,
          ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
        })),
      );
      assert.deepEqual(
        occurrence.respondingSources,
        expectedFound.map((entry) => entry.source),
      );
      assert.equal(
        occurrence.listingCount,
        original.found.reduce((sum, entry) => sum + entry.results.length, 0),
      );
      assert.equal(occurrence.totalOutage, original.found.length === 0);
      for (const omitted of occurrence.omittedSources) {
        assert.equal(
          original.found.some((entry) => entry.source === omitted),
          false,
        );
        assert.equal(
          original.skipped.some((entry) => entry.source === omitted),
          false,
        );
      }
    }
  }

  assert.deepEqual(
    seenAttemptNumbers.sort((a, b) => a - b),
    [1, 2, 3],
  );
  assert.deepEqual(report.completeAttempts, [4]);
});

test("does not collide group keys when source names contain delimiters", () => {
  const report = summarizeSimultaneousCoverageGaps([
    snapshot([], [skipped("a,b", "offline")]),
    snapshot([], [skipped("a", "offline"), skipped("b", "offline")]),
  ]);

  assert.equal(report.groups.length, 2);
  assert.deepEqual(report.groups[0].sources, ["a,b"]);
  assert.deepEqual(report.groups[1].sources, ["a", "b"]);
});

test("rejects duplicate source names within an attempt", () => {
  assert.throws(
    () =>
      summarizeSimultaneousCoverageGaps([
        snapshot([found("alpha"), found("alpha")], []),
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeSimultaneousCoverageGaps([
        snapshot(
          [],
          [skipped("alpha", "offline"), skipped("alpha", "timeout")],
        ),
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeSimultaneousCoverageGaps([
        snapshot([found("alpha")], [skipped("alpha", "timeout")]),
      ]),
    RangeError,
  );
});

test("returns frozen structures without mutating input snapshots", () => {
  const input = [
    snapshot(
      [found("zeta", [{ id: 1 }])],
      [skipped("beta", "timeout"), skipped("alpha", "offline")],
    ),
  ];
  const before = structuredClone(input);
  const report = summarizeSimultaneousCoverageGaps(input);

  assert.deepEqual(input, before);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.groups), true);
  assert.equal(Object.isFrozen(report.groups[0]), true);
  assert.equal(Object.isFrozen(report.groups[0].occurrences), true);
  assert.equal(Object.isFrozen(report.groups[0].occurrences[0].reasons), true);
  assert.equal(
    Object.isFrozen(report.groups[0].occurrences[0].reasons[0]),
    true,
  );
});

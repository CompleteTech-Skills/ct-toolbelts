import assert from "node:assert/strict";
import test from "node:test";
import { analyzeConnectorReplayPageReplacements } from "../packages/core/src/connector-replay-page-replacements.ts";

const listing = (url, overrides = {}) => ({
  source: "synthetic-source",
  name: url.split("/").at(-1),
  listingUrl: `https://items.example.test/${url}`,
  provider: "first-provider",
  scores: [{ label: "fit", value: 1 }],
  ...overrides,
});
const ok = (results) => ({ ok: true, results, more: false, dropped: 0 });
const attempt = (result, input = {}) => ({
  source: "synthetic-source",
  input: { text: "same query", owner: "alice", limit: 5, page: 2, ...input },
  result,
});

test("reports repeated successful gaps, last observed row, and provider changes while absent", () => {
  const before = listing("tool", { name: "Before" });
  const returned = listing("tool", {
    name: "After",
    provider: "second-provider",
  });
  const report = analyzeConnectorReplayPageReplacements([
    attempt(ok([before])),
    attempt(ok([])),
    attempt({ ok: false, kind: "offline", message: "offline" }),
    attempt(ok([returned])),
    attempt(ok([])),
    attempt(
      ok([listing("tool", { name: "Final", provider: "second-provider" })]),
    ),
  ]);

  assert.equal(report.groups.length, 1);
  assert.deepEqual(
    report.groups[0].returns.map((entry) => ({
      absentAttempts: entry.absentAttempts,
      lastObserved: entry.lastObserved,
      returnedAt: entry.returnedAt,
      changedWhileAbsent: entry.changedWhileAbsent,
      changedFields: entry.changedFields,
      ambiguous: entry.ambiguous,
    })),
    [
      {
        absentAttempts: [2],
        lastObserved: { attempt: 1, position: 1, listing: before },
        returnedAt: { attempt: 4, position: 1 },
        changedWhileAbsent: true,
        changedFields: ["name", "provider"],
        ambiguous: false,
      },
      {
        absentAttempts: [5],
        lastObserved: { attempt: 4, position: 1, listing: returned },
        returnedAt: { attempt: 6, position: 1 },
        changedWhileAbsent: true,
        changedFields: ["name"],
        ambiguous: false,
      },
    ],
  );
  assert.deepEqual(report.groups[0].failedAttempts, [3]);
});

test("separates identical queries owned by different people and includes all request dimensions", () => {
  const report = analyzeConnectorReplayPageReplacements([
    attempt(ok([listing("a")]), { owner: "alice" }),
    attempt(ok([]), { owner: "bob" }),
    attempt(ok([]), { owner: "alice" }),
    attempt(ok([listing("a")]), { owner: "alice" }),
    attempt(ok([]), { owner: "alice", limit: 6 }),
    attempt(ok([]), { owner: "alice", page: 3 }),
  ]);
  assert.equal(report.groups.length, 4);
  assert.deepEqual(
    report.groups.map((group) => group.request),
    [
      {
        source: "synthetic-source",
        owner: "alice",
        query: "same query",
        limit: 5,
        page: 2,
      },
      {
        source: "synthetic-source",
        owner: "bob",
        query: "same query",
        limit: 5,
        page: 2,
      },
      {
        source: "synthetic-source",
        owner: "alice",
        query: "same query",
        limit: 6,
        page: 2,
      },
      {
        source: "synthetic-source",
        owner: "alice",
        query: "same query",
        limit: 5,
        page: 3,
      },
    ],
  );
  assert.equal(report.groups[0].returns.length, 1);
  assert.equal(report.groups[1].returns.length, 0);
});

test("flags duplicate addresses even when they become unique, without assigning an identity", () => {
  const row = listing("duplicate", { name: "One" });
  const report = analyzeConnectorReplayPageReplacements([
    attempt(ok([row, listing("duplicate", { name: "Two" })])),
    attempt(ok([])),
    attempt(ok([row])),
  ]);
  assert.deepEqual(report.groups[0].ambiguousAddresses, [
    {
      source: "synthetic-source",
      listingUrl: row.listingUrl,
      attempts: [1],
      positionsByAttempt: [{ attempt: 1, positions: [1, 2] }],
    },
  ]);
  assert.deepEqual(report.groups[0].returns, [
    {
      source: "synthetic-source",
      listingUrl: row.listingUrl,
      absentAttempts: [2],
      lastObserved: null,
      returnedAt: { attempt: 3, position: 1 },
      changedWhileAbsent: null,
      changedFields: null,
      ambiguous: true,
    },
  ]);
});

test("closes each absence when a duplicate address page shows the row returned", () => {
  const row = listing("returning", { name: "Original" });
  const duplicate = listing("returning", { name: "Duplicate" });
  const report = analyzeConnectorReplayPageReplacements([
    attempt(ok([row])),
    attempt(ok([])),
    attempt(ok([row, duplicate])),
    attempt(ok([])),
    attempt(ok([row])),
  ]);

  assert.deepEqual(
    report.groups[0].returns.map((entry) => ({
      absentAttempts: entry.absentAttempts,
      lastObserved: entry.lastObserved,
      returnedAt: entry.returnedAt,
      changedWhileAbsent: entry.changedWhileAbsent,
      changedFields: entry.changedFields,
      ambiguous: entry.ambiguous,
    })),
    [
      {
        absentAttempts: [2],
        lastObserved: null,
        returnedAt: { attempt: 3, position: 1 },
        changedWhileAbsent: null,
        changedFields: null,
        ambiguous: true,
      },
      {
        absentAttempts: [4],
        lastObserved: null,
        returnedAt: { attempt: 5, position: 1 },
        changedWhileAbsent: null,
        changedFields: null,
        ambiguous: true,
      },
    ],
  );
});

test("uses the latest unique row after a duplicate before a later return", () => {
  const first = listing("returning", { name: "A" });
  const duplicate = listing("returning", { name: "A2" });
  const latestUnique = listing("returning", { name: "A" });
  const returned = listing("returning", { name: "B" });
  const report = analyzeConnectorReplayPageReplacements([
    attempt(ok([first])),
    attempt(ok([first, duplicate])),
    attempt(ok([latestUnique])),
    attempt(ok([])),
    attempt(ok([returned])),
  ]);

  assert.deepEqual(report.groups[0].returns, [
    {
      source: "synthetic-source",
      listingUrl: first.listingUrl,
      absentAttempts: [4],
      lastObserved: { attempt: 3, position: 1, listing: latestUnique },
      returnedAt: { attempt: 5, position: 1 },
      changedWhileAbsent: true,
      changedFields: ["name"],
      ambiguous: false,
    },
  ]);
});

test("composes adjacent successful relocation and multiplicity comparisons", () => {
  const row = listing("a");
  const report = analyzeConnectorReplayPageReplacements([
    attempt(ok([row])),
    attempt({ ok: false, kind: "offline", message: "offline" }),
    attempt(ok([listing("a", { provider: "new-provider" })])),
  ]);
  assert.deepEqual(
    report.groups[0].comparisons.map((comparison) => comparison.attempts),
    [[1, 3]],
  );
  assert.deepEqual(
    report.groups[0].comparisons[0].relocation.matched[0].changedFields,
    ["provider"],
  );
  assert.equal(
    report.groups[0].comparisons[0].multiplicity.multisetMatches,
    false,
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { summarizeCacheResultAges } from "../packages/core/src/cache-result-age-summary.ts";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const DAY_START = Date.UTC(2026, 5, 10, 10, 0, 0);
const DAY_KEY = "2026-06-10";
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 5, 11, 0, 0, 0);

function entryKey(source, input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit,
        input.page,
      ]),
    )
    .digest("hex");
}

async function createSandbox(t, label) {
  const raw = await mkdtemp(join(tmpdir(), label));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createCountingConnector(source, responses) {
  const calls = [];
  const versions = new Map();
  return {
    source,
    calls,
    async search(input, at) {
      const id = JSON.stringify([source, input.text, input.page ?? 1]);
      const version = (versions.get(id) ?? 0) + 1;
      versions.set(id, version);
      calls.push({
        source,
        text: input.text,
        page: input.page ?? 1,
        at,
        version,
      });
      const response = responses({ source, input, version, at });
      return structuredClone(response);
    },
  };
}

async function runScenario({
  cachePath,
  alphaKeepMs,
  controlKeepMs,
  alphaDailyLimit,
  controlDailyLimit,
  schedule,
}) {
  let now = DAY_START;
  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const observed = createCacheRepeatSavings(cache);
  const connectors = {
    alpha: createCountingConnector("alpha", ({ input, version }) =>
      input.text === "query-two"
        ? { ok: true, results: [] }
        : {
            ok: true,
            results: [
              { id: `secret-alpha-${input.text}-p${input.page}-v${version}` },
            ],
          },
    ),
    control: createCountingConnector("control", ({ input, version }) => ({
      ok: true,
      results: [
        { id: `secret-control-${input.text}-p${input.page}-v${version}` },
      ],
    })),
  };

  const policies = {
    alpha: {
      saveToDisk: true,
      keepMs: alphaKeepMs,
      dailyLimit: alphaDailyLimit,
    },
    control: {
      saveToDisk: true,
      keepMs: controlKeepMs,
      dailyLimit: controlDailyLimit,
    },
  };

  const records = [];
  for (const step of schedule) {
    now = step.at;
    const connector = connectors[step.source];
    const input = { text: step.text, page: step.page };
    const answer = await observed.search(
      step.source,
      input,
      policies[step.source],
      () => connector.search(input, now),
    );
    records.push({
      phase: step.phase,
      id: step.id,
      source: step.source,
      text: step.text,
      page: step.page,
      at: step.at,
      answer,
    });
  }

  return {
    records,
    snapshot: observed.snapshot(),
    calls: {
      alpha: connectors.alpha.calls,
      control: connectors.control.calls,
    },
    disk: JSON.parse(await readFile(cachePath, "utf8")),
  };
}

test("reported age, retention impact, and repeat savings match actual cache hits, calls, and named skips", async (t) => {
  const shortKeepMs = 60_000;
  const longKeepMs = 180_000;
  const controlKeepMs = 180_000;
  const alphaDailyLimit = 4;
  const controlDailyLimit = 2;
  const replayAt = DAY_START + 100_000;

  const schedule = [
    {
      phase: "populate",
      id: "alpha-q1-p1-seed",
      source: "alpha",
      text: "query-one",
      page: 1,
      at: DAY_START,
    },
    {
      phase: "populate",
      id: "control-seed",
      source: "control",
      text: "control-query",
      page: 1,
      at: DAY_START + 10_000,
    },
    {
      phase: "populate",
      id: "alpha-q1-p2-seed",
      source: "alpha",
      text: "query-one",
      page: 2,
      at: DAY_START + 30_000,
    },
    {
      phase: "populate",
      id: "alpha-q2-p1-seed",
      source: "alpha",
      text: "query-two",
      page: 1,
      at: DAY_START + 60_000,
    },
    {
      phase: "replay",
      id: "alpha-q1-p1-replay",
      source: "alpha",
      text: "query-one",
      page: 1,
      at: replayAt,
    },
    {
      phase: "replay",
      id: "alpha-q2-p1-replay",
      source: "alpha",
      text: "query-two",
      page: 1,
      at: replayAt,
    },
    {
      phase: "replay",
      id: "alpha-q1-p2-replay",
      source: "alpha",
      text: "query-one",
      page: 2,
      at: replayAt,
    },
    {
      phase: "replay",
      id: "control-replay",
      source: "control",
      text: "control-query",
      page: 1,
      at: replayAt,
    },
  ];

  const shortDir = await createSandbox(t, "cache-parity-short-");
  const longDir = await createSandbox(t, "cache-parity-long-");

  const shortRun = await runScenario({
    cachePath: join(shortDir, "cache.json"),
    alphaKeepMs: shortKeepMs,
    controlKeepMs,
    alphaDailyLimit,
    controlDailyLimit,
    schedule,
  });
  const longRun = await runScenario({
    cachePath: join(longDir, "cache.json"),
    alphaKeepMs: longKeepMs,
    controlKeepMs,
    alphaDailyLimit,
    controlDailyLimit,
    schedule,
  });

  // Independent runs: short retention uses the one remaining slot to refresh
  // query-one page 1, reuses younger query-two page 1 (empty), and skips
  // expired query-one page 2 with a named source message.
  const shortReplay = shortRun.records.filter((r) => r.phase === "replay");
  const shortQ1P1 = shortReplay.find((r) => r.id === "alpha-q1-p1-replay");
  const shortQ2P1 = shortReplay.find((r) => r.id === "alpha-q2-p1-replay");
  const shortQ1P2 = shortReplay.find((r) => r.id === "alpha-q1-p2-replay");
  const shortControl = shortReplay.find((r) => r.id === "control-replay");

  assert.equal(shortQ1P1.answer.ok, true);
  assert.equal(shortQ1P1.answer.fromCache, undefined);
  assert.equal(shortQ1P1.answer.fetchedAt, replayAt);

  assert.equal(shortQ2P1.answer.ok, true);
  assert.equal(shortQ2P1.answer.fromCache, true);
  assert.equal(shortQ2P1.answer.fetchedAt, DAY_START + 60_000);
  assert.deepEqual(shortQ2P1.answer.results, []);

  assert.deepEqual(shortQ1P2.answer, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: NEXT_UTC_MIDNIGHT,
  });

  assert.equal(shortControl.answer.ok, true);
  assert.equal(shortControl.answer.fromCache, true);
  assert.equal(shortControl.answer.fetchedAt, DAY_START + 10_000);

  // Replacement fetch only updated query-one page 1 on disk; sibling pages
  // kept their original fetchedAt timestamps.
  assert.equal(
    shortRun.disk.results[entryKey("alpha", { text: "query-one", page: 1 })]
      .fetchedAt,
    replayAt,
  );
  assert.equal(
    shortRun.disk.results[entryKey("alpha", { text: "query-two", page: 1 })]
      .fetchedAt,
    DAY_START + 60_000,
  );
  assert.equal(
    shortRun.disk.results[entryKey("alpha", { text: "query-one", page: 2 })],
    undefined,
  );
  assert.equal(
    shortRun.disk.results[
      entryKey("control", { text: "control-query", page: 1 })
    ].fetchedAt,
    DAY_START + 10_000,
  );

  // Long retention keeps every page reusable with zero extra connector calls.
  const longReplay = longRun.records.filter((r) => r.phase === "replay");
  assert.ok(
    longReplay.every((r) => r.answer.ok && r.answer.fromCache === true),
  );
  assert.equal(
    longReplay.find((r) => r.id === "alpha-q1-p1-replay").answer.fetchedAt,
    DAY_START,
  );
  assert.equal(
    longReplay.find((r) => r.id === "alpha-q2-p1-replay").answer.fetchedAt,
    DAY_START + 60_000,
  );
  assert.equal(
    longReplay.find((r) => r.id === "alpha-q1-p2-replay").answer.fetchedAt,
    DAY_START + 30_000,
  );
  assert.equal(
    longReplay.find((r) => r.id === "control-replay").answer.fetchedAt,
    DAY_START + 10_000,
  );

  // Actual connector calls and disk quota counts match repeat-savings observer.
  assert.deepEqual(shortRun.snapshot.bySource.alpha, {
    askInvocations: 4,
    cacheHits: 1,
    limitResponses: 1,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.deepEqual(shortRun.snapshot.bySource.control, {
    askInvocations: 1,
    cacheHits: 1,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.equal(shortRun.calls.alpha.length, 4);
  assert.equal(shortRun.calls.control.length, 1);
  assert.deepEqual(shortRun.disk.counts, {
    [JSON.stringify(["alpha", DAY_KEY])]: 4,
    [JSON.stringify(["control", DAY_KEY])]: 1,
  });

  assert.deepEqual(longRun.snapshot.bySource.alpha, {
    askInvocations: 3,
    cacheHits: 3,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.deepEqual(longRun.snapshot.bySource.control, {
    askInvocations: 1,
    cacheHits: 1,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });
  assert.equal(longRun.calls.alpha.length, 3);
  assert.equal(longRun.calls.control.length, 1);
  assert.deepEqual(longRun.disk.counts, {
    [JSON.stringify(["alpha", DAY_KEY])]: 3,
    [JSON.stringify(["control", DAY_KEY])]: 1,
  });

  // Retention budget impact matches the live local-cache runs for alpha.
  const toImpactQueries = (source) =>
    schedule
      .filter((step) => step.source === source)
      .map((step) => ({
        id: step.id,
        source: step.source,
        text: step.text,
        page: step.page,
        at: step.at,
        answer:
          step.text === "query-two"
            ? { ok: true, results: [] }
            : { ok: true, results: [{ id: `${step.id}-ok` }] },
      }));

  const alphaImpact = await compareCacheRetentionBudgetImpact({
    queries: toImpactQueries("alpha"),
    dailyLimits: { alpha: alphaDailyLimit },
    baselineKeepMs: shortKeepMs,
    candidateKeepMs: longKeepMs,
  });

  assert.equal(
    alphaImpact.baseline.totalCalls,
    shortRun.snapshot.bySource.alpha.askInvocations,
  );
  assert.equal(
    alphaImpact.baseline.totalCacheHits,
    shortRun.snapshot.bySource.alpha.cacheHits,
  );
  assert.equal(alphaImpact.baseline.sources[0].emptyHits, 1);
  assert.equal(
    alphaImpact.baseline.totalLimitSkips,
    shortRun.snapshot.bySource.alpha.limitResponses,
  );
  assert.equal(alphaImpact.baseline.firstUnavailable?.id, "alpha-q1-p2-replay");
  assert.equal(
    alphaImpact.baseline.firstUnavailable?.message,
    "Daily search limit reached for alpha",
  );
  assert.equal(
    alphaImpact.baseline.firstUnavailable?.retryAt,
    NEXT_UTC_MIDNIGHT,
  );

  assert.equal(
    alphaImpact.candidate.totalCalls,
    longRun.snapshot.bySource.alpha.askInvocations,
  );
  assert.equal(
    alphaImpact.candidate.totalCacheHits,
    longRun.snapshot.bySource.alpha.cacheHits,
  );
  assert.equal(alphaImpact.candidate.sources[0].emptyHits, 1);
  assert.equal(
    alphaImpact.candidate.totalLimitSkips,
    longRun.snapshot.bySource.alpha.limitResponses,
  );
  assert.equal(alphaImpact.candidate.firstUnavailable, null);
  assert.deepEqual(alphaImpact.delta, {
    calls: -1,
    cacheHits: 2,
    limitSkips: -1,
  });

  // Control source with unchanged policy reports zero delta across both runs.
  const controlImpact = await compareCacheRetentionBudgetImpact({
    queries: toImpactQueries("control"),
    dailyLimits: { control: controlDailyLimit },
    baselineKeepMs: controlKeepMs,
    candidateKeepMs: controlKeepMs,
  });
  assert.equal(controlImpact.baseline.totalCalls, 1);
  assert.equal(controlImpact.baseline.totalCacheHits, 1);
  assert.equal(controlImpact.baseline.totalLimitSkips, 0);
  assert.deepEqual(controlImpact.delta, {
    calls: 0,
    cacheHits: 0,
    limitSkips: 0,
  });

  // Age summary reflects replacement age separately from surviving sibling pages.
  const checkAt = replayAt + 10_000;
  const shortAges = summarizeCacheResultAges(
    shortReplay.map((r) => ({
      source: r.source,
      page: r.page,
      answer: r.answer,
    })),
    checkAt,
  );
  assert.equal(shortAges.pages[0].ageMs, 10_000);
  assert.equal(shortAges.pages[0].fromCache, false);
  assert.equal(shortAges.pages[1].ageMs, 50_000);
  assert.equal(shortAges.pages[1].fromCache, true);
  assert.equal(shortAges.pages[1].empty, true);
  assert.equal(shortAges.pages[2].outcome, "skipped");
  assert.equal(shortAges.pages[2].ageMs, null);
  assert.equal(shortAges.pages[2].retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(shortAges.pages[3].ageMs, 100_000);
  assert.equal(shortAges.pages[3].fromCache, true);

  const shortAlphaAge = shortAges.sources.find((s) => s.source === "alpha");
  assert.deepEqual(shortAlphaAge, {
    source: "alpha",
    pageCount: 3,
    successfulCount: 2,
    emptyCount: 1,
    skippedCount: 1,
    oldestFetchedAt: DAY_START + 60_000,
    newestFetchedAt: replayAt,
    ageMs: 50_000,
  });
  const shortControlAge = shortAges.sources.find((s) => s.source === "control");
  assert.deepEqual(shortControlAge, {
    source: "control",
    pageCount: 1,
    successfulCount: 1,
    emptyCount: 0,
    skippedCount: 0,
    oldestFetchedAt: DAY_START + 10_000,
    newestFetchedAt: DAY_START + 10_000,
    ageMs: 100_000,
  });

  // Long run age summary keeps the oldest original timestamp across all pages.
  const longAges = summarizeCacheResultAges(
    longReplay.map((r) => ({
      source: r.source,
      page: r.page,
      answer: r.answer,
    })),
    checkAt,
  );
  const longAlphaAge = longAges.sources.find((s) => s.source === "alpha");
  assert.deepEqual(longAlphaAge, {
    source: "alpha",
    pageCount: 3,
    successfulCount: 3,
    emptyCount: 1,
    skippedCount: 0,
    oldestFetchedAt: DAY_START,
    newestFetchedAt: DAY_START + 60_000,
    ageMs: 110_000,
  });

  // Neither observer snapshots nor age summaries leak query strings or payloads.
  const reportText = JSON.stringify({
    shortSnapshot: shortRun.snapshot,
    longSnapshot: longRun.snapshot,
    shortAges,
    longAges,
  });
  assert.doesNotMatch(
    reportText,
    /query-one|query-two|control-query|secret-alpha|secret-control/,
  );
});

test("reopening across exact expiry boundary replaces only the expired page without refreshing its sibling", async (t) => {
  const dir = await createSandbox(t, "cache-parity-boundary-");
  const cachePath = join(dir, "cache.json");
  const keepMs = 10_000;
  let now = DAY_START;

  const alphaConnector = createCountingConnector(
    "alpha",
    ({ input, version }) => ({
      ok: true,
      results: [{ id: `p${input.page}-v${version}` }],
    }),
  );
  const controlConnector = createCountingConnector(
    "control",
    ({ version }) => ({
      ok: true,
      results: [{ id: `c-v${version}` }],
    }),
  );

  const openObserved = () =>
    createCacheRepeatSavings(
      createSearchCache({ file: nodeCacheFile(cachePath), now: () => now }),
    );
  const alphaPolicy = { saveToDisk: true, keepMs, dailyLimit: 3 };
  const controlPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

  const initial = openObserved();
  const p1Seed = await initial.search(
    "alpha",
    { text: "shared-query", page: 1 },
    alphaPolicy,
    () => alphaConnector.search({ text: "shared-query", page: 1 }, now),
  );
  const controlSeed = await initial.search(
    "control",
    { text: "control-query", page: 1 },
    controlPolicy,
    () => controlConnector.search({ text: "control-query", page: 1 }, now),
  );

  now = DAY_START + 1_000;
  const p2Seed = await initial.search(
    "alpha",
    { text: "shared-query", page: 2 },
    alphaPolicy,
    () => alphaConnector.search({ text: "shared-query", page: 2 }, now),
  );

  assert.equal(p1Seed.fetchedAt, DAY_START);
  assert.equal(p2Seed.fetchedAt, DAY_START + 1_000);
  assert.equal(controlSeed.fetchedAt, DAY_START);
  assert.equal(alphaConnector.calls.length, 2);
  assert.equal(controlConnector.calls.length, 1);

  // Just before page 1 expires, reopening hits both sibling pages and control.
  now = DAY_START + keepMs - 1;
  const beforeExpiry = openObserved();
  const p1Before = await beforeExpiry.search(
    "alpha",
    { text: "shared-query", page: 1 },
    alphaPolicy,
    () => alphaConnector.search({ text: "shared-query", page: 1 }, now),
  );
  const p2Before = await beforeExpiry.search(
    "alpha",
    { text: "shared-query", page: 2 },
    alphaPolicy,
    () => alphaConnector.search({ text: "shared-query", page: 2 }, now),
  );
  assert.equal(p1Before.fromCache, true);
  assert.equal(p1Before.fetchedAt, DAY_START);
  assert.equal(p2Before.fromCache, true);
  assert.equal(p2Before.fetchedAt, DAY_START + 1_000);
  assert.equal(alphaConnector.calls.length, 2);

  // At exact expiry of page 1 (fetchedAt + keepMs), the 1 remaining slot
  // replaces page 1 while page 2 stays reusable at its original fetchedAt.
  now = DAY_START + keepMs;
  const atExpiry = openObserved();
  const p1Replaced = await atExpiry.search(
    "alpha",
    { text: "shared-query", page: 1 },
    alphaPolicy,
    () => alphaConnector.search({ text: "shared-query", page: 1 }, now),
  );
  const p2Sibling = await atExpiry.search(
    "alpha",
    { text: "shared-query", page: 2 },
    alphaPolicy,
    () => alphaConnector.search({ text: "shared-query", page: 2 }, now),
  );
  const controlAfter = await atExpiry.search(
    "control",
    { text: "control-query", page: 1 },
    controlPolicy,
    () => controlConnector.search({ text: "control-query", page: 1 }, now),
  );

  assert.equal(p1Replaced.fromCache, undefined);
  assert.equal(p1Replaced.fetchedAt, DAY_START + keepMs);
  assert.deepEqual(p1Replaced.results, [{ id: "p1-v2" }]);

  assert.equal(p2Sibling.fromCache, true);
  assert.equal(p2Sibling.fetchedAt, DAY_START + 1_000);
  assert.deepEqual(p2Sibling.results, [{ id: "p2-v1" }]);

  assert.equal(controlAfter.fromCache, true);
  assert.equal(controlAfter.fetchedAt, DAY_START);
  assert.equal(alphaConnector.calls.length, 3);
  assert.equal(controlConnector.calls.length, 1);

  // Age summary confirms page 1 is age 0 while page 2 stays age keepMs - 1000.
  const ages = summarizeCacheResultAges(
    [
      { source: "alpha", page: 1, answer: p1Replaced },
      { source: "alpha", page: 2, answer: p2Sibling },
      { source: "control", page: 1, answer: controlAfter },
    ],
    now,
  );
  assert.equal(ages.pages[0].ageMs, 0);
  assert.equal(ages.pages[1].ageMs, keepMs - 1_000);
  assert.equal(ages.pages[2].ageMs, keepMs);

  // Once page 2 also reaches expiry, the exhausted daily limit skips it cleanly.
  now = DAY_START + 1_000 + keepMs;
  const p2Expired = await atExpiry.search(
    "alpha",
    { text: "shared-query", page: 2 },
    alphaPolicy,
    () => alphaConnector.search({ text: "shared-query", page: 2 }, now),
  );
  assert.deepEqual(p2Expired, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: NEXT_UTC_MIDNIGHT,
  });
  assert.equal(alphaConnector.calls.length, 3);

  assert.deepEqual(atExpiry.snapshot().bySource.alpha, {
    askInvocations: 1,
    cacheHits: 1,
    limitResponses: 1,
    sharedAnswers: 0,
    ambiguousOutcomes: 0,
  });

  // Retention budget impact agrees on the exact boundary transition.
  const impact = await compareCacheRetentionBudgetImpact({
    queries: [
      { source: "alpha", text: "shared-query", page: 1, at: DAY_START },
      { source: "alpha", text: "shared-query", page: 2, at: DAY_START + 1_000 },
      {
        source: "alpha",
        text: "shared-query",
        page: 1,
        at: DAY_START + keepMs - 1,
      },
      {
        source: "alpha",
        text: "shared-query",
        page: 2,
        at: DAY_START + keepMs - 1,
      },
      {
        source: "alpha",
        text: "shared-query",
        page: 1,
        at: DAY_START + keepMs,
      },
      {
        source: "alpha",
        text: "shared-query",
        page: 2,
        at: DAY_START + keepMs,
      },
      {
        id: "p2-expired",
        source: "alpha",
        text: "shared-query",
        page: 2,
        at: DAY_START + 1_000 + keepMs,
      },
    ],
    dailyLimits: { alpha: 3 },
    baselineKeepMs: keepMs,
    candidateKeepMs: keepMs + 2_000,
  });
  assert.equal(impact.baseline.totalCalls, 3);
  assert.equal(impact.baseline.totalCacheHits, 3);
  assert.equal(impact.baseline.totalLimitSkips, 1);
  assert.equal(impact.baseline.firstUnavailable?.id, "p2-expired");
  assert.equal(impact.candidate.totalCalls, 2);
  assert.equal(impact.candidate.totalCacheHits, 5);
  assert.equal(impact.candidate.totalLimitSkips, 0);
  assert.deepEqual(impact.delta, { calls: -1, cacheHits: 2, limitSkips: -1 });
});

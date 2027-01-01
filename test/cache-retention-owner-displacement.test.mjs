import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCacheRetentionBudgetImpact } from "../packages/core/src/cache-retention-budget-impact.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 5, 10, 12);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 5, 11);
const SHORT_KEEP_MS = 1_000;
const LONG_KEEP_MS = 2_000;

const schedule = [
  {
    id: "owner-ada-seed",
    source: "alpha",
    text: "  shared words  ",
    owner: "ada",
    page: 1,
    at: START,
  },
  {
    id: "control-seed",
    source: "control",
    text: "shared words",
    page: 1,
    at: START + 100,
  },
  {
    id: "owner-bea-seed",
    source: "alpha",
    text: "shared words",
    owner: "bea",
    page: 1,
    at: START + 200,
  },
  {
    id: "control-repeat",
    source: "control",
    text: "shared words",
    page: 1,
    at: START + 900,
  },
  {
    id: "owner-ada-repeat",
    source: "alpha",
    text: "shared words",
    owner: "ada",
    page: 1,
    at: START + 1_000,
  },
  {
    id: "owner-cyra-opportunity",
    source: "alpha",
    text: "shared words",
    owner: "cyra",
    page: 1,
    at: START + 1_100,
  },
  {
    id: "unfiltered-repeat",
    source: "alpha",
    text: "shared words",
    page: 1,
    at: START + 1_200,
  },
];

const dailyLimits = { alpha: 3, control: 1 };

function identity(source, input) {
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

function fixture(source, input, version) {
  return {
    ok: true,
    results: [
      {
        id: `${source}:${input.owner ?? "unfiltered"}:${input.page}:v${version}`,
      },
    ],
  };
}

async function replayThroughDiskCache(cachePath, keepMs) {
  let now = START;
  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => now,
  });
  const calls = [];
  const versions = new Map();
  const records = [];

  for (const step of schedule) {
    now = step.at;
    const input = {
      text: step.text,
      ...(step.owner === undefined ? {} : { owner: step.owner }),
      page: step.page,
    };
    const key = identity(step.source, input);
    const version = (versions.get(key) ?? 0) + 1;
    const answer = await cache.search(
      step.source,
      input,
      {
        saveToDisk: true,
        keepMs,
        dailyLimit: dailyLimits[step.source],
      },
      async () => {
        versions.set(key, version);
        calls.push({ id: step.id, source: step.source, identity: key });
        return fixture(step.source, input, version);
      },
    );
    records.push({ ...step, identity: key, answer });
  }

  return {
    records,
    calls,
    disk: JSON.parse(await readFile(cachePath, "utf8")),
  };
}

test("longer owner scoped retention displaces a different owner's daily request", async (t) => {
  const experiment = await compareCacheRetentionBudgetImpact({
    queries: schedule.map((step) => ({
      ...step,
      answer: fixture(step.source, step, 1),
    })),
    dailyLimits,
    baselineKeepMs: SHORT_KEEP_MS,
    candidateKeepMs: LONG_KEEP_MS,
  });

  const shortRoot = await createSandbox(t, "cache-owner-short-");
  const longRoot = await createSandbox(t, "cache-owner-long-");
  const short = await replayThroughDiskCache(
    join(shortRoot, "cache.json"),
    SHORT_KEEP_MS,
  );
  const long = await replayThroughDiskCache(
    join(longRoot, "cache.json"),
    LONG_KEEP_MS,
  );

  const byId = (run, id) => run.records.find((record) => record.id === id);
  const shortAda = byId(short, "owner-ada-repeat");
  const longAda = byId(long, "owner-ada-repeat");
  const shortCyra = byId(short, "owner-cyra-opportunity");
  const longCyra = byId(long, "owner-cyra-opportunity");
  const shortUnfiltered = byId(short, "unfiltered-repeat");
  const longUnfiltered = byId(long, "unfiltered-repeat");

  // At exactly fetchedAt + 1000, short retention expires Ada's entry.
  assert.equal(shortAda.answer.fromCache, undefined);
  assert.equal(shortAda.answer.fetchedAt, START + SHORT_KEEP_MS);
  assert.equal(longAda.answer.fromCache, true);
  assert.equal(longAda.answer.fetchedAt, START);
  assert.deepEqual(longAda.answer.results, [{ id: "alpha:ada:1:v1" }]);

  // The saved Ada request leaves the third alpha slot for Cyra. The cache key
  // keeps owner-filtered and unfiltered responses isolated.
  assert.equal(shortCyra.answer.kind, "limit-reached");
  assert.equal(shortCyra.answer.retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(longCyra.answer.fromCache, undefined);
  assert.deepEqual(longCyra.answer.results, [{ id: "alpha:cyra:1:v1" }]);
  assert.notEqual(longCyra.identity, byId(long, "owner-ada-seed").identity);
  assert.notEqual(longAda.identity, longUnfiltered.identity);
  assert.equal(shortUnfiltered.answer.kind, "limit-reached");
  assert.equal(longUnfiltered.answer.kind, "limit-reached");

  // The control source has an independent one-request allowance and cached repeat.
  assert.equal(byId(short, "control-repeat").answer.fromCache, true);
  assert.equal(byId(long, "control-repeat").answer.fromCache, true);
  assert.deepEqual(
    short.calls.map((call) => call.id),
    ["owner-ada-seed", "control-seed", "owner-bea-seed", "owner-ada-repeat"],
  );
  assert.deepEqual(
    long.calls.map((call) => call.id),
    [
      "owner-ada-seed",
      "control-seed",
      "owner-bea-seed",
      "owner-cyra-opportunity",
    ],
  );

  const alphaCalls = (run) =>
    run.calls.filter((call) => call.source === "alpha");
  const alphaRemaining = (run) => dailyLimits.alpha - alphaCalls(run).length;
  const controlRemaining = (run) =>
    dailyLimits.control -
    run.calls.filter((call) => call.source === "control").length;
  assert.equal(alphaRemaining(short), 0);
  assert.equal(alphaRemaining(long), 0);
  assert.equal(controlRemaining(short), 0);
  assert.equal(controlRemaining(long), 0);

  // The standalone budget replay agrees with actual disk-cache calls, hits,
  // named skips, and source-level remaining opportunities for both policies.
  assert.equal(experiment.baseline.totalCalls, short.calls.length);
  assert.equal(experiment.candidate.totalCalls, long.calls.length);
  assert.equal(
    experiment.baseline.totalCacheHits,
    short.records.filter((r) => r.answer.fromCache).length,
  );
  assert.equal(
    experiment.candidate.totalCacheHits,
    long.records.filter((r) => r.answer.fromCache).length,
  );
  assert.equal(
    experiment.baseline.totalLimitSkips,
    short.records.filter((r) => r.answer.kind === "limit-reached").length,
  );
  assert.equal(
    experiment.candidate.totalLimitSkips,
    long.records.filter((r) => r.answer.kind === "limit-reached").length,
  );
  assert.equal(
    experiment.baseline.sources.find((s) => s.source === "alpha").limitSkips,
    2,
  );
  assert.equal(
    experiment.candidate.sources.find((s) => s.source === "alpha").limitSkips,
    1,
  );
  assert.equal(
    experiment.baseline.firstUnavailable.id,
    "owner-cyra-opportunity",
  );
  assert.equal(experiment.candidate.firstUnavailable.id, "unfiltered-repeat");
  assert.equal(
    experiment.baseline.sources.find((s) => s.source === "control").limitSkips,
    0,
  );
  assert.equal(
    experiment.candidate.sources.find((s) => s.source === "control").limitSkips,
    0,
  );
  assert.equal(experiment.baseline.totalCacheHits, 1);
  assert.equal(experiment.candidate.totalCacheHits, 2);

  // Ada's request occurs at the exact expiry instant and is therefore a miss
  // for the short run, while the candidate still serves it from cache.
  assert.equal(shortAda.answer.fromCache, undefined);
  assert.equal(longAda.answer.fromCache, true);
  assert.equal(short.disk.version, 1);
  assert.equal(long.disk.version, 1);
});

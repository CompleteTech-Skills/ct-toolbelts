import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const SHARED_HASH = "a".repeat(64);
const UNRELATED_HASH = "b".repeat(64);
const SKILL_NAME = "release-audit";
const SHARED_REPO = "github.com/example-org/toolkit";
const SHARED_PATH = "skills/release-audit";
const UNRELATED_REPO = "github.com/other-org/different-tools";
const UNRELATED_PATH = "skills/release-audit";

const LISTINGS = {
  "site-alpha": {
    source: "site-alpha",
    name: SKILL_NAME,
    listingUrl: "https://alpha.example.test/skills/release-audit",
    repo: SHARED_REPO,
    path: SHARED_PATH,
    contentHash: SHARED_HASH,
    scores: [],
  },
  "site-beta": {
    source: "site-beta",
    name: SKILL_NAME,
    listingUrl: "https://beta.example.test/skills/release-audit",
    repo: SHARED_REPO,
    path: SHARED_PATH,
    contentHash: SHARED_HASH,
    scores: [],
  },
  "site-gamma": {
    source: "site-gamma",
    name: SKILL_NAME,
    listingUrl: "https://gamma.example.test/skills/release-audit",
    contentHash: SHARED_HASH,
    scores: [],
  },
  "site-delta": {
    source: "site-delta",
    name: SKILL_NAME,
    listingUrl: "https://delta.example.test/skills/release-audit",
    repo: UNRELATED_REPO,
    path: UNRELATED_PATH,
    contentHash: UNRELATED_HASH,
    scores: [],
  },
};

const ALL_SITES = ["site-alpha", "site-beta", "site-gamma", "site-delta"];

function completionGate() {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

async function runSubsetSearch(failures, arrivalOrder = ALL_SITES) {
  const gates = new Map(ALL_SITES.map((name) => [name, completionGate()]));
  const sources = ALL_SITES.map((name) => ({
    source: name,
    async search() {
      await gates.get(name).waiting;
      const failure = failures[name];
      if (failure) {
        return {
          ok: false,
          kind: failure.kind,
          message: failure.message,
        };
      }
      return {
        ok: true,
        results: [structuredClone(LISTINGS[name])],
        more: false,
      };
    },
  }));

  const pending = searchAllSources(
    sources,
    { text: SKILL_NAME },
    { timeLimitMs: 1_000 },
  );

  for (const name of arrivalOrder) {
    gates.get(name).release();
    await new Promise((resolve) => setImmediate(resolve));
  }

  return combineSearchResults(await pending);
}

function findGroupBySite(results, site) {
  const match = results.find((group) => group.foundOn.includes(site));
  assert.ok(match, `expected a merged group containing ${site}`);
  return match;
}

await test("merge attribution stays stable across site outage subsets and recovery", async (t) => {
  const baseline = await runSubsetSearch({});

  await t.test("full set merges matching origin and file evidence", () => {
    assert.deepEqual(baseline.skipped, []);
    assert.equal(baseline.results.length, 2);

    const shared = findGroupBySite(baseline.results, "site-alpha");
    const unrelated = findGroupBySite(baseline.results, "site-delta");

    assert.notEqual(shared.id, unrelated.id);
    assert.deepEqual(shared.origin, { repo: SHARED_REPO, path: SHARED_PATH });
    assert.deepEqual(shared.foundOn, ["site-alpha", "site-beta", "site-gamma"]);
    assert.deepEqual(resolveMergedSkillOrigin(shared), {
      status: "resolved",
      repo: SHARED_REPO,
      path: SHARED_PATH,
      foundOn: ["site-alpha", "site-beta", "site-gamma"],
    });

    assert.deepEqual(unrelated.origin, {
      repo: UNRELATED_REPO,
      path: UNRELATED_PATH,
    });
    assert.deepEqual(unrelated.foundOn, ["site-delta"]);
    assert.deepEqual(resolveMergedSkillOrigin(unrelated), {
      status: "resolved",
      repo: UNRELATED_REPO,
      path: UNRELATED_PATH,
      foundOn: ["site-delta"],
    });
  });

  await t.test(
    "dropping either repo-bearing site keeps attribution via the other",
    async () => {
      const withoutAlpha = await runSubsetSearch({
        "site-alpha": { kind: "offline", message: "alpha unavailable" },
      });
      assert.deepEqual(
        withoutAlpha.skipped.map((entry) => [entry.source, entry.reason]),
        [["site-alpha", "offline"]],
      );
      assert.equal(withoutAlpha.results.length, 2);

      const sharedNoAlpha = findGroupBySite(withoutAlpha.results, "site-beta");
      const unrelatedNoAlpha = findGroupBySite(
        withoutAlpha.results,
        "site-delta",
      );
      assert.notEqual(sharedNoAlpha.id, unrelatedNoAlpha.id);
      assert.deepEqual(sharedNoAlpha.origin, {
        repo: SHARED_REPO,
        path: SHARED_PATH,
      });
      assert.deepEqual(sharedNoAlpha.foundOn, ["site-beta", "site-gamma"]);
      assert.deepEqual(resolveMergedSkillOrigin(sharedNoAlpha), {
        status: "resolved",
        repo: SHARED_REPO,
        path: SHARED_PATH,
        foundOn: ["site-beta", "site-gamma"],
      });
      assert.deepEqual(unrelatedNoAlpha.foundOn, ["site-delta"]);

      const withoutBeta = await runSubsetSearch({
        "site-beta": { kind: "limit-reached", message: "beta rate limited" },
      });
      assert.deepEqual(
        withoutBeta.skipped.map((entry) => [entry.source, entry.reason]),
        [["site-beta", "limit-reached"]],
      );
      assert.equal(withoutBeta.results.length, 2);

      const sharedNoBeta = findGroupBySite(withoutBeta.results, "site-alpha");
      const unrelatedNoBeta = findGroupBySite(
        withoutBeta.results,
        "site-delta",
      );
      assert.notEqual(sharedNoBeta.id, unrelatedNoBeta.id);
      assert.deepEqual(sharedNoBeta.origin, {
        repo: SHARED_REPO,
        path: SHARED_PATH,
      });
      assert.deepEqual(sharedNoBeta.foundOn, ["site-alpha", "site-gamma"]);
      assert.deepEqual(resolveMergedSkillOrigin(sharedNoBeta), {
        status: "resolved",
        repo: SHARED_REPO,
        path: SHARED_PATH,
        foundOn: ["site-alpha", "site-gamma"],
      });
      assert.deepEqual(unrelatedNoBeta.foundOn, ["site-delta"]);
    },
  );

  await t.test(
    "dropping file-only or unrelated site updates only remaining site names",
    async () => {
      const withoutGamma = await runSubsetSearch({
        "site-gamma": { kind: "bad-response", message: "gamma bad response" },
      });
      assert.deepEqual(
        withoutGamma.skipped.map((entry) => [entry.source, entry.reason]),
        [["site-gamma", "bad-response"]],
      );
      assert.equal(withoutGamma.results.length, 2);

      const sharedNoGamma = findGroupBySite(withoutGamma.results, "site-alpha");
      const unrelatedNoGamma = findGroupBySite(
        withoutGamma.results,
        "site-delta",
      );
      assert.notEqual(sharedNoGamma.id, unrelatedNoGamma.id);
      assert.deepEqual(sharedNoGamma.origin, {
        repo: SHARED_REPO,
        path: SHARED_PATH,
      });
      assert.deepEqual(sharedNoGamma.foundOn, ["site-alpha", "site-beta"]);
      assert.deepEqual(unrelatedNoGamma.foundOn, ["site-delta"]);

      const withoutDelta = await runSubsetSearch({
        "site-delta": { kind: "offline", message: "delta unavailable" },
      });
      assert.deepEqual(
        withoutDelta.skipped.map((entry) => [entry.source, entry.reason]),
        [["site-delta", "offline"]],
      );
      assert.equal(withoutDelta.results.length, 1);

      const sharedNoDelta = withoutDelta.results[0];
      assert.deepEqual(sharedNoDelta.origin, {
        repo: SHARED_REPO,
        path: SHARED_PATH,
      });
      assert.deepEqual(sharedNoDelta.foundOn, [
        "site-alpha",
        "site-beta",
        "site-gamma",
      ]);
    },
  );

  await t.test(
    "losing all origin evidence does not invent repository details from name",
    async () => {
      const gammaAndDelta = await runSubsetSearch({
        "site-alpha": { kind: "offline", message: "alpha unavailable" },
        "site-beta": { kind: "offline", message: "beta unavailable" },
      });
      assert.deepEqual(
        gammaAndDelta.skipped.map((entry) => [entry.source, entry.reason]),
        [
          ["site-alpha", "offline"],
          ["site-beta", "offline"],
        ],
      );
      assert.equal(gammaAndDelta.results.length, 2);

      const gammaOnly = findGroupBySite(gammaAndDelta.results, "site-gamma");
      const deltaOnly = findGroupBySite(gammaAndDelta.results, "site-delta");
      assert.notEqual(gammaOnly.id, deltaOnly.id);
      assert.equal(gammaOnly.origin, null);
      assert.deepEqual(gammaOnly.foundOn, ["site-gamma"]);
      assert.deepEqual(resolveMergedSkillOrigin(gammaOnly), {
        status: "unresolved",
        reason: "no-original-repository",
        foundOn: ["site-gamma"],
      });
      assert.equal(gammaOnly.listings[0].repo, undefined);
      assert.equal(gammaOnly.listings[0].path, undefined);

      assert.deepEqual(deltaOnly.origin, {
        repo: UNRELATED_REPO,
        path: UNRELATED_PATH,
      });
      assert.deepEqual(deltaOnly.foundOn, ["site-delta"]);

      const onlyGamma = await runSubsetSearch({
        "site-alpha": { kind: "offline", message: "alpha unavailable" },
        "site-beta": { kind: "offline", message: "beta unavailable" },
        "site-delta": { kind: "offline", message: "delta unavailable" },
      });
      assert.equal(onlyGamma.results.length, 1);
      assert.equal(onlyGamma.results[0].origin, null);
      assert.deepEqual(onlyGamma.results[0].foundOn, ["site-gamma"]);
      assert.deepEqual(resolveMergedSkillOrigin(onlyGamma.results[0]), {
        status: "unresolved",
        reason: "no-original-repository",
        foundOn: ["site-gamma"],
      });
    },
  );

  await t.test(
    "recovering the full set in a different response order matches baseline",
    async () => {
      const recovered = await runSubsetSearch({}, [
        "site-delta",
        "site-gamma",
        "site-beta",
        "site-alpha",
      ]);

      assert.deepEqual(recovered, baseline);
      assert.deepEqual(recovered.skipped, []);
    },
  );
});

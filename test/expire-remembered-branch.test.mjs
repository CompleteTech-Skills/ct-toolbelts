import test from "node:test";
import assert from "node:assert/strict";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPOSITORY = "example-org/tool-repo";
const OLD_BRANCH = "main";
const NEW_BRANCH = "trunk";
const OLD_TIP = "a".repeat(40);
const NEW_TIP = "b".repeat(40);
const ANCESTOR = "c".repeat(40);
const TIP_MAX_AGE_MS = 5 * 60 * 1000;

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function createFixture({
  branch = OLD_BRANCH,
  tip = OLD_TIP,
  compare = () =>
    jsonResponse(200, {
      status: "ahead",
      ahead_by: 1,
      behind_by: 0,
      merge_base_commit: { sha: ANCESTOR },
    }),
  failRepoWith = null,
} = {}) {
  const calls = [];
  const state = { branch, tip, compare, failRepoWith };

  async function fetch(url, options) {
    const href = String(url);
    calls.push({ href, options });

    if (href === `${API}/repos/${REPOSITORY}`) {
      if (state.failRepoWith) return state.failRepoWith();
      return jsonResponse(200, {
        full_name: REPOSITORY,
        default_branch: state.branch,
      });
    }

    if (href.startsWith(`${API}/repos/${REPOSITORY}/branches/`)) {
      const requested = decodeURIComponent(
        href.slice(`${API}/repos/${REPOSITORY}/branches/`.length),
      );
      if (requested !== state.branch) return jsonResponse(404, {});
      return jsonResponse(200, { commit: { sha: state.tip } });
    }

    const comparePrefix = `${API}/repos/${REPOSITORY}/compare/`;
    if (href.startsWith(comparePrefix) && href.endsWith("?per_page=1")) {
      const [commit, comparedTip] = href
        .slice(comparePrefix.length, -"?per_page=1".length)
        .split("...");
      return state.compare(commit, comparedTip);
    }

    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  return { fetch, calls, state };
}

test("backward clock movement expires remembered tip even for the previously remembered commit", async () => {
  let now = 10_000;
  const fixture = createFixture({
    branch: OLD_BRANCH,
    tip: OLD_TIP,
    compare: (commit, tip) => {
      if (commit === OLD_TIP && tip === NEW_TIP) {
        return jsonResponse(200, {
          status: "diverged",
          ahead_by: 1,
          behind_by: 1,
          merge_base_commit: { sha: ANCESTOR },
        });
      }
      throw new Error(`Unexpected compare: ${commit}...${tip}`);
    },
  });

  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });

  // Warm the cache with OLD_TIP on OLD_BRANCH at t = 10_000.
  const warmed = await check(REPOSITORY, OLD_TIP);
  assert.deepEqual(warmed, {
    status: "member",
    branch: OLD_BRANCH,
    tip: OLD_TIP,
  });
  assert.equal(isTrustedCommit(warmed), true);
  assert.equal(fixture.calls.length, 2);

  // Move time backward and switch default branch to NEW_BRANCH at NEW_TIP.
  now = 5_000;
  fixture.state.branch = NEW_BRANCH;
  fixture.state.tip = NEW_TIP;

  const afterBackward = await check(REPOSITORY, OLD_TIP);
  assert.deepEqual(afterBackward, {
    status: "not-member",
    branch: NEW_BRANCH,
    tip: NEW_TIP,
  });
  assert.equal(isTrustedCommit(afterBackward), false);

  const repoLookups = fixture.calls.filter(
    ({ href }) => href === `${API}/repos/${REPOSITORY}`,
  );
  assert.equal(repoLookups.length, 3);
  assert.ok(
    fixture.calls.every(({ options }) => options.redirect === "manual"),
  );
});

test("unavailable refresh after backward clock yields unknown and later retry recovers", async () => {
  let now = 20_000;
  const fixture = createFixture({
    branch: OLD_BRANCH,
    tip: OLD_TIP,
    compare: (commit, tip) => {
      if (commit === ANCESTOR && tip === NEW_TIP) {
        return jsonResponse(200, {
          status: "ahead",
          ahead_by: 2,
          behind_by: 0,
          merge_base_commit: { sha: ANCESTOR },
        });
      }
      throw new Error(`Unexpected compare: ${commit}...${tip}`);
    },
  });

  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });

  assert.deepEqual(await check(REPOSITORY, OLD_TIP), {
    status: "member",
    branch: OLD_BRANCH,
    tip: OLD_TIP,
  });

  // Move clock backward while upstream is temporarily unavailable.
  now = 19_999;
  fixture.state.branch = NEW_BRANCH;
  fixture.state.tip = NEW_TIP;
  fixture.state.failRepoWith = async () => {
    throw new TypeError("offline");
  };

  const failedRefresh = await check(REPOSITORY, OLD_TIP);
  assert.deepEqual(failedRefresh, { status: "unknown", reason: "offline" });
  assert.equal(isTrustedCommit(failedRefresh), false);

  // Even if clock jumps back into the original window, the expired entry stays cleared.
  now = 20_500;
  fixture.state.failRepoWith = null;

  const recovered = await check(REPOSITORY, ANCESTOR);
  assert.deepEqual(recovered, {
    status: "member",
    branch: NEW_BRANCH,
    tip: NEW_TIP,
  });
  assert.equal(isTrustedCommit(recovered), true);

  const branchLookups = fixture.calls.filter(({ href }) =>
    href.includes("/branches/"),
  );
  assert.equal(branchLookups.length, 2);
});

test("non-finite clock values expire the remembered tip", async () => {
  let now = 1_000;
  const fixture = createFixture({ branch: OLD_BRANCH, tip: OLD_TIP });
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });

  assert.deepEqual(await check(REPOSITORY, OLD_TIP), {
    status: "member",
    branch: OLD_BRANCH,
    tip: OLD_TIP,
  });
  const afterWarm = fixture.calls.length;

  for (const badNow of [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    now = badNow;
    fixture.state.tip = OLD_TIP;
    assert.deepEqual(await check(REPOSITORY, OLD_TIP), {
      status: "member",
      branch: OLD_BRANCH,
      tip: OLD_TIP,
    });
  }

  // Each invalid clock reading forced a fresh repo + branch lookup.
  assert.equal(fixture.calls.length - afterWarm, 6);
});

test("ordinary within-window reuse and exact boundary still avoid redundant lookups", async () => {
  let now = 10_000;
  const fixture = createFixture({
    branch: OLD_BRANCH,
    tip: OLD_TIP,
    compare: (commit, tip) => {
      if (commit === ANCESTOR && tip === OLD_TIP) {
        return jsonResponse(200, {
          status: "ahead",
          ahead_by: 1,
          behind_by: 0,
          merge_base_commit: { sha: ANCESTOR },
        });
      }
      throw new Error(`Unexpected compare: ${commit}...${tip}`);
    },
  });

  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => now,
    tipMaxAgeMs: TIP_MAX_AGE_MS,
  });

  assert.deepEqual(await check(REPOSITORY, OLD_TIP), {
    status: "member",
    branch: OLD_BRANCH,
    tip: OLD_TIP,
  });
  assert.equal(fixture.calls.length, 2);

  // age === 0 reuses cached tip with no new requests.
  assert.deepEqual(await check(REPOSITORY, OLD_TIP), {
    status: "member",
    branch: OLD_BRANCH,
    tip: OLD_TIP,
  });
  assert.equal(fixture.calls.length, 2);

  // age === tipMaxAgeMs still reuses cached tip and only compares.
  now = 10_000 + TIP_MAX_AGE_MS;
  assert.deepEqual(await check(REPOSITORY, ANCESTOR), {
    status: "member",
    branch: OLD_BRANCH,
    tip: OLD_TIP,
  });
  assert.equal(fixture.calls.length, 3);

  // age === tipMaxAgeMs + 1 expires and refreshes.
  now = 10_000 + TIP_MAX_AGE_MS + 1;
  fixture.state.branch = NEW_BRANCH;
  fixture.state.tip = NEW_TIP;
  assert.deepEqual(await check(REPOSITORY, NEW_TIP), {
    status: "member",
    branch: NEW_BRANCH,
    tip: NEW_TIP,
  });
  assert.equal(fixture.calls.length, 5);
});

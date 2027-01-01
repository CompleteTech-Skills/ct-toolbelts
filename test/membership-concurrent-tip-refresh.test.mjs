import test from "node:test";
import assert from "node:assert/strict";
import { createMembershipCheck } from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPO = "example-org/concurrent-history";
const OTHER_REPO = "example-org/independent-history";
const BRANCH = "main";
const INITIAL_TIP = "a".repeat(40);
const OLDER_TIP = "b".repeat(40);
const NEWER_TIP = "c".repeat(40);
const OTHER_TIP = "d".repeat(40);
const OLD_PIN = "1".repeat(40);
const NEW_PIN = "2".repeat(40);
const NEXT_PIN = "3".repeat(40);
const AGE = 100;

function json(status, body) {
  return new Response(JSON.stringify(body), { status });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function repoBody(repository) {
  return { full_name: repository, default_branch: BRANCH };
}

function branchBody(tip) {
  return { commit: { sha: tip } };
}

function comparison(status, mergeBase, ahead = 1, behind = 0) {
  return json(200, {
    status,
    ahead_by: ahead,
    behind_by: behind,
    merge_base_commit: { sha: mergeBase },
  });
}

function compareUrl(repository, commit, tip) {
  return `${API}/repos/${repository}/compare/${commit}...${tip}?per_page=1`;
}

function assertSafeCalls(calls) {
  assert.ok(calls.every(({ options }) => options.redirect === "manual"));
  assert.ok(
    calls.every(
      ({ options }) =>
        !Object.keys(options.headers ?? {}).some(
          (key) => key.toLowerCase() === "authorization",
        ),
    ),
  );
}

test("late default branch refresh cannot replace newer evidence for its repository", async () => {
  let now = 1_000;
  let refreshCount = 0;
  const oldResponse = deferred();
  const calls = [];
  const fetch = async (url, options) => {
    const href = String(url);
    calls.push({ href, options });
    if (href === `${API}/repos/${REPO}`) return json(200, repoBody(REPO));
    if (href === `${API}/repos/${REPO}/branches/${BRANCH}`) {
      refreshCount += 1;
      if (refreshCount === 1) return json(200, branchBody(INITIAL_TIP));
      if (refreshCount === 2) return oldResponse.promise;
      return json(200, branchBody(NEWER_TIP));
    }
    if (href === `${API}/repos/${OTHER_REPO}`)
      return json(200, repoBody(OTHER_REPO));
    if (href === `${API}/repos/${OTHER_REPO}/branches/${BRANCH}`)
      return json(200, branchBody(OTHER_TIP));
    if (href === compareUrl(REPO, OLD_PIN, INITIAL_TIP))
      return comparison("behind", INITIAL_TIP, 0, 1);
    if (href === compareUrl(REPO, NEW_PIN, INITIAL_TIP))
      return comparison("behind", INITIAL_TIP, 0, 1);
    if (href === compareUrl(REPO, OLD_PIN, OLDER_TIP))
      return comparison("ahead", OLD_PIN);
    if (href === compareUrl(REPO, NEW_PIN, NEWER_TIP))
      return comparison("ahead", NEW_PIN);
    if (href === compareUrl(REPO, NEXT_PIN, NEWER_TIP))
      return comparison("ahead", NEXT_PIN);
    if (href === compareUrl(REPO, NEXT_PIN, OLDER_TIP))
      return comparison("behind", OLDER_TIP, 0, 1);
    if (href === compareUrl(OTHER_REPO, NEXT_PIN, OTHER_TIP))
      return comparison("ahead", NEXT_PIN);
    throw new Error(`Unexpected fixture URL: ${href}`);
  };
  const check = createMembershipCheck({
    fetch,
    now: () => now,
    tipMaxAgeMs: AGE,
  });

  assert.deepEqual(await check(REPO, INITIAL_TIP), {
    status: "member",
    branch: BRANCH,
    tip: INITIAL_TIP,
  });
  now += AGE + 1;

  const older = check(REPO, OLD_PIN);
  await Promise.resolve();
  const newer = await check(REPO, NEW_PIN);
  assert.deepEqual(newer, { status: "member", branch: BRANCH, tip: NEWER_TIP });

  now += AGE + 1;
  const other = await check(OTHER_REPO, NEXT_PIN);
  assert.deepEqual(other, { status: "member", branch: BRANCH, tip: OTHER_TIP });

  oldResponse.resolve(json(200, branchBody(OLDER_TIP)));
  const olderOutcome = await older;
  assert.deepEqual(olderOutcome, {
    status: "member",
    branch: BRANCH,
    tip: OLDER_TIP,
  });

  const refreshesBeforeNextCheck = calls.filter(
    ({ href }) => href === `${API}/repos/${REPO}/branches/${BRANCH}`,
  ).length;
  const next = await check(REPO, NEXT_PIN);
  assert.deepEqual(next, { status: "member", branch: BRANCH, tip: NEWER_TIP });
  assert.equal(
    calls.filter(
      ({ href }) => href === `${API}/repos/${REPO}/branches/${BRANCH}`,
    ).length,
    refreshesBeforeNextCheck + 1,
    "expired tip evidence must trigger a fresh branch request",
  );
  assert.ok(
    calls.some(({ href }) => href === compareUrl(REPO, NEXT_PIN, NEWER_TIP)),
  );
  assert.ok(
    !calls.some(({ href }) => href === compareUrl(REPO, NEXT_PIN, OLDER_TIP)),
  );
  assertSafeCalls(calls);
});

test("ordinary refresh completion keeps refreshed evidence and unavailable refresh stays unknown", async () => {
  let now = 5_000;
  let tip = INITIAL_TIP;
  let unavailable = false;
  const calls = [];
  const fetch = async (url, options) => {
    const href = String(url);
    calls.push({ href, options });
    if (href === `${API}/repos/${REPO}`) return json(200, repoBody(REPO));
    if (href === `${API}/repos/${REPO}/branches/${BRANCH}`) {
      if (unavailable) throw new TypeError("offline");
      return json(200, branchBody(tip));
    }
    if (href === compareUrl(REPO, OLD_PIN, INITIAL_TIP))
      return comparison("behind", INITIAL_TIP, 0, 1);
    if (href === compareUrl(REPO, OLD_PIN, NEWER_TIP))
      return comparison("ahead", OLD_PIN);
    if (href === compareUrl(REPO, NEXT_PIN, NEWER_TIP))
      return comparison("ahead", NEXT_PIN);
    throw new Error(`Unexpected fixture URL: ${href}`);
  };
  const check = createMembershipCheck({
    fetch,
    now: () => now,
    tipMaxAgeMs: AGE,
  });

  await check(REPO, OLD_PIN);
  now += AGE + 1;
  tip = NEWER_TIP;
  assert.deepEqual(await check(REPO, OLD_PIN), {
    status: "member",
    branch: BRANCH,
    tip: NEWER_TIP,
  });
  now += AGE + 1;
  unavailable = true;
  assert.deepEqual(await check(REPO, NEXT_PIN), {
    status: "unknown",
    reason: "offline",
  });
  unavailable = false;
  assert.deepEqual(await check(REPO, NEXT_PIN), {
    status: "member",
    branch: BRANCH,
    tip: NEWER_TIP,
  });
  assertSafeCalls(calls);
});

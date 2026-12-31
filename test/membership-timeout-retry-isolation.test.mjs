import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const PIN = "a".repeat(40);
const TIMEOUT = 50;

function repository(name, branch, tip) {
  const url = `https://api.github.com/repos/${name}`;
  return {
    name,
    branch,
    tip,
    url,
    branchUrl: `${url}/branches/${branch}`,
    compareUrl: `${url}/compare/${PIN}...${tip}?per_page=1`,
  };
}

const original = repository("example-org/history", "main", "b".repeat(40));
const refreshed = repository(original.name, original.branch, "c".repeat(40));
const other = repository("example-org/independent", "stable", "d".repeat(40));

function ahead() {
  return Response.json({
    status: "ahead",
    ahead_by: 1,
    behind_by: 0,
    merge_base_commit: { sha: PIN },
  });
}

function behind(tip) {
  return Response.json({
    status: "behind",
    ahead_by: 0,
    behind_by: 1,
    merge_base_commit: { sha: tip },
  });
}

function assertResult(result, expected) {
  assert.deepEqual(result, expected);
  assert.equal(isTrustedCommit(result), expected.status === "member");
}

for (const { late, retry } of [
  { late: "member", retry: "not-member" },
  { late: "not-member", retry: "member" },
  { late: "rejection", retry: "member" },
]) {
  test(`timeout stays unknown and retry stays ${retry} after late ${late}`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
    const delayed = Promise.withResolvers();
    t.after(() => delayed.resolve());
    const urls = [];
    const signals = [];
    let pending = false;
    let head = original;
    let firstComparison = true;

    const check = createMembershipCheck({
      now: () => Date.now(),
      timeoutMs: TIMEOUT,
      tipMaxAgeMs: 10 * TIMEOUT,
      async fetch(url, { signal }) {
        urls.push(url);
        signals.push(signal);
        for (const repo of [head, other]) {
          if (url === repo.url)
            return Response.json({
              full_name: repo.name,
              default_branch: repo.branch,
            });
          if (url === repo.branchUrl)
            return Response.json({ commit: { sha: repo.tip } });
        }
        if (url === other.compareUrl) return ahead();
        if (url === original.compareUrl && firstComparison) {
          firstComparison = false;
          pending = true;
          // The transport ignores abort and settles only after the retry.
          return delayed.promise.finally(() => {
            pending = false;
          });
        }
        if (url === original.compareUrl)
          return retry === "member" ? ahead() : behind(original.tip);
        if (url === refreshed.compareUrl) return behind(refreshed.tip);
        throw new Error(`Unexpected request ${url}`);
      },
    });

    let settled = false;
    const initial = check(original.name, PIN).finally(() => {
      settled = true;
    });
    // Drain discovery and branch reads without advancing the deadline.
    await setImmediate();
    assert.deepEqual(urls, [
      original.url,
      original.branchUrl,
      original.compareUrl,
    ]);
    assert.equal(pending, true);
    const slow = signals[2];
    t.mock.timers.tick(TIMEOUT - 1);
    await setImmediate();
    assert.equal(settled, false);
    assert.equal(slow.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(slow.aborted, true);
    const timedOut = await initial;
    const offline = { status: "unknown", reason: "offline" };
    assertResult(timedOut, offline);

    const independent = await check(other.name, PIN);
    const independentResult = {
      status: "member",
      branch: other.branch,
      tip: other.tip,
    };
    assertResult(independent, independentResult);
    assert.deepEqual(urls.slice(3), [
      other.url,
      other.branchUrl,
      other.compareUrl,
    ]);

    // A negative comparison triggers fresh discovery and a second comparison.
    if (retry === "not-member") head = refreshed;
    const refresh =
      retry === "not-member" ? [head.url, head.branchUrl, head.compareUrl] : [];
    const beforeRetry = urls.length;
    const retried = await check(original.name, PIN);
    const expected = { status: retry, branch: head.branch, tip: head.tip };
    assertResult(retried, expected);
    assert.deepEqual(urls.slice(beforeRetry), [
      original.compareUrl,
      ...refresh,
    ]);
    assert.equal(pending, true);

    const beforeLate = urls.length;
    if (late === "rejection") delayed.reject(new TypeError("late disconnect"));
    else delayed.resolve(late === "member" ? ahead() : behind(original.tip));
    await setImmediate();
    assert.equal(pending, false);
    assert.equal(urls.length, beforeLate);
    assertResult(timedOut, offline);
    assertResult(retried, expected);
    assertResult(independent, independentResult);

    assertResult(await check(original.name, PIN), expected);
    assert.deepEqual(urls.slice(beforeLate), [head.compareUrl, ...refresh]);
    // A leaked deadline would abort one of the completed requests.
    t.mock.timers.runAll();
    assert.deepEqual(
      signals.filter((signal) => signal.aborted),
      [slow],
    );
  });
}

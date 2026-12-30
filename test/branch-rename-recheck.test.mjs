import test from "node:test";
import assert from "node:assert/strict";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const primaryRepo = "example-org/primary-skills";
const otherRepo = "example-org/other-skills";

const oldTip = "1".repeat(40);
const newTip = "2".repeat(40);
const targetCommit = "3".repeat(40);
const mergeBase = "4".repeat(40);
const otherTip = "5".repeat(40);
const otherCommit = "6".repeat(40);

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function notMemberCompare(base = mergeBase) {
  return {
    status: "diverged",
    ahead_by: 1,
    behind_by: 2,
    merge_base_commit: { sha: base },
  };
}

function memberCompare(commit) {
  return {
    status: "ahead",
    ahead_by: 2,
    behind_by: 0,
    merge_base_commit: { sha: commit },
  };
}

test("negative-result refresh follows branch rename when target commit becomes the new tip", async () => {
  const calls = [];
  let repoReads = 0;

  const check = createMembershipCheck({
    now: () => 1_000,
    fetch: async (url, options) => {
      const value = String(url);
      calls.push({ url: value, options });

      if (value === `${API}/repos/${primaryRepo}`) {
        repoReads++;
        return jsonResponse(200, {
          full_name: primaryRepo,
          default_branch: repoReads === 1 ? "main" : "release/v2",
        });
      }
      if (value === `${API}/repos/${primaryRepo}/branches/main`) {
        return jsonResponse(200, { commit: { sha: oldTip } });
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/branches/${encodeURIComponent("release/v2")}`
      ) {
        return jsonResponse(200, { commit: { sha: targetCommit } });
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/compare/${targetCommit}...${oldTip}?per_page=1`
      ) {
        return jsonResponse(200, notMemberCompare());
      }
      throw new Error(`Unexpected URL: ${value}`);
    },
  });

  const result = await check(primaryRepo, targetCommit);
  assert.deepEqual(result, {
    status: "member",
    branch: "release/v2",
    tip: targetCommit,
  });
  assert.equal(isTrustedCommit(result), true);
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      `${API}/repos/${primaryRepo}`,
      `${API}/repos/${primaryRepo}/branches/main`,
      `${API}/repos/${primaryRepo}/compare/${targetCommit}...${oldTip}?per_page=1`,
      `${API}/repos/${primaryRepo}`,
      `${API}/repos/${primaryRepo}/branches/${encodeURIComponent("release/v2")}`,
    ],
  );
  assert.ok(calls.every(({ options }) => options.redirect === "manual"));
  assert.ok(
    calls.every(
      ({ options }) =>
        !Object.keys(options.headers ?? {}).some(
          (key) => key.toLowerCase() === "authorization",
        ),
    ),
  );
});

test("negative-result refresh re-compares ancestor against renamed default branch tip", async () => {
  const calls = [];
  let repoReads = 0;

  const check = createMembershipCheck({
    now: () => 2_000,
    fetch: async (url) => {
      const value = String(url);
      calls.push(value);

      if (value === `${API}/repos/${primaryRepo}`) {
        repoReads++;
        return jsonResponse(200, {
          full_name: primaryRepo,
          default_branch: repoReads === 1 ? "main" : "trunk/stable",
        });
      }
      if (value === `${API}/repos/${primaryRepo}/branches/main`) {
        return jsonResponse(200, { commit: { sha: oldTip } });
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/branches/${encodeURIComponent("trunk/stable")}`
      ) {
        return jsonResponse(200, { commit: { sha: newTip } });
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/compare/${targetCommit}...${oldTip}?per_page=1`
      ) {
        return jsonResponse(200, notMemberCompare());
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/compare/${targetCommit}...${newTip}?per_page=1`
      ) {
        return jsonResponse(200, memberCompare(targetCommit));
      }
      throw new Error(`Unexpected URL: ${value}`);
    },
  });

  const result = await check(primaryRepo, targetCommit);
  assert.deepEqual(result, {
    status: "member",
    branch: "trunk/stable",
    tip: newTip,
  });
  assert.equal(isTrustedCommit(result), true);
  assert.deepEqual(calls, [
    `${API}/repos/${primaryRepo}`,
    `${API}/repos/${primaryRepo}/branches/main`,
    `${API}/repos/${primaryRepo}/compare/${targetCommit}...${oldTip}?per_page=1`,
    `${API}/repos/${primaryRepo}`,
    `${API}/repos/${primaryRepo}/branches/${encodeURIComponent("trunk/stable")}`,
    `${API}/repos/${primaryRepo}/compare/${targetCommit}...${newTip}?per_page=1`,
  ]);
});

test("negative-result refresh returns matching renamed branch and tip when commit remains non-member", async () => {
  let repoReads = 0;
  const compareUrls = [];

  const check = createMembershipCheck({
    now: () => 3_000,
    fetch: async (url) => {
      const value = String(url);

      if (value === `${API}/repos/${primaryRepo}`) {
        repoReads++;
        return jsonResponse(200, {
          full_name: primaryRepo,
          default_branch: repoReads === 1 ? "main" : "release/next",
        });
      }
      if (value === `${API}/repos/${primaryRepo}/branches/main`) {
        return jsonResponse(200, { commit: { sha: oldTip } });
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/branches/${encodeURIComponent("release/next")}`
      ) {
        return jsonResponse(200, { commit: { sha: newTip } });
      }
      if (value.startsWith(`${API}/repos/${primaryRepo}/compare/`)) {
        compareUrls.push(value);
        return jsonResponse(200, notMemberCompare());
      }
      throw new Error(`Unexpected URL: ${value}`);
    },
  });

  const result = await check(primaryRepo, targetCommit);
  assert.deepEqual(result, {
    status: "not-member",
    branch: "release/next",
    tip: newTip,
  });
  assert.equal(isTrustedCommit(result), false);
  assert.deepEqual(compareUrls, [
    `${API}/repos/${primaryRepo}/compare/${targetCommit}...${oldTip}?per_page=1`,
    `${API}/repos/${primaryRepo}/compare/${targetCommit}...${newTip}?per_page=1`,
  ]);
});

test("unavailable replacement branch during refresh stays inconclusive and untrusted", async () => {
  const failureCases = [
    {
      name: "404 not-found",
      reply: () => jsonResponse(404, { message: "Branch not found" }),
      expected: { status: "unknown", reason: "not-found" },
    },
    {
      name: "429 rate-limited",
      reply: () => jsonResponse(429, {}, { "retry-after": "30" }),
      expected: { status: "unknown", reason: "rate-limited", retryAt: 34_000 },
    },
    {
      name: "network offline",
      reply: () => {
        throw new TypeError("offline");
      },
      expected: { status: "unknown", reason: "offline" },
    },
  ];

  for (const failure of failureCases) {
    let repoReads = 0;
    const calls = [];
    const check = createMembershipCheck({
      now: () => 4_000,
      fetch: async (url) => {
        const value = String(url);
        calls.push(value);

        if (value === `${API}/repos/${primaryRepo}`) {
          repoReads++;
          return jsonResponse(200, {
            full_name: primaryRepo,
            default_branch: repoReads === 1 ? "main" : "release/unavailable",
          });
        }
        if (value === `${API}/repos/${primaryRepo}/branches/main`) {
          return jsonResponse(200, { commit: { sha: oldTip } });
        }
        if (
          value ===
          `${API}/repos/${primaryRepo}/branches/${encodeURIComponent("release/unavailable")}`
        ) {
          return failure.reply();
        }
        if (
          value ===
          `${API}/repos/${primaryRepo}/compare/${targetCommit}...${oldTip}?per_page=1`
        ) {
          return jsonResponse(200, notMemberCompare());
        }
        throw new Error(`Unexpected URL (${failure.name}): ${value}`);
      },
    });

    const result = await check(primaryRepo, targetCommit);
    assert.deepEqual(result, failure.expected, failure.name);
    assert.equal(isTrustedCommit(result), false, failure.name);
    assert.equal(calls.length, 5, failure.name);
  }
});

test("branch rename refresh updates cached tip for that repo without affecting a second repository", async () => {
  const calls = [];
  let primaryRepoReads = 0;
  let otherRepoReads = 0;
  const followUpCommit = "7".repeat(40);

  const check = createMembershipCheck({
    now: () => 5_000,
    fetch: async (url) => {
      const value = String(url);
      calls.push(value);

      if (value === `${API}/repos/${primaryRepo}`) {
        primaryRepoReads++;
        return jsonResponse(200, {
          full_name: primaryRepo,
          default_branch: primaryRepoReads === 1 ? "main" : "release/v3",
        });
      }
      if (value === `${API}/repos/${primaryRepo}/branches/main`) {
        return jsonResponse(200, { commit: { sha: oldTip } });
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/branches/${encodeURIComponent("release/v3")}`
      ) {
        return jsonResponse(200, { commit: { sha: newTip } });
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/compare/${targetCommit}...${oldTip}?per_page=1`
      ) {
        return jsonResponse(200, notMemberCompare());
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/compare/${targetCommit}...${newTip}?per_page=1`
      ) {
        return jsonResponse(200, memberCompare(targetCommit));
      }
      if (
        value ===
        `${API}/repos/${primaryRepo}/compare/${followUpCommit}...${newTip}?per_page=1`
      ) {
        return jsonResponse(200, memberCompare(followUpCommit));
      }

      if (value === `${API}/repos/${otherRepo}`) {
        otherRepoReads++;
        return jsonResponse(200, {
          full_name: otherRepo,
          default_branch: "main",
        });
      }
      if (value === `${API}/repos/${otherRepo}/branches/main`) {
        return jsonResponse(200, { commit: { sha: otherTip } });
      }
      if (
        value ===
        `${API}/repos/${otherRepo}/compare/${otherCommit}...${otherTip}?per_page=1`
      ) {
        return jsonResponse(200, memberCompare(otherCommit));
      }

      throw new Error(`Unexpected URL: ${value}`);
    },
  });

  // Prime both repositories.
  assert.deepEqual(await check(otherRepo, otherTip), {
    status: "member",
    branch: "main",
    tip: otherTip,
  });
  assert.deepEqual(await check(primaryRepo, oldTip), {
    status: "member",
    branch: "main",
    tip: oldTip,
  });

  // Trigger rename refresh on primary repository.
  const renamedResult = await check(primaryRepo, targetCommit);
  assert.deepEqual(renamedResult, {
    status: "member",
    branch: "release/v3",
    tip: newTip,
  });

  // Subsequent check on primary uses refreshed tip directly.
  const callsBeforeFollowUp = calls.length;
  const followUpResult = await check(primaryRepo, followUpCommit);
  assert.deepEqual(followUpResult, {
    status: "member",
    branch: "release/v3",
    tip: newTip,
  });
  assert.deepEqual(calls.slice(callsBeforeFollowUp), [
    `${API}/repos/${primaryRepo}/compare/${followUpCommit}...${newTip}?per_page=1`,
  ]);

  // Second repository remains unaffected and keeps using its cached branch and tip.
  const callsBeforeOther = calls.length;
  const otherResult = await check(otherRepo, otherCommit);
  assert.deepEqual(otherResult, {
    status: "member",
    branch: "main",
    tip: otherTip,
  });
  assert.deepEqual(calls.slice(callsBeforeOther), [
    `${API}/repos/${otherRepo}/compare/${otherCommit}...${otherTip}?per_page=1`,
  ]);
  assert.equal(primaryRepoReads, 2);
  assert.equal(otherRepoReads, 1);
});

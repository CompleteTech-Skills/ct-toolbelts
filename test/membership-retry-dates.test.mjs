import test from "node:test";
import assert from "node:assert/strict";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const NOW = Date.parse("Tue, 14 Nov 2023 22:13:20 GMT");
const REPO_A = "org-a/project";
const REPO_B = "org-b/project";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIP_A = "1".repeat(40);
const TIP_B = "2".repeat(40);

function repoUrl(repository) {
  return `${API}/repos/${repository}`;
}

function branchUrl(repository) {
  return `${API}/repos/${repository}/branches/main`;
}

function compareUrl(repository, commit, tip) {
  return `${API}/repos/${repository}/compare/${commit}...${tip}?per_page=1`;
}

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function memberResponse(commit) {
  return jsonResponse(200, {
    status: "ahead",
    ahead_by: 1,
    behind_by: 0,
    merge_base_commit: { sha: commit },
  });
}

function repositoryResponse() {
  return jsonResponse(200, {
    full_name: REPO_A,
    default_branch: "main",
  });
}

function branchResponse(tip) {
  return jsonResponse(200, { commit: { sha: tip } });
}

const scenarios = [
  {
    name: "repository lookup delay seconds",
    stage: "repository",
    limited: () => jsonResponse(429, {}, { "retry-after": "30" }),
    retryAt: NOW + 30_000,
  },
  {
    name: "branch lookup HTTP date",
    stage: "branch",
    limited: () =>
      jsonResponse(403, {}, { "retry-after": "Tue, 14 Nov 2023 22:14:05 GMT" }),
    retryAt: Date.parse("Tue, 14 Nov 2023 22:14:05 GMT"),
  },
  {
    name: "comparison reset timestamp",
    stage: "comparison",
    limited: () =>
      jsonResponse(
        403,
        {},
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1700000100",
        },
      ),
    retryAt: 1_700_000_100_000,
  },
  {
    name: "comparison without timing information",
    stage: "comparison",
    limited: () => jsonResponse(429, {}),
    retryAt: undefined,
  },
];

for (const scenario of scenarios) {
  test(`request budget exhaustion at ${scenario.name} is unavailable and recoverable`, async () => {
    const queues = new Map();
    const calls = [];
    function enqueue(url, ...responses) {
      const queue = queues.get(url) ?? [];
      queue.push(...responses);
      queues.set(url, queue);
    }
    async function fetch(url) {
      const key = String(url);
      calls.push(key);
      const response = queues.get(key)?.shift();
      assert.ok(response, `Unexpected or exhausted fixture request: ${key}`);
      return response;
    }

    const repoA = repoUrl(REPO_A);
    const branchA = branchUrl(REPO_A);
    const compareA = compareUrl(REPO_A, COMMIT_A, TIP_A);
    const repoB = repoUrl(REPO_B);
    const branchB = branchUrl(REPO_B);
    const compareB = compareUrl(REPO_B, COMMIT_B, TIP_B);

    if (scenario.stage === "repository") {
      enqueue(repoA, scenario.limited());
    } else {
      enqueue(repoA, repositoryResponse());
      if (scenario.stage === "branch") {
        enqueue(branchA, scenario.limited());
      } else {
        enqueue(branchA, branchResponse(TIP_A));
        enqueue(compareA, scenario.limited());
      }
    }

    enqueue(
      repoB,
      jsonResponse(200, { full_name: REPO_B, default_branch: "main" }),
    );
    enqueue(branchB, branchResponse(TIP_B));
    enqueue(compareB, memberResponse(COMMIT_B));

    const check = createMembershipCheck({ fetch, now: () => NOW });
    const unavailable = await check(REPO_A, COMMIT_A);
    assert.deepEqual(
      unavailable,
      scenario.retryAt === undefined
        ? { status: "unknown", reason: "rate-limited" }
        : {
            status: "unknown",
            reason: "rate-limited",
            retryAt: scenario.retryAt,
          },
    );
    assert.equal(isTrustedCommit(unavailable), false);

    const independent = await check(REPO_B, COMMIT_B);
    assert.deepEqual(independent, {
      status: "member",
      branch: "main",
      tip: TIP_B,
    });
    assert.equal(isTrustedCommit(independent), true);

    if (scenario.stage === "repository") {
      enqueue(repoA, repositoryResponse());
      enqueue(branchA, branchResponse(TIP_A));
      enqueue(compareA, memberResponse(COMMIT_A));
    } else if (scenario.stage === "branch") {
      enqueue(repoA, repositoryResponse());
      enqueue(branchA, branchResponse(TIP_A));
      enqueue(compareA, memberResponse(COMMIT_A));
    } else {
      enqueue(compareA, memberResponse(COMMIT_A));
    }

    const recovered = await check(REPO_A, COMMIT_A);
    assert.deepEqual(recovered, {
      status: "member",
      branch: "main",
      tip: TIP_A,
    });
    assert.equal(isTrustedCommit(recovered), true);
    assert.deepEqual(
      calls.filter((url) => url.startsWith(`${API}/repos/${REPO_B}`)),
      [repoB, branchB, compareB],
    );
    assert.deepEqual(
      [...queues.values()].map((queue) => queue.length),
      [0, 0, 0, 0, 0, 0],
    );
  });
}

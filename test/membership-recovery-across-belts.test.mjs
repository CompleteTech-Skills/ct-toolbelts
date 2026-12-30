import test from "node:test";
import assert from "node:assert/strict";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";

const API = "https://api.github.com";
const REPO_A = "org-a/skills";
const REPO_B = "org-b/skills";
const BRANCH_A = "main";
const BRANCH_B = "trunk";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIP_A = "1".repeat(40);
const TIP_B = "2".repeat(40);
const MERGE_BASE = "3".repeat(40);

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function repoUrl(repository) {
  return `${API}/repos/${repository}`;
}

function branchUrl(repository, branch) {
  return `${API}/repos/${repository}/branches/${encodeURIComponent(branch)}`;
}

function compareUrl(repository, commit, tip) {
  return `${API}/repos/${repository}/compare/${commit}...${tip}?per_page=1`;
}

function createQueuedFetch(initialEntries = []) {
  const queues = new Map();
  const calls = [];

  function enqueue(url, ...entries) {
    const queue = queues.get(url) ?? [];
    queue.push(...entries);
    queues.set(url, queue);
  }

  for (const [url, ...entries] of initialEntries) {
    enqueue(url, ...entries);
  }

  async function fetch(url, options = {}) {
    const key = String(url);
    assert.equal(options.redirect, "manual");
    assert.equal(
      Object.keys(options.headers ?? {}).some(
        (header) => header.toLowerCase() === "authorization",
      ),
      false,
    );
    calls.push(key);
    const queue = queues.get(key);
    if (!queue || queue.length === 0) {
      throw new Error(`Unexpected or exhausted synthetic request: ${key}`);
    }
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  }

  function count(url) {
    return calls.filter((entry) => entry === url).length;
  }

  function assertDrained() {
    for (const [url, queue] of queues) {
      assert.equal(queue.length, 0, `Unconsumed responses left for ${url}`);
    }
  }

  return { fetch, calls, enqueue, count, assertDrained };
}

test("long-lived checker recovers a shared unknown group to member across overlapping belts", async () => {
  const now = () => 1_000;
  const repoA = repoUrl(REPO_A);
  const branchA = branchUrl(REPO_A, BRANCH_A);
  const compareA = compareUrl(REPO_A, COMMIT_A, TIP_A);
  const repoB = repoUrl(REPO_B);
  const branchB = branchUrl(REPO_B, BRANCH_B);
  const compareB = compareUrl(REPO_B, COMMIT_B, TIP_B);

  const synthetic = createQueuedFetch([
    [
      repoA,
      () => jsonResponse(200, { full_name: REPO_A, default_branch: BRANCH_A }),
    ],
    [branchA, () => jsonResponse(200, { commit: { sha: TIP_A } })],
    [compareA, () => jsonResponse(429, {}, { "retry-after": "30" })],
    [
      repoB,
      () => jsonResponse(200, { full_name: REPO_B, default_branch: BRANCH_B }),
    ],
    [branchB, () => jsonResponse(200, { commit: { sha: TIP_B } })],
    [
      compareB,
      () =>
        jsonResponse(200, {
          status: "ahead",
          ahead_by: 1,
          behind_by: 0,
          merge_base_commit: { sha: COMMIT_B },
        }),
    ],
  ]);

  const check = createMembershipCheck({ fetch: synthetic.fetch, now });

  const firstBelt = [
    skill("alpha", REPO_A, "skills/alpha", COMMIT_A),
    skill("other", REPO_B, "skills/other", COMMIT_B),
    skill(
      "beta",
      "github.com/Org-A/Skills",
      "skills/beta",
      COMMIT_A.toUpperCase(),
    ),
  ];

  const firstReport = await collectBeltCommitEvidence(firstBelt, check);

  assert.equal(firstReport.status, "unknown");
  assert.equal(firstReport.checkedGroups, 2);
  assert.equal(firstReport.memberCount, 1);
  assert.equal(firstReport.notMemberCount, 0);
  assert.equal(firstReport.unknownCount, 2);
  assert.deepEqual(firstReport.groups, [
    {
      repository: REPO_A,
      commit: COMMIT_A,
      membership: {
        status: "unknown",
        reason: "rate-limited",
        retryAt: 31_000,
      },
      skillCount: 2,
    },
    {
      repository: REPO_B,
      commit: COMMIT_B,
      membership: { status: "member", branch: BRANCH_B, tip: TIP_B },
      skillCount: 1,
    },
  ]);
  for (const name of ["alpha", "beta"]) {
    const entry = firstReport.skills.find((item) => item.name === name);
    assert.deepEqual(entry.membership, {
      status: "unknown",
      reason: "rate-limited",
      retryAt: 31_000,
    });
    assert.equal(isTrustedCommit(entry.membership), false);
  }
  const firstOther = firstReport.skills.find((item) => item.name === "other");
  assert.equal(isTrustedCommit(firstOther.membership), true);
  assert.deepEqual(synthetic.calls, [
    repoA,
    branchA,
    compareA,
    repoB,
    branchB,
    compareB,
  ]);

  const callsAfterFirst = synthetic.calls.length;

  synthetic.enqueue(compareA, () =>
    jsonResponse(200, {
      status: "ahead",
      ahead_by: 2,
      behind_by: 0,
      merge_base_commit: { sha: COMMIT_A },
    }),
  );
  synthetic.enqueue(compareB, () =>
    jsonResponse(200, {
      status: "ahead",
      ahead_by: 1,
      behind_by: 0,
      merge_base_commit: { sha: COMMIT_B },
    }),
  );

  const secondBelt = [
    skill("alpha", REPO_A, "skills/alpha", COMMIT_A),
    skill("beta", "github.com/Org-A/Skills", "skills/beta", COMMIT_A),
    skill("gamma", REPO_A, "skills/gamma", COMMIT_A.toUpperCase()),
    skill("other", REPO_B, "skills/other", COMMIT_B),
  ];

  const secondReport = await collectBeltCommitEvidence(secondBelt, check);

  assert.equal(secondReport.status, "all-members");
  assert.equal(secondReport.checkedGroups, 2);
  assert.equal(secondReport.memberCount, 4);
  assert.equal(secondReport.notMemberCount, 0);
  assert.equal(secondReport.unknownCount, 0);
  for (const name of ["alpha", "beta", "gamma"]) {
    const entry = secondReport.skills.find((item) => item.name === name);
    assert.deepEqual(entry.membership, {
      status: "member",
      branch: BRANCH_A,
      tip: TIP_A,
    });
    assert.equal(isTrustedCommit(entry.membership), true);
  }
  assert.deepEqual(secondReport.groups, [
    {
      repository: REPO_A,
      commit: COMMIT_A,
      membership: { status: "member", branch: BRANCH_A, tip: TIP_A },
      skillCount: 3,
    },
    {
      repository: REPO_B,
      commit: COMMIT_B,
      membership: { status: "member", branch: BRANCH_B, tip: TIP_B },
      skillCount: 1,
    },
  ]);

  // Earlier report remains untouched with the original unknown evidence.
  assert.equal(firstReport.status, "unknown");
  assert.equal(firstReport.unknownCount, 2);
  assert.deepEqual(firstReport.groups[0].membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt: 31_000,
  });
  for (const name of ["alpha", "beta"]) {
    const entry = firstReport.skills.find((item) => item.name === name);
    assert.deepEqual(entry.membership, {
      status: "unknown",
      reason: "rate-limited",
      retryAt: 31_000,
    });
  }

  // Exact request counts: tips remain remembered without expiry.
  assert.equal(synthetic.calls.length - callsAfterFirst, 2);
  assert.deepEqual(synthetic.calls.slice(callsAfterFirst), [
    compareA,
    compareB,
  ]);
  assert.equal(synthetic.count(repoA), 1);
  assert.equal(synthetic.count(branchA), 1);
  assert.equal(synthetic.count(compareA), 2);
  assert.equal(synthetic.count(repoB), 1);
  assert.equal(synthetic.count(branchB), 1);
  assert.equal(synthetic.count(compareB), 2);
  synthetic.assertDrained();
});

test("long-lived checker recovers a shared unknown group to not-member with tip refresh", async () => {
  const now = () => 1_000;
  const repoA = repoUrl(REPO_A);
  const branchA = branchUrl(REPO_A, BRANCH_A);
  const compareA = compareUrl(REPO_A, COMMIT_A, TIP_A);
  const repoB = repoUrl(REPO_B);
  const branchB = branchUrl(REPO_B, BRANCH_B);
  const compareB = compareUrl(REPO_B, COMMIT_B, TIP_B);

  const synthetic = createQueuedFetch([
    [
      repoA,
      () => jsonResponse(200, { full_name: REPO_A, default_branch: BRANCH_A }),
    ],
    [branchA, () => jsonResponse(200, { commit: { sha: TIP_A } })],
    [compareA, new TypeError("network down")],
    [
      repoB,
      () => jsonResponse(200, { full_name: REPO_B, default_branch: BRANCH_B }),
    ],
    [branchB, () => jsonResponse(200, { commit: { sha: TIP_B } })],
    [
      compareB,
      () =>
        jsonResponse(200, {
          status: "ahead",
          ahead_by: 1,
          behind_by: 0,
          merge_base_commit: { sha: COMMIT_B },
        }),
    ],
  ]);

  const check = createMembershipCheck({ fetch: synthetic.fetch, now });

  const firstBelt = [
    skill("one", REPO_A, "skills/one", COMMIT_A),
    skill("two", "github.com/org-a/skills", "skills/two", COMMIT_A),
    skill("other", REPO_B, "skills/other", COMMIT_B),
  ];

  const firstReport = await collectBeltCommitEvidence(firstBelt, check);

  assert.equal(firstReport.status, "unknown");
  assert.equal(firstReport.checkedGroups, 2);
  assert.equal(firstReport.memberCount, 1);
  assert.equal(firstReport.notMemberCount, 0);
  assert.equal(firstReport.unknownCount, 2);
  for (const name of ["one", "two"]) {
    const entry = firstReport.skills.find((item) => item.name === name);
    assert.deepEqual(entry.membership, {
      status: "unknown",
      reason: "offline",
    });
    assert.equal(isTrustedCommit(entry.membership), false);
  }
  const callsAfterFirst = synthetic.calls.length;
  assert.equal(callsAfterFirst, 6);

  const diverged = () =>
    jsonResponse(200, {
      status: "diverged",
      ahead_by: 1,
      behind_by: 1,
      merge_base_commit: { sha: MERGE_BASE },
    });

  synthetic.enqueue(compareA, diverged, diverged);
  synthetic.enqueue(repoA, () =>
    jsonResponse(200, { full_name: REPO_A, default_branch: BRANCH_A }),
  );
  synthetic.enqueue(branchA, () =>
    jsonResponse(200, { commit: { sha: TIP_A } }),
  );
  synthetic.enqueue(compareB, () =>
    jsonResponse(200, {
      status: "ahead",
      ahead_by: 1,
      behind_by: 0,
      merge_base_commit: { sha: COMMIT_B },
    }),
  );

  const secondBelt = [
    skill("one", REPO_A, "skills/one", COMMIT_A),
    skill("two", REPO_A, "skills/two", COMMIT_A),
    skill("three", "GITHUB.COM/Org-A/Skills", "skills/three", COMMIT_A),
    skill("other", REPO_B, "skills/other", COMMIT_B),
  ];

  const secondReport = await collectBeltCommitEvidence(secondBelt, check);

  assert.equal(secondReport.status, "has-not-member");
  assert.equal(secondReport.checkedGroups, 2);
  assert.equal(secondReport.memberCount, 1);
  assert.equal(secondReport.notMemberCount, 3);
  assert.equal(secondReport.unknownCount, 0);
  for (const name of ["one", "two", "three"]) {
    const entry = secondReport.skills.find((item) => item.name === name);
    assert.deepEqual(entry.membership, {
      status: "not-member",
      branch: BRANCH_A,
      tip: TIP_A,
    });
    assert.equal(isTrustedCommit(entry.membership), false);
  }
  assert.equal(
    isTrustedCommit(
      secondReport.skills.find((item) => item.name === "other").membership,
    ),
    true,
  );

  // Earlier report keeps its unknown result for the shared revision.
  assert.equal(firstReport.status, "unknown");
  assert.equal(firstReport.notMemberCount, 0);
  assert.equal(firstReport.unknownCount, 2);
  assert.deepEqual(firstReport.groups[0].membership, {
    status: "unknown",
    reason: "offline",
  });

  // Negative result refreshes the remembered tip once and re-compares.
  assert.deepEqual(synthetic.calls.slice(callsAfterFirst), [
    compareA,
    repoA,
    branchA,
    compareA,
    compareB,
  ]);
  assert.equal(synthetic.count(repoA), 2);
  assert.equal(synthetic.count(branchA), 2);
  assert.equal(synthetic.count(compareA), 3);
  assert.equal(synthetic.count(repoB), 1);
  assert.equal(synthetic.count(branchB), 1);
  assert.equal(synthetic.count(compareB), 2);
  synthetic.assertDrained();
});

test("definite nonmember on the second repository leaves the earlier unknown visible", async () => {
  const now = () => 1_000;
  const repoA = repoUrl(REPO_A);
  const branchA = branchUrl(REPO_A, BRANCH_A);
  const compareA = compareUrl(REPO_A, COMMIT_A, TIP_A);
  const repoB = repoUrl(REPO_B);
  const branchB = branchUrl(REPO_B, BRANCH_B);
  const compareB = compareUrl(REPO_B, COMMIT_B, TIP_B);

  const behind = () =>
    jsonResponse(200, {
      status: "behind",
      ahead_by: 0,
      behind_by: 1,
      merge_base_commit: { sha: TIP_B },
    });

  const synthetic = createQueuedFetch([
    [
      repoA,
      () => jsonResponse(200, { full_name: REPO_A, default_branch: BRANCH_A }),
    ],
    [branchA, () => jsonResponse(200, { commit: { sha: TIP_A } })],
    [compareA, () => jsonResponse(503, {})],
    [
      repoB,
      () => jsonResponse(200, { full_name: REPO_B, default_branch: BRANCH_B }),
      () => jsonResponse(200, { full_name: REPO_B, default_branch: BRANCH_B }),
    ],
    [
      branchB,
      () => jsonResponse(200, { commit: { sha: TIP_B } }),
      () => jsonResponse(200, { commit: { sha: TIP_B } }),
    ],
    [compareB, behind, behind],
  ]);

  const check = createMembershipCheck({ fetch: synthetic.fetch, now });

  const firstReport = await collectBeltCommitEvidence(
    [
      skill("alpha", REPO_A, "skills/alpha", COMMIT_A),
      skill("beta", REPO_A, "skills/beta", COMMIT_A),
      skill("other", REPO_B, "skills/other", COMMIT_B),
    ],
    check,
  );

  assert.equal(firstReport.status, "has-not-member");
  assert.equal(firstReport.checkedGroups, 2);
  assert.equal(firstReport.memberCount, 0);
  assert.equal(firstReport.notMemberCount, 1);
  assert.equal(firstReport.unknownCount, 2);
  assert.deepEqual(firstReport.groups[0].membership, {
    status: "unknown",
    reason: "invalid-response",
  });
  assert.deepEqual(firstReport.groups[1].membership, {
    status: "not-member",
    branch: BRANCH_B,
    tip: TIP_B,
  });

  const callsAfterFirst = synthetic.calls.length;
  assert.equal(callsAfterFirst, 9);

  synthetic.enqueue(compareA, () =>
    jsonResponse(200, {
      status: "ahead",
      ahead_by: 1,
      behind_by: 0,
      merge_base_commit: { sha: COMMIT_A },
    }),
  );
  synthetic.enqueue(repoB, () =>
    jsonResponse(200, { full_name: REPO_B, default_branch: BRANCH_B }),
  );
  synthetic.enqueue(branchB, () =>
    jsonResponse(200, { commit: { sha: TIP_B } }),
  );
  synthetic.enqueue(compareB, behind, behind);

  const secondReport = await collectBeltCommitEvidence(
    [
      skill("alpha", REPO_A, "skills/alpha", COMMIT_A),
      skill("beta", REPO_A, "skills/beta", COMMIT_A),
      skill("other", REPO_B, "skills/other", COMMIT_B),
    ],
    check,
  );

  assert.equal(secondReport.status, "has-not-member");
  assert.equal(secondReport.checkedGroups, 2);
  assert.equal(secondReport.memberCount, 2);
  assert.equal(secondReport.notMemberCount, 1);
  assert.equal(secondReport.unknownCount, 0);
  assert.deepEqual(secondReport.groups[0].membership, {
    status: "member",
    branch: BRANCH_A,
    tip: TIP_A,
  });
  assert.deepEqual(secondReport.groups[1].membership, {
    status: "not-member",
    branch: BRANCH_B,
    tip: TIP_B,
  });

  // First report still exposes the earlier unknown alongside the nonmember.
  assert.equal(firstReport.unknownCount, 2);
  assert.deepEqual(firstReport.groups[0].membership, {
    status: "unknown",
    reason: "invalid-response",
  });

  assert.deepEqual(synthetic.calls.slice(callsAfterFirst), [
    compareA,
    compareB,
    repoB,
    branchB,
    compareB,
  ]);
  assert.equal(synthetic.count(repoA), 1);
  assert.equal(synthetic.count(branchA), 1);
  assert.equal(synthetic.count(compareA), 2);
  assert.equal(synthetic.count(repoB), 3);
  assert.equal(synthetic.count(branchB), 3);
  assert.equal(synthetic.count(compareB), 4);
  synthetic.assertDrained();
});

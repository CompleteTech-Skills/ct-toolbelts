import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";
import { summarizeMembershipBranchEvidence } from "../packages/core/src/membership-branch-evidence-summary.ts";
import { summarizeMembershipFolderCoverage } from "../packages/core/src/membership-folder-coverage.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";
import {
  explainUnresolvedMembership,
  formatUnresolvedMembershipReport,
} from "../packages/core/src/membership-unresolved-reasons.ts";

const API = "https://api.github.com";
const REPO_PRIMARY = "example-org/primary";
const REPO_SECONDARY = "other-org/secondary";
const SHARED_COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const TIP_1 = "1".repeat(40);
const TIP_2 = "2".repeat(40);
const SECONDARY_TIP = "9".repeat(40);
const BASE_TIME = 1_700_000_000_000;
const RETRY_DELAY_SECONDS = 60;
const RETRY_AT = BASE_TIME + RETRY_DELAY_SECONDS * 1000;

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

const ITEMS = [
  skill("shared-one", REPO_PRIMARY, "skills/shared-one", SHARED_COMMIT),
  skill(
    "shared-two",
    REPO_PRIMARY,
    "skills/shared-two",
    SHARED_COMMIT.toUpperCase(),
  ),
  skill("other-pin", REPO_PRIMARY, "skills/other", OTHER_COMMIT),
  skill("secondary-mirror", REPO_SECONDARY, "skills/mirror", SHARED_COMMIT),
];

const UNIQUE_GROUPS = [
  { repository: REPO_PRIMARY, commit: SHARED_COMMIT },
  { repository: REPO_PRIMARY, commit: OTHER_COMMIT },
  { repository: REPO_SECONDARY, commit: SHARED_COMMIT },
];

function createFixtureFetch(repos) {
  const calls = [];

  async function fetch(url, options = {}) {
    const href = String(url);
    calls.push(href);
    assert.equal(options.redirect, "manual");
    assert.equal(
      Object.keys(options.headers ?? {}).some(
        (key) => key.toLowerCase() === "authorization",
      ),
      false,
    );

    const repoMatch = new RegExp(`^${API}/repos/([^/]+/[^/]+)$`).exec(href);
    if (repoMatch) {
      const repo = repos.get(repoMatch[1]);
      if (!repo) return jsonResponse(404, { message: "Not Found" });
      if (repo.repoError) return repo.repoError();
      return jsonResponse(200, {
        full_name: repoMatch[1],
        default_branch: repo.branch,
      });
    }

    const branchMatch = new RegExp(
      `^${API}/repos/([^/]+/[^/]+)/branches/([^/?]+)$`,
    ).exec(href);
    if (branchMatch) {
      const repo = repos.get(branchMatch[1]);
      const branch = decodeURIComponent(branchMatch[2]);
      if (!repo || branch !== repo.branch) {
        return jsonResponse(404, { message: "Not Found" });
      }
      if (repo.branchError) return repo.branchError();
      return jsonResponse(200, { commit: { sha: repo.tip } });
    }

    const compareMatch = new RegExp(
      `^${API}/repos/([^/]+/[^/]+)/compare/([a-f0-9]{40})\\.\\.\\.([a-f0-9]{40})\\?per_page=1$`,
    ).exec(href);
    if (compareMatch) {
      const [, repoName, commit, tip] = compareMatch;
      const repo = repos.get(repoName);
      if (!repo || tip !== repo.tip) {
        return jsonResponse(404, { message: "Not Found" });
      }
      const outcome = repo.compare[commit];
      if (typeof outcome === "function") return outcome();
      if (outcome === "member") {
        return jsonResponse(200, {
          status: "ahead",
          ahead_by: 1,
          behind_by: 0,
          merge_base_commit: { sha: commit },
        });
      }
      if (outcome === "not-member") {
        return jsonResponse(200, {
          status: "diverged",
          ahead_by: 1,
          behind_by: 1,
          merge_base_commit: { sha: "0".repeat(40) },
        });
      }
      return jsonResponse(404, { message: "Not Found" });
    }

    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  return { fetch, calls };
}

async function runDirectChecks(repos, nowValue) {
  const fixture = createFixtureFetch(repos);
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => nowValue,
  });
  const results = new Map();
  for (const { repository, commit } of UNIQUE_GROUPS) {
    results.set(`${repository}@${commit}`, await check(repository, commit));
  }
  return results;
}

async function collectSnapshot(repos, nowValue) {
  const direct = await runDirectChecks(repos, nowValue);
  const fixture = createFixtureFetch(repos);
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => nowValue,
  });
  const evidence = await collectBeltCommitEvidence(ITEMS, check);
  const coverage = summarizeMembershipFolderCoverage(evidence);
  const unresolved = explainUnresolvedMembership(evidence);
  const reportText = formatUnresolvedMembershipReport(unresolved);
  const branches = summarizeMembershipBranchEvidence(evidence);
  const retryAtBase = extractMembershipRetrySubset(evidence, BASE_TIME);
  const retryAtDue = extractMembershipRetrySubset(evidence, RETRY_AT);

  // Reconcile every group and skill in evidence with direct membership results.
  assert.equal(evidence.checkedGroups, UNIQUE_GROUPS.length);
  assert.equal(evidence.skills.length, ITEMS.length);
  for (const group of evidence.groups) {
    const key = `${group.repository}@${group.commit}`;
    assert.deepEqual(group.membership, direct.get(key));
    assert.equal(
      isTrustedCommit(group.membership),
      group.membership.status === "member",
    );
  }
  for (const entry of evidence.skills) {
    const key = `${entry.repository}@${entry.fullCommit}`;
    assert.deepEqual(entry.membership, direct.get(key));
  }

  // Reconcile folder coverage and unresolved reason totals with evidence.
  assert.equal(coverage.overallStatus, evidence.status);
  assert.equal(coverage.checkedGroupCount, evidence.checkedGroups);
  assert.equal(coverage.folderCount, ITEMS.length);
  assert.equal(coverage.skillCount, ITEMS.length);
  assert.equal(coverage.memberCount, evidence.memberCount);
  assert.equal(coverage.notMemberCount, evidence.notMemberCount);
  assert.equal(coverage.unknownCount, evidence.unknownCount);

  assert.equal(unresolved.overallStatus, evidence.status);
  assert.equal(unresolved.memberCount, evidence.memberCount);
  assert.equal(unresolved.notMemberCount, evidence.notMemberCount);
  assert.equal(unresolved.unknownCount, evidence.unknownCount);

  return {
    direct,
    evidence,
    coverage,
    unresolved,
    reportText,
    branches,
    retryAtBase,
    retryAtDue,
  };
}

function repoSummary(branches, repository) {
  const entry = branches.find((item) => item.repository === repository);
  assert.ok(entry, `Missing branch summary for ${repository}`);
  return entry;
}

test("membership reports reconcile across incomplete check, branch rename with unchanged tip, and changed tip", async () => {
  // Snapshot 1: incomplete evidence on primary repo; secondary repo resolves cleanly.
  const initialRepos = new Map([
    [
      REPO_PRIMARY,
      {
        branch: "main",
        tip: TIP_1,
        compare: {
          [SHARED_COMMIT]: () => {
            throw new TypeError("offline fixture");
          },
          [OTHER_COMMIT]: () =>
            jsonResponse(
              429,
              { message: "rate limit exceeded" },
              { "retry-after": String(RETRY_DELAY_SECONDS) },
            ),
        },
      },
    ],
    [
      REPO_SECONDARY,
      {
        branch: "master",
        tip: SECONDARY_TIP,
        compare: {
          [SHARED_COMMIT]: "member",
        },
      },
    ],
  ]);

  const initial = await collectSnapshot(initialRepos, BASE_TIME);
  const initialSaved = structuredClone(initial.evidence);

  assert.equal(initial.evidence.status, "unknown");
  assert.equal(initial.evidence.memberCount, 1);
  assert.equal(initial.evidence.notMemberCount, 0);
  assert.equal(initial.evidence.unknownCount, 3);
  assert.deepEqual(initial.coverage.unknownReasons, [
    { reason: "offline", folderCount: 2, groupCount: 1, skillCount: 2 },
    { reason: "rate-limited", folderCount: 1, groupCount: 1, skillCount: 1 },
  ]);
  assert.equal(initial.unresolved.unresolvedPairCount, 2);
  assert.deepEqual(
    initial.unresolved.groups.map((group) => [
      group.reason,
      group.entryCount,
      group.skillCount,
    ]),
    [
      ["offline", 1, 2],
      ["rate-limited", 1, 1],
    ],
  );
  assert.match(initial.reportText, /Offline response \(offline\)/);
  assert.match(initial.reportText, /Rate limit \(rate-limited\)/);

  // At BASE_TIME, only the undated offline pair is ready; the rate-limited pair is deferred.
  assert.deepEqual(
    initial.retryAtBase.undated.map((pin) => `${pin.repository}@${pin.commit}`),
    [`${REPO_PRIMARY}@${SHARED_COMMIT}`],
  );
  assert.deepEqual(
    initial.retryAtBase.undated[0].skills.map((item) => item.path),
    ["skills/shared-one", "skills/shared-two"],
  );
  assert.deepEqual(
    initial.retryAtBase.deferred.map(
      (pin) => `${pin.repository}@${pin.commit}`,
    ),
    [`${REPO_PRIMARY}@${OTHER_COMMIT}`],
  );
  assert.equal(initial.retryAtBase.deferred[0].membership.retryAt, RETRY_AT);
  assert.deepEqual(initial.retryAtBase.due, []);
  assert.deepEqual(initial.retryAtBase.notMembers, []);
  assert.deepEqual(
    initial.retryAtBase.readyToCheck.map(
      (pin) => `${pin.repository}@${pin.commit}`,
    ),
    [`${REPO_PRIMARY}@${SHARED_COMMIT}`],
  );

  // At RETRY_AT, both primary pairs are ready; secondary mirror is excluded.
  assert.deepEqual(
    initial.retryAtDue.due.map((pin) => `${pin.repository}@${pin.commit}`),
    [`${REPO_PRIMARY}@${OTHER_COMMIT}`],
  );
  assert.deepEqual(
    initial.retryAtDue.readyToCheck.map(
      (pin) => `${pin.repository}@${pin.commit}`,
    ),
    [`${REPO_PRIMARY}@${SHARED_COMMIT}`, `${REPO_PRIMARY}@${OTHER_COMMIT}`],
  );

  assert.equal(
    repoSummary(initial.branches, REPO_PRIMARY).observations.length,
    0,
  );
  assert.equal(repoSummary(initial.branches, REPO_PRIMARY).unknown.length, 2);
  assert.deepEqual(
    repoSummary(initial.branches, REPO_SECONDARY).observations.map((obs) => [
      obs.branch,
      obs.tip,
      obs.skills.map((item) => [item.path, item.status]),
    ]),
    [["master", SECONDARY_TIP, [["skills/mirror", "member"]]]],
  );

  // Snapshot 2: primary default branch renamed main -> trunk with unchanged tip TIP_1.
  // Secondary repo has absent evidence for the same textual commit ID.
  const renamedSameTipRepos = new Map([
    [
      REPO_PRIMARY,
      {
        branch: "trunk",
        tip: TIP_1,
        compare: {
          [SHARED_COMMIT]: "member",
          [OTHER_COMMIT]: "not-member",
        },
      },
    ],
    [
      REPO_SECONDARY,
      {
        branch: "master",
        tip: SECONDARY_TIP,
        compare: {
          [SHARED_COMMIT]: () => jsonResponse(404, { message: "Not Found" }),
        },
      },
    ],
  ]);

  const renamedSameTip = await collectSnapshot(renamedSameTipRepos, RETRY_AT);
  const renamedSameTipSaved = structuredClone(renamedSameTip.evidence);

  assert.equal(renamedSameTip.evidence.status, "has-not-member");
  assert.equal(renamedSameTip.evidence.memberCount, 2);
  assert.equal(renamedSameTip.evidence.notMemberCount, 1);
  assert.equal(renamedSameTip.evidence.unknownCount, 1);
  assert.deepEqual(renamedSameTip.coverage.unknownReasons, [
    { reason: "not-found", folderCount: 1, groupCount: 1, skillCount: 1 },
  ]);
  assert.deepEqual(
    renamedSameTip.unresolved.groups.map((group) => [
      group.reason,
      group.entries.map((entry) => [entry.repository, entry.fullCommit]),
    ]),
    [["not-found", [[REPO_SECONDARY, SHARED_COMMIT]]]],
  );
  assert.deepEqual(
    renamedSameTip.unresolved.notMembers.map((entry) => [
      entry.repository,
      entry.fullCommit,
      entry.branch,
      entry.tip,
    ]),
    [[REPO_PRIMARY, OTHER_COMMIT, "trunk", TIP_1]],
  );
  assert.deepEqual(
    renamedSameTip.retryAtDue.notMembers.map(
      (pin) => `${pin.repository}@${pin.commit}`,
    ),
    [`${REPO_PRIMARY}@${OTHER_COMMIT}`],
  );
  assert.deepEqual(
    renamedSameTip.retryAtDue.readyToCheck.map(
      (pin) => `${pin.repository}@${pin.commit}`,
    ),
    [`${REPO_SECONDARY}@${SHARED_COMMIT}`],
  );
  assert.deepEqual(
    repoSummary(renamedSameTip.branches, REPO_PRIMARY).observations.map(
      (obs) => [
        obs.branch,
        obs.tip,
        obs.skills.map((item) => [item.path, item.status]),
      ],
    ),
    [
      [
        "trunk",
        TIP_1,
        [
          ["skills/shared-one", "member"],
          ["skills/shared-two", "member"],
          ["skills/other", "not-member"],
        ],
      ],
    ],
  );
  assert.equal(
    repoSummary(renamedSameTip.branches, REPO_SECONDARY).observations.length,
    0,
  );
  assert.equal(
    repoSummary(renamedSameTip.branches, REPO_SECONDARY).unknown[0].reason,
    "not-found",
  );

  // Snapshot 3: renamed branch trunk advances to TIP_2 and reverses primary memberships.
  // Secondary repo resolves the same textual commit ID as member on master.
  const renamedNewTipRepos = new Map([
    [
      REPO_PRIMARY,
      {
        branch: "trunk",
        tip: TIP_2,
        compare: {
          [SHARED_COMMIT]: "not-member",
          [OTHER_COMMIT]: "member",
        },
      },
    ],
    [
      REPO_SECONDARY,
      {
        branch: "master",
        tip: SECONDARY_TIP,
        compare: {
          [SHARED_COMMIT]: "member",
        },
      },
    ],
  ]);

  const renamedNewTip = await collectSnapshot(renamedNewTipRepos, RETRY_AT + 1);

  assert.equal(renamedNewTip.evidence.status, "has-not-member");
  assert.equal(renamedNewTip.evidence.memberCount, 2);
  assert.equal(renamedNewTip.evidence.notMemberCount, 2);
  assert.equal(renamedNewTip.evidence.unknownCount, 0);
  assert.deepEqual(renamedNewTip.coverage.unknownReasons, []);
  assert.equal(renamedNewTip.unresolved.unresolvedPairCount, 0);
  assert.deepEqual(renamedNewTip.unresolved.groups, []);
  assert.deepEqual(
    renamedNewTip.unresolved.notMembers.map((entry) => [
      entry.repository,
      entry.fullCommit,
      entry.branch,
      entry.tip,
      entry.skills.map((item) => item.path),
    ]),
    [
      [
        REPO_PRIMARY,
        SHARED_COMMIT,
        "trunk",
        TIP_2,
        ["skills/shared-one", "skills/shared-two"],
      ],
    ],
  );
  assert.deepEqual(renamedNewTip.retryAtDue.readyToCheck, []);
  assert.deepEqual(
    renamedNewTip.retryAtDue.notMembers.map((pin) => [
      pin.repository,
      pin.commit,
      pin.membership.branch,
      pin.membership.tip,
    ]),
    [[REPO_PRIMARY, SHARED_COMMIT, "trunk", TIP_2]],
  );
  assert.deepEqual(
    repoSummary(renamedNewTip.branches, REPO_PRIMARY).observations.map(
      (obs) => [
        obs.branch,
        obs.tip,
        obs.skills.map((item) => [item.path, item.status]),
      ],
    ),
    [
      [
        "trunk",
        TIP_2,
        [
          ["skills/shared-one", "not-member"],
          ["skills/shared-two", "not-member"],
          ["skills/other", "member"],
        ],
      ],
    ],
  );
  assert.deepEqual(
    repoSummary(renamedNewTip.branches, REPO_SECONDARY).observations.map(
      (obs) => [
        obs.branch,
        obs.tip,
        obs.skills.map((item) => [item.path, item.status]),
      ],
    ),
    [["master", SECONDARY_TIP, [["skills/mirror", "member"]]]],
  );

  // Earlier snapshots are never mutated by later retries or reports.
  assert.deepEqual(initial.evidence, initialSaved);
  assert.deepEqual(renamedSameTip.evidence, renamedSameTipSaved);
  assert.equal(initial.evidence.skills[0].membership.status, "unknown");
  assert.equal(renamedSameTip.evidence.skills[0].membership.status, "member");
  assert.equal(
    renamedNewTip.evidence.skills[0].membership.status,
    "not-member",
  );
});

test("absent renamed-branch evidence stays unknown and separate from matching commit ID in another repo", async () => {
  const repos = new Map([
    [
      REPO_PRIMARY,
      {
        branch: "trunk",
        tip: TIP_1,
        branchError: () => jsonResponse(404, { message: "Not Found" }),
        compare: {},
      },
    ],
    [
      REPO_SECONDARY,
      {
        branch: "master",
        tip: SECONDARY_TIP,
        compare: {
          [SHARED_COMMIT]: "member",
        },
      },
    ],
  ]);

  const snapshot = await collectSnapshot(repos, BASE_TIME);

  assert.equal(snapshot.evidence.status, "unknown");
  assert.equal(snapshot.evidence.memberCount, 1);
  assert.equal(snapshot.evidence.notMemberCount, 0);
  assert.equal(snapshot.evidence.unknownCount, 3);
  assert.deepEqual(snapshot.coverage.unknownReasons, [
    { reason: "not-found", folderCount: 3, groupCount: 2, skillCount: 3 },
  ]);
  assert.deepEqual(
    snapshot.retryAtBase.undated.map(
      (pin) => `${pin.repository}@${pin.commit}`,
    ),
    [`${REPO_PRIMARY}@${SHARED_COMMIT}`, `${REPO_PRIMARY}@${OTHER_COMMIT}`],
  );
  assert.deepEqual(snapshot.retryAtBase.notMembers, []);
  assert.equal(
    snapshot.evidence.skills
      .filter((entry) => entry.repository === REPO_PRIMARY)
      .every(
        (entry) =>
          entry.membership.status === "unknown" &&
          entry.membership.reason === "not-found" &&
          !isTrustedCommit(entry.membership),
      ),
    true,
  );
  assert.equal(
    snapshot.evidence.skills
      .filter((entry) => entry.repository === REPO_SECONDARY)
      .every(
        (entry) =>
          entry.membership.status === "member" &&
          entry.membership.branch === "master" &&
          entry.membership.tip === SECONDARY_TIP &&
          isTrustedCommit(entry.membership),
      ),
    true,
  );
  assert.match(
    snapshot.reportText,
    /Missing information \(not-found\): 2 pair\(s\), 3 skill\(s\)/,
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const ORIGINAL = "sample-org/project";
const FORK = "sample-user/project";
const UNRELATED = "other-org/project";
const FOLDER = "skills/shared-folder";
const ANCESTOR = "a".repeat(40);
const FORK_ONLY = "b".repeat(40);
const TIP_ORIGINAL = "c".repeat(40);
const TIP_FORK = "d".repeat(40);
const TIP_UNRELATED = "e".repeat(40);
const MERGE_BASE = "f".repeat(40);

const cases = [
  {
    name: "original ancestor",
    repository: ORIGINAL,
    commit: ANCESTOR,
    branch: "main",
    tip: TIP_ORIGINAL,
    compare: {
      status: "ahead",
      ahead_by: 2,
      behind_by: 0,
      merge_base_commit: { sha: ANCESTOR },
    },
    expected: { status: "member", branch: "main", tip: TIP_ORIGINAL },
  },
  {
    name: "fork-only commit",
    repository: FORK,
    commit: FORK_ONLY,
    branch: "main",
    tip: TIP_FORK,
    compare: {
      status: "behind",
      ahead_by: 0,
      behind_by: 1,
      merge_base_commit: { sha: TIP_FORK },
    },
    expected: { status: "not-member", branch: "main", tip: TIP_FORK },
  },
  {
    name: "unavailable unrelated repository",
    repository: UNRELATED,
    commit: ANCESTOR,
    expected: { status: "unknown", reason: "offline" },
  },
];

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function fixtureFetch(callLog) {
  return async (url) => {
    const href = String(url);
    callLog.push(href);

    for (const entry of cases) {
      if (entry.repository === UNRELATED) {
        if (href === `${API}/repos/${UNRELATED}`) {
          throw new TypeError("synthetic offline response");
        }
        continue;
      }
      if (href === `${API}/repos/${entry.repository}`) {
        return jsonResponse({
          full_name: entry.repository,
          default_branch: entry.branch,
        });
      }
      if (
        href === `${API}/repos/${entry.repository}/branches/${entry.branch}`
      ) {
        return jsonResponse({ commit: { sha: entry.tip } });
      }
      if (
        href ===
        `${API}/repos/${entry.repository}/compare/${entry.commit}...${entry.tip}?per_page=1`
      ) {
        return jsonResponse(entry.compare);
      }
    }
    throw new Error(`Unexpected synthetic request: ${href}`);
  };
}

function createFixtureCheck(callLog) {
  return createMembershipCheck({
    fetch: fixtureFetch(callLog),
    now: () => 1_000,
  });
}

function skill(entry) {
  return {
    kind: "skill",
    name: entry.name,
    repo: `github.com/${entry.repository}`,
    path: FOLDER,
    commit: entry.commit,
  };
}

function membershipBySkill(evidence) {
  return new Map(
    evidence.skills.map((entry) => [
      `${entry.repository}@${entry.fullCommit}`,
      entry.membership,
    ]),
  );
}

test("single-folder and grouped public belt membership agree across repositories", async () => {
  const singleCallLog = [];
  const singleResults = new Map();
  for (const entry of cases) {
    const check = createFixtureCheck(singleCallLog);
    singleResults.set(
      `${entry.repository}@${entry.commit}`,
      await check(entry.repository, entry.commit),
    );
  }

  const groupedCallLog = [];
  const items = cases.map((entry) => skill({ ...entry, name: entry.name }));
  const grouped = await collectBeltCommitEvidence(
    items,
    createFixtureCheck(groupedCallLog),
  );
  const groupedResults = membershipBySkill(grouped);

  for (const entry of cases) {
    const key = `${entry.repository}@${entry.commit}`;
    assert.deepEqual(singleResults.get(key), entry.expected, entry.name);
    assert.deepEqual(groupedResults.get(key), entry.expected, entry.name);
    assert.deepEqual(
      groupedResults.get(key),
      singleResults.get(key),
      entry.name,
    );
    assert.equal(
      isTrustedCommit(groupedResults.get(key)),
      entry.expected.status === "member",
    );
  }

  assert.deepEqual(
    grouped.skills.map(
      ({ name, repo, repository, path, commit, fullCommit }) => ({
        name,
        repo,
        repository,
        path,
        commit,
        fullCommit,
      }),
    ),
    cases.map((entry, index) => ({
      name: entry.name,
      repo: `github.com/${entry.repository}`,
      repository: entry.repository,
      path: FOLDER,
      commit: entry.commit,
      fullCommit: entry.commit,
    })),
  );
  assert.deepEqual(
    grouped.groups.map(({ repository, commit, skillCount }) => ({
      repository,
      commit,
      skillCount,
    })),
    cases.map((entry) => ({
      repository: entry.repository,
      commit: entry.commit,
      skillCount: 1,
    })),
  );
  assert.equal(grouped.checkedGroups, cases.length);
  assert.equal(grouped.memberCount, 1);
  assert.equal(grouped.notMemberCount, 1);
  assert.equal(grouped.unknownCount, 1);
  assert.equal(grouped.status, "has-not-member");
  assert.notEqual(grouped.status, "all-members");

  assert.deepEqual(singleCallLog, groupedCallLog);
});

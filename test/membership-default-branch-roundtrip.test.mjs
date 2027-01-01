import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPOSITORY = "example-org/roundtrip";
const MAIN = "main";
const TRUNK = "trunk";
const COMMON = "c".repeat(40);
const MAIN_ONLY = "a".repeat(40);
const TRUNK_ONLY = "b".repeat(40);
const MAIN_TIP_1 = "1".repeat(40);
const MAIN_TIP_2 = "2".repeat(40);
const TRUNK_TIP = "3".repeat(40);

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status });
}

function repoUrl() {
  return `${API}/repos/${REPOSITORY}`;
}

function branchUrl(branch) {
  return `${API}/repos/${REPOSITORY}/branches/${encodeURIComponent(branch)}`;
}

function compareUrl(commit, tip) {
  return `${API}/repos/${REPOSITORY}/compare/${commit}...${tip}?per_page=1`;
}

function skill(name, path, commit) {
  return { kind: "skill", name, repo: REPOSITORY, path, commit };
}

const items = [
  skill("common-folder", "skills/common", COMMON),
  skill("main-folder", "skills/main", MAIN_ONLY),
  skill("trunk-folder", "skills/trunk", TRUNK_ONLY),
  skill("common-folder-copy", "examples/common", COMMON.toUpperCase()),
];

function createRepository() {
  let defaultBranch = MAIN;
  let mainTip = MAIN_TIP_1;
  let returnRefreshFails = false;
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

    if (href === repoUrl()) {
      return jsonResponse(200, {
        full_name: REPOSITORY,
        default_branch: defaultBranch,
      });
    }
    if (href === branchUrl(MAIN)) {
      if (returnRefreshFails) throw new TypeError("offline fixture");
      return jsonResponse(200, { commit: { sha: mainTip } });
    }
    if (href === branchUrl(TRUNK)) {
      return jsonResponse(200, { commit: { sha: TRUNK_TIP } });
    }

    const match = new RegExp(
      `^${API}/repos/${REPOSITORY}/compare/([a-f0-9]{40})\\.\\.\\.([a-f0-9]{40})\\?per_page=1$`,
    ).exec(href);
    if (match) {
      const [, commit, tip] = match;
      const branch = tip === TRUNK_TIP ? TRUNK : MAIN;
      const members =
        branch === TRUNK ? [COMMON, TRUNK_ONLY] : [COMMON, MAIN_ONLY];
      if (members.includes(commit)) {
        return jsonResponse(200, {
          status: "ahead",
          ahead_by: 1,
          behind_by: 0,
          merge_base_commit: { sha: commit },
        });
      }
      return jsonResponse(200, {
        status: "diverged",
        ahead_by: 1,
        behind_by: 1,
        merge_base_commit: { sha: COMMON },
      });
    }
    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  return {
    fetch,
    calls,
    get mainTip() {
      return mainTip;
    },
    setDefaultBranch(value) {
      defaultBranch = value;
    },
    advanceInactiveMain() {
      mainTip = MAIN_TIP_2;
    },
    failReturnRefresh(value) {
      returnRefreshFails = value;
    },
  };
}

function memberships(evidence) {
  return new Map(
    evidence.groups.map((group) => [group.commit, group.membership]),
  );
}

async function observe(itemsToCheck, check) {
  const sharedResults = new Map();
  const evidence = await collectBeltCommitEvidence(
    itemsToCheck,
    async (repo, commit) => {
      const membership = await check(repo, commit);
      sharedResults.set(`${repo}@${commit}`, membership);
      return membership;
    },
  );
  for (const group of evidence.groups) {
    assert.deepEqual(
      group.membership,
      sharedResults.get(`${group.repository}@${group.commit}`),
    );
  }
  return evidence;
}

function assertEvidenceMatches(evidence, expected, branch, tip) {
  assert.equal(evidence.checkedGroups, 3);
  assert.equal(evidence.skills.length, 4);
  assert.equal(
    evidence.skills.filter(
      (item) => item.commit === COMMON || item.commit === COMMON.toUpperCase(),
    ).length,
    2,
  );
  const byCommit = memberships(evidence);
  assert.equal(byCommit.size, 3);
  for (const [commit, status] of Object.entries(expected)) {
    const membership = byCommit.get(commit);
    assert.ok(membership, `Missing evidence for ${commit}`);
    assert.equal(membership.status, status);
    if (status === "member" || status === "not-member") {
      assert.equal(membership.branch, branch);
      assert.equal(membership.tip, tip);
    }
    assert.equal(isTrustedCommit(membership), status === "member");
  }
  for (const entry of evidence.skills) {
    assert.deepEqual(entry.membership, byCommit.get(entry.fullCommit));
  }
}

test("default branch round trip tracks fresh pins and fails closed when return refresh is unavailable", async () => {
  const repository = createRepository();
  let now = 1_000;
  const check = createMembershipCheck({
    fetch: repository.fetch,
    now: () => now,
  });

  // First observation: main contains the common and main-only pins.
  const first = await observe(items, check);
  assert.equal(first.status, "has-not-member");
  assertEvidenceMatches(
    first,
    { [COMMON]: "member", [MAIN_ONLY]: "member", [TRUNK_ONLY]: "not-member" },
    MAIN,
    MAIN_TIP_1,
  );
  assert.equal(repository.calls.filter((url) => url === repoUrl()).length, 2);
  assert.equal(
    repository.calls.filter((url) => url === branchUrl(MAIN)).length,
    2,
  );

  // A fresh observation after expiry sees trunk. Main advances while inactive.
  now += 5 * 60 * 1000 + 1;
  repository.setDefaultBranch(TRUNK);
  repository.advanceInactiveMain();
  const secondStart = repository.calls.length;
  const second = await observe(items, check);
  assert.equal(second.status, "has-not-member");
  assertEvidenceMatches(
    second,
    { [COMMON]: "member", [MAIN_ONLY]: "not-member", [TRUNK_ONLY]: "member" },
    TRUNK,
    TRUNK_TIP,
  );
  assert.equal(
    repository.calls.slice(secondStart).filter((url) => url === repoUrl())
      .length,
    2,
  );
  assert.equal(
    repository.calls
      .slice(secondStart)
      .filter((url) => url === branchUrl(TRUNK)).length,
    2,
  );

  // Return after another freshness window. The failed branch refresh yields
  // unknown for every pin and cannot be reported as verified membership.
  now += 5 * 60 * 1000 + 1;
  repository.setDefaultBranch(MAIN);
  repository.failReturnRefresh(true);
  const returnStart = repository.calls.length;
  const returned = await observe(items, check);
  assert.equal(returned.status, "unknown");
  const returnedMemberships = memberships(returned);
  assert.equal(returned.checkedGroups, 3);
  assert.equal(returned.unknownCount, 4);
  assert.equal(returned.memberCount, 0);
  assert.equal(returned.notMemberCount, 0);
  for (const membership of returnedMemberships.values()) {
    assert.deepEqual(membership, { status: "unknown", reason: "offline" });
    assert.equal(isTrustedCommit(membership), false);
  }
  assert.equal(
    repository.calls.slice(returnStart).filter((url) => url === repoUrl())
      .length,
    3,
  );
  assert.equal(
    repository.calls.slice(returnStart).filter((url) => url === branchUrl(MAIN))
      .length,
    3,
  );
  assert.equal(
    returned.skills.every((entry) => entry.membership.status === "unknown"),
    true,
  );

  // Once the fixture recovers, a fresh observation sees main's advanced tip.
  repository.failReturnRefresh(false);
  const recovered = await observe(items, check);
  assert.equal(recovered.status, "has-not-member");
  assertEvidenceMatches(
    recovered,
    { [COMMON]: "member", [MAIN_ONLY]: "member", [TRUNK_ONLY]: "not-member" },
    MAIN,
    MAIN_TIP_2,
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";

const MERGE_BASE = "0".repeat(40);
const SHARED_COMMIT = "c".repeat(40);

const REPO_MAIN = "example-org/shared-main";
const BRANCH_MAIN = "main";
const TIP_MAIN = "1".repeat(40);

const REPO_TRUNK = "example-org/shared-trunk";
const BRANCH_TRUNK = "trunk";
const TIP_TRUNK = "2".repeat(40);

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

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function createFixtureFetch({ unavailableCompare = null } = {}) {
  const calls = [];
  const counts = new Map();

  function record(url, options) {
    calls.push({ url, options });
    counts.set(url, (counts.get(url) ?? 0) + 1);
  }

  async function fetch(url, options = {}) {
    const href = String(url);
    assert.equal(options.redirect, "manual");
    assert.equal(
      Object.keys(options.headers ?? {}).some(
        (key) => key.toLowerCase() === "authorization",
      ),
      false,
    );
    record(href, options);

    if (href === repoUrl(REPO_MAIN)) {
      return jsonResponse(200, {
        full_name: REPO_MAIN,
        default_branch: BRANCH_MAIN,
      });
    }
    if (href === branchUrl(REPO_MAIN, BRANCH_MAIN)) {
      return jsonResponse(200, { commit: { sha: TIP_MAIN } });
    }
    if (href === compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN)) {
      if (unavailableCompare === REPO_MAIN) {
        throw new TypeError("offline");
      }
      return jsonResponse(200, {
        status: "ahead",
        ahead_by: 2,
        behind_by: 0,
        merge_base_commit: { sha: SHARED_COMMIT },
      });
    }

    if (href === repoUrl(REPO_TRUNK)) {
      return jsonResponse(200, {
        full_name: REPO_TRUNK,
        default_branch: BRANCH_TRUNK,
      });
    }
    if (href === branchUrl(REPO_TRUNK, BRANCH_TRUNK)) {
      return jsonResponse(200, { commit: { sha: TIP_TRUNK } });
    }
    if (href === compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK)) {
      if (unavailableCompare === REPO_TRUNK) {
        return jsonResponse(429, {}, { "retry-after": "30" });
      }
      // Shares earlier history via MERGE_BASE, but trunk does not contain SHARED_COMMIT.
      return jsonResponse(200, {
        status: "diverged",
        ahead_by: 2,
        behind_by: 1,
        merge_base_commit: { sha: MERGE_BASE },
      });
    }

    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  return {
    fetch,
    calls,
    count(url) {
      return counts.get(url) ?? 0;
    },
  };
}

function buildBeltItems() {
  return [
    skill(
      "main-alpha",
      `github.com/${REPO_MAIN}`,
      "skills/alpha",
      SHARED_COMMIT,
    ),
    skill(
      "trunk-alpha",
      `github.com/${REPO_TRUNK}`,
      "skills/alpha",
      SHARED_COMMIT,
    ),
    // Duplicate entries with different casing and repo prefix should share one group call.
    skill(
      "main-beta",
      "GITHUB.COM/Example-Org/Shared-Main",
      "skills/beta",
      SHARED_COMMIT.toUpperCase(),
    ),
    skill("trunk-beta", REPO_TRUNK, "skills/beta", SHARED_COMMIT.toUpperCase()),
  ];
}

function membershipByRepository(evidence) {
  const result = new Map();
  for (const group of evidence.groups) {
    result.set(group.repository, group.membership);
  }
  return result;
}

const EXPECTED_MEMBER = {
  status: "member",
  branch: BRANCH_MAIN,
  tip: TIP_MAIN,
};

const EXPECTED_NOT_MEMBER = {
  status: "not-member",
  branch: BRANCH_TRUNK,
  tip: TIP_TRUNK,
};

test("public belt evidence then loader agrees on shared commit across different default branches", async () => {
  const fixture = createFixtureFetch();
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => 1_000,
  });

  const evidence = await collectBeltCommitEvidence(buildBeltItems(), check);

  assert.equal(evidence.status, "has-not-member");
  assert.equal(evidence.checkedGroups, 2);
  assert.equal(evidence.memberCount, 2);
  assert.equal(evidence.notMemberCount, 2);
  assert.equal(evidence.unknownCount, 0);

  const evidenceMap = membershipByRepository(evidence);
  assert.deepEqual(evidenceMap.get(REPO_MAIN), EXPECTED_MEMBER);
  assert.deepEqual(evidenceMap.get(REPO_TRUNK), EXPECTED_NOT_MEMBER);
  assert.equal(isTrustedCommit(evidenceMap.get(REPO_MAIN)), true);
  assert.equal(isTrustedCommit(evidenceMap.get(REPO_TRUNK)), false);

  // Within the first consumer: duplicate belt items share one check per repository.
  // REPO_MAIN resolves in 1 repo + 1 branch + 1 compare.
  // REPO_TRUNK refreshes the tip once after its first not-member result (2 repo + 2 branch + 2 compare).
  assert.equal(fixture.count(repoUrl(REPO_MAIN)), 1);
  assert.equal(fixture.count(branchUrl(REPO_MAIN, BRANCH_MAIN)), 1);
  assert.equal(
    fixture.count(compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN)),
    1,
  );
  assert.equal(fixture.count(repoUrl(REPO_TRUNK)), 2);
  assert.equal(fixture.count(branchUrl(REPO_TRUNK, BRANCH_TRUNK)), 2);
  assert.equal(
    fixture.count(compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK)),
    2,
  );

  const callsBeforeLoader = fixture.calls.length;
  const loaderMain = await check(REPO_MAIN, SHARED_COMMIT);
  const loaderTrunk = await check(REPO_TRUNK, SHARED_COMMIT);

  assert.deepEqual(loaderMain, evidenceMap.get(REPO_MAIN));
  assert.deepEqual(loaderTrunk, evidenceMap.get(REPO_TRUNK));
  assert.equal(isTrustedCommit(loaderMain), true);
  assert.equal(isTrustedCommit(loaderTrunk), false);

  // Loader reuses cached tip for REPO_MAIN (compare only) and refreshes tip on REPO_TRUNK not-member.
  assert.deepEqual(
    fixture.calls.slice(callsBeforeLoader).map((call) => call.url),
    [
      compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN),
      compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK),
      repoUrl(REPO_TRUNK),
      branchUrl(REPO_TRUNK, BRANCH_TRUNK),
      compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK),
    ],
  );
});

test("loader then public belt evidence agrees when consumer order is reversed", async () => {
  const fixture = createFixtureFetch();
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => 2_000,
  });

  // Reverse both consumer order (loader first) and repository order (trunk first).
  const loaderTrunk = await check(REPO_TRUNK, SHARED_COMMIT);
  const loaderMain = await check(REPO_MAIN, SHARED_COMMIT);

  assert.deepEqual(loaderMain, EXPECTED_MEMBER);
  assert.deepEqual(loaderTrunk, EXPECTED_NOT_MEMBER);
  assert.equal(isTrustedCommit(loaderMain), true);
  assert.equal(isTrustedCommit(loaderTrunk), false);

  assert.equal(fixture.count(repoUrl(REPO_MAIN)), 1);
  assert.equal(fixture.count(branchUrl(REPO_MAIN, BRANCH_MAIN)), 1);
  assert.equal(
    fixture.count(compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN)),
    1,
  );
  assert.equal(fixture.count(repoUrl(REPO_TRUNK)), 2);
  assert.equal(fixture.count(branchUrl(REPO_TRUNK, BRANCH_TRUNK)), 2);
  assert.equal(
    fixture.count(compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK)),
    2,
  );

  const callsBeforeEvidence = fixture.calls.length;
  const reversedItems = [...buildBeltItems()].reverse();
  const evidence = await collectBeltCommitEvidence(reversedItems, check);

  assert.equal(evidence.status, "has-not-member");
  assert.equal(evidence.checkedGroups, 2);
  assert.equal(evidence.memberCount, 2);
  assert.equal(evidence.notMemberCount, 2);
  assert.equal(evidence.unknownCount, 0);

  const evidenceMap = membershipByRepository(evidence);
  assert.deepEqual(evidenceMap.get(REPO_MAIN), loaderMain);
  assert.deepEqual(evidenceMap.get(REPO_TRUNK), loaderTrunk);
  for (const entry of evidence.skills) {
    if (entry.repository === REPO_MAIN) {
      assert.deepEqual(entry.membership, loaderMain);
      assert.equal(isTrustedCommit(entry.membership), true);
    } else {
      assert.deepEqual(entry.membership, loaderTrunk);
      assert.equal(isTrustedCommit(entry.membership), false);
    }
  }

  // Public belt evidence reuses the cached tip for REPO_MAIN and refreshes REPO_TRUNK once.
  assert.deepEqual(
    fixture.calls.slice(callsBeforeEvidence).map((call) => call.url),
    [
      compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK),
      repoUrl(REPO_TRUNK),
      branchUrl(REPO_TRUNK, BRANCH_TRUNK),
      compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK),
      compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN),
    ],
  );
});

test("unavailable comparison on the member repository stays unknown and distinct from refusal and success", async () => {
  const fixture = createFixtureFetch({ unavailableCompare: REPO_MAIN });
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => 3_000,
  });
  const expectedUnknown = { status: "unknown", reason: "offline" };

  // Public belt evidence first, then loader.
  const evidence = await collectBeltCommitEvidence(buildBeltItems(), check);

  assert.equal(evidence.status, "has-not-member");
  assert.equal(evidence.checkedGroups, 2);
  assert.equal(evidence.memberCount, 0);
  assert.equal(evidence.notMemberCount, 2);
  assert.equal(evidence.unknownCount, 2);

  const evidenceMap = membershipByRepository(evidence);
  assert.deepEqual(evidenceMap.get(REPO_MAIN), expectedUnknown);
  assert.deepEqual(evidenceMap.get(REPO_TRUNK), EXPECTED_NOT_MEMBER);
  assert.notEqual(evidenceMap.get(REPO_MAIN).status, "member");
  assert.notEqual(evidenceMap.get(REPO_MAIN).status, "not-member");
  assert.equal(isTrustedCommit(evidenceMap.get(REPO_MAIN)), false);
  assert.equal(isTrustedCommit(evidenceMap.get(REPO_TRUNK)), false);

  const callsBeforeLoader = fixture.calls.length;
  const loaderMain = await check(REPO_MAIN, SHARED_COMMIT);
  const loaderTrunk = await check(REPO_TRUNK, SHARED_COMMIT);

  assert.deepEqual(loaderMain, evidenceMap.get(REPO_MAIN));
  assert.deepEqual(loaderTrunk, evidenceMap.get(REPO_TRUNK));

  // Unknown comparison does not trigger a tip refresh; REPO_MAIN reuses its cached tip.
  assert.deepEqual(
    fixture.calls.slice(callsBeforeLoader).map((call) => call.url),
    [
      compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN),
      compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK),
      repoUrl(REPO_TRUNK),
      branchUrl(REPO_TRUNK, BRANCH_TRUNK),
      compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK),
    ],
  );
  assert.equal(fixture.count(repoUrl(REPO_MAIN)), 1);
  assert.equal(fixture.count(branchUrl(REPO_MAIN, BRANCH_MAIN)), 1);
  assert.equal(
    fixture.count(compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN)),
    2,
  );
});

test("unavailable comparison on the non-member repository stays unknown when consumer order is reversed", async () => {
  const nowMs = 1_700_000_000_000;
  const fixture = createFixtureFetch({ unavailableCompare: REPO_TRUNK });
  const check = createMembershipCheck({
    fetch: fixture.fetch,
    now: () => nowMs,
  });
  const expectedUnknown = {
    status: "unknown",
    reason: "rate-limited",
    retryAt: nowMs + 30_000,
  };

  // Loader first, then public belt evidence.
  const loaderTrunk = await check(REPO_TRUNK, SHARED_COMMIT);
  const loaderMain = await check(REPO_MAIN, SHARED_COMMIT);

  assert.deepEqual(loaderMain, EXPECTED_MEMBER);
  assert.deepEqual(loaderTrunk, expectedUnknown);
  assert.notEqual(loaderTrunk.status, "member");
  assert.notEqual(loaderTrunk.status, "not-member");
  assert.equal(isTrustedCommit(loaderMain), true);
  assert.equal(isTrustedCommit(loaderTrunk), false);

  const callsBeforeEvidence = fixture.calls.length;
  const evidence = await collectBeltCommitEvidence(buildBeltItems(), check);

  // Aggregate status is unknown (not all-members and not has-not-member).
  assert.equal(evidence.status, "unknown");
  assert.equal(evidence.checkedGroups, 2);
  assert.equal(evidence.memberCount, 2);
  assert.equal(evidence.notMemberCount, 0);
  assert.equal(evidence.unknownCount, 2);

  const evidenceMap = membershipByRepository(evidence);
  assert.deepEqual(evidenceMap.get(REPO_MAIN), loaderMain);
  assert.deepEqual(evidenceMap.get(REPO_TRUNK), loaderTrunk);
  assert.equal(isTrustedCommit(evidenceMap.get(REPO_MAIN)), true);
  assert.equal(isTrustedCommit(evidenceMap.get(REPO_TRUNK)), false);

  // Both cached tips are reused; each comparison is called once more by the second consumer.
  assert.deepEqual(
    fixture.calls.slice(callsBeforeEvidence).map((call) => call.url),
    [
      compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN),
      compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK),
    ],
  );
  assert.equal(fixture.count(repoUrl(REPO_MAIN)), 1);
  assert.equal(fixture.count(branchUrl(REPO_MAIN, BRANCH_MAIN)), 1);
  assert.equal(fixture.count(repoUrl(REPO_TRUNK)), 1);
  assert.equal(fixture.count(branchUrl(REPO_TRUNK, BRANCH_TRUNK)), 1);
  assert.equal(
    fixture.count(compareUrl(REPO_MAIN, SHARED_COMMIT, TIP_MAIN)),
    2,
  );
  assert.equal(
    fixture.count(compareUrl(REPO_TRUNK, SHARED_COMMIT, TIP_TRUNK)),
    2,
  );
});

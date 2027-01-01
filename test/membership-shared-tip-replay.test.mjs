import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPO_A = "owner-a/skills";
const REPO_B = "owner-b/skills";
const BRANCH = "main";
const SHARED = "1".repeat(40);
const INITIAL_TIP = "2".repeat(40);
const A_ONLY = "3".repeat(40);
const ADVANCED_TIP = "4".repeat(40);
const UNRELATED = "5".repeat(40);
const MISSING = "6".repeat(40);

function response(status, value) {
  return new Response(JSON.stringify(value), { status });
}

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo: `github.com/${repo}`, path, commit };
}

function createReplay() {
  let advanced = false;
  let unavailableRepository = null;
  const observations = [];

  async function fetch(input) {
    const url = String(input);
    const match = url.match(
      /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)(?:\/branches\/([^/?]+)|\/compare\/([^/.]+)\.\.\.([^/?]+))?/,
    );
    assert.ok(match, `Unexpected fixture URL: ${url}`);
    const [, repository, branch, commit, tip] = match;
    observations.push({ repository, url });

    if (url === `${API}/repos/${repository}`) {
      return response(200, { full_name: repository, default_branch: BRANCH });
    }
    if (branch !== undefined) {
      assert.equal(branch, BRANCH);
      const currentTip =
        repository === REPO_A && advanced ? ADVANCED_TIP : INITIAL_TIP;
      return response(200, { commit: { sha: currentTip } });
    }
    if (commit !== undefined) {
      assert.equal(
        tip,
        repository === REPO_A && advanced ? ADVANCED_TIP : INITIAL_TIP,
      );
      if (repository === unavailableRepository && commit === MISSING) {
        throw new TypeError("offline fixture observation");
      }
      if (commit === MISSING) return response(404, {});

      const reachable =
        commit === SHARED ||
        commit === INITIAL_TIP ||
        (repository === REPO_A &&
          advanced &&
          (commit === A_ONLY || commit === ADVANCED_TIP));
      if (!reachable)
        return response(200, {
          status: "diverged",
          ahead_by: 2,
          behind_by: 1,
          merge_base_commit: { sha: SHARED },
        });
      if (commit === tip) {
        return response(200, {
          status: "ahead",
          ahead_by: 0,
          behind_by: 0,
          merge_base_commit: { sha: commit },
        });
      }
      return response(200, {
        status: "ahead",
        ahead_by: 1,
        behind_by: 0,
        merge_base_commit: { sha: commit },
      });
    }
    throw new Error(`Unexpected fixture URL: ${url}`);
  }

  return {
    fetch,
    observations,
    advanceA() {
      advanced = true;
    },
    makeUnavailable(repository) {
      unavailableRepository = repository;
    },
  };
}

test("shared initial tip stays repository scoped as one default branch advances", async () => {
  const replay = createReplay();
  let now = 1_000;
  const check = createMembershipCheck({
    fetch: replay.fetch,
    now: () => now,
    tipMaxAgeMs: 10,
  });

  // Both original repositories independently report the same default branch tip.
  assert.deepEqual(await check(REPO_A, SHARED), {
    status: "member",
    branch: BRANCH,
    tip: INITIAL_TIP,
  });
  assert.deepEqual(await check(REPO_B, SHARED), {
    status: "member",
    branch: BRANCH,
    tip: INITIAL_TIP,
  });
  assert.deepEqual(
    replay.observations.map(({ repository }) => repository),
    [REPO_A, REPO_A, REPO_A, REPO_B, REPO_B, REPO_B],
  );

  replay.advanceA();
  now += 11;
  const individualAOnly = await check(REPO_A, A_ONLY);
  const individualSharedB = await check(REPO_B, SHARED);
  const individualUnrelatedB = await check(REPO_B, UNRELATED);
  assert.deepEqual(individualAOnly, {
    status: "member",
    branch: BRANCH,
    tip: ADVANCED_TIP,
  });
  assert.deepEqual(individualSharedB, {
    status: "member",
    branch: BRANCH,
    tip: INITIAL_TIP,
  });
  assert.deepEqual(individualUnrelatedB, {
    status: "not-member",
    branch: BRANCH,
    tip: INITIAL_TIP,
  });
  assert.ok(
    replay.observations.some(
      ({ repository, url }) =>
        repository === REPO_A &&
        url.includes(`/compare/${A_ONLY}...${ADVANCED_TIP}`),
    ),
  );
  assert.ok(
    replay.observations.some(
      ({ repository, url }) =>
        repository === REPO_B &&
        url.includes(`/compare/${UNRELATED}...${INITIAL_TIP}`),
    ),
  );

  replay.makeUnavailable(REPO_A);
  const missing = await check(REPO_A, MISSING);
  assert.deepEqual(missing, { status: "unknown", reason: "offline" });
  assert.equal(isTrustedCommit(missing), false);

  const mixed = [
    skill("shared-a", REPO_A, "folders/shared-a", SHARED),
    skill("shared-b", REPO_B, "folders/shared-b", SHARED),
    skill("advanced-only", REPO_A, "folders/advanced", A_ONLY),
    skill("unrelated", REPO_B, "folders/unrelated", UNRELATED),
    skill("missing", REPO_A, "folders/missing", MISSING),
    {
      kind: "tool",
      server: "fixture-tool",
      package: "npm:@example/fixture-tool@1.0.0",
      tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
    },
  ];
  const evidence = await collectBeltCommitEvidence(mixed, check);
  assert.equal(evidence.checkedGroups, 5);
  assert.equal(evidence.memberCount, 3);
  assert.equal(evidence.notMemberCount, 1);
  assert.equal(evidence.unknownCount, 1);
  assert.equal(evidence.status, "has-not-member");
  assert.deepEqual(
    evidence.groups.map(({ repository, commit, membership }) => ({
      repository,
      commit,
      status: membership.status,
    })),
    [
      { repository: REPO_A, commit: SHARED, status: "member" },
      { repository: REPO_B, commit: SHARED, status: "member" },
      { repository: REPO_A, commit: A_ONLY, status: "member" },
      { repository: REPO_B, commit: UNRELATED, status: "not-member" },
      { repository: REPO_A, commit: MISSING, status: "unknown" },
    ],
  );
  assert.equal(isTrustedCommit(evidence.groups[4].membership), false);
});

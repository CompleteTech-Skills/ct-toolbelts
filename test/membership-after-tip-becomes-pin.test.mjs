import assert from "node:assert/strict";
import test from "node:test";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const PRIMARY_REPO = "example-org/primary";
const OTHER_REPO = "example-org/other";
const PRIMARY_BRANCH = "main";
const OTHER_BRANCH = "trunk";

const PIN_A = "a".repeat(40);
const PIN_B = "b".repeat(40);
const OTHER_TIP = "c".repeat(40);
const FORK_ONLY = "f".repeat(40);
const MERGE_BASE_OTHER = "d".repeat(40);
const MAX_AGE_MS = 60_000;

function repoUrl(repo) {
  return `${API}/repos/${repo}`;
}

function branchUrl(repo, branch) {
  return `${API}/repos/${repo}/branches/${encodeURIComponent(branch)}`;
}

function compareUrl(repo, commit, tip) {
  return `${API}/repos/${repo}/compare/${commit}...${tip}?per_page=1`;
}

function aheadResponse(commit) {
  return Response.json({
    status: "ahead",
    ahead_by: 1,
    behind_by: 0,
    merge_base_commit: { sha: commit },
  });
}

function divergedResponse(mergeBase = MERGE_BASE_OTHER) {
  return Response.json({
    status: "diverged",
    ahead_by: 1,
    behind_by: 1,
    merge_base_commit: { sha: mergeBase },
  });
}

function createFixture() {
  let now = 1_000;
  let primaryTip = PIN_A;
  let primaryUnavailable = false;
  const otherTip = OTHER_TIP;
  const calls = [];

  async function fetch(url, options = {}) {
    const href = String(url);
    calls.push(href);
    assert.equal(options.redirect, "manual");
    assert.equal(new Headers(options.headers).has("authorization"), false);

    if (href === repoUrl(PRIMARY_REPO)) {
      if (primaryUnavailable) throw new TypeError("offline fixture");
      return Response.json({
        full_name: PRIMARY_REPO,
        default_branch: PRIMARY_BRANCH,
      });
    }
    if (href === branchUrl(PRIMARY_REPO, PRIMARY_BRANCH)) {
      if (primaryUnavailable) throw new TypeError("offline fixture");
      return Response.json({ commit: { sha: primaryTip } });
    }
    if (href === repoUrl(OTHER_REPO)) {
      return Response.json({
        full_name: OTHER_REPO,
        default_branch: OTHER_BRANCH,
      });
    }
    if (href === branchUrl(OTHER_REPO, OTHER_BRANCH)) {
      return Response.json({ commit: { sha: otherTip } });
    }

    const compareMatch = new RegExp(
      `^${API}/repos/([^/]+/[^/]+)/compare/([a-f0-9]{40})\\.\\.\\.([a-f0-9]{40})\\?per_page=1$`,
    ).exec(href);
    if (compareMatch) {
      const [, repo, commit, tip] = compareMatch;
      if (repo === PRIMARY_REPO) {
        if (primaryUnavailable) throw new TypeError("offline fixture");
        if (commit === FORK_ONLY) return divergedResponse();
        if (
          (commit === PIN_B && tip === PIN_A) ||
          (commit === PIN_A && tip === PIN_B)
        ) {
          return aheadResponse(commit);
        }
        return divergedResponse();
      }
      if (repo === OTHER_REPO && tip === otherTip) {
        if (commit === PIN_A) return aheadResponse(commit);
        if (commit === PIN_B || commit === FORK_ONLY) return divergedResponse();
      }
    }

    throw new Error(`Unexpected fixture URL: ${href}`);
  }

  return {
    check: createMembershipCheck({
      fetch,
      now: () => now,
      tipMaxAgeMs: MAX_AGE_MS,
    }),
    advance(ms) {
      now += ms;
    },
    setPrimaryTip(tip) {
      primaryTip = tip;
    },
    setPrimaryUnavailable(value) {
      primaryUnavailable = value;
    },
    snapshotCalls() {
      return calls.length;
    },
    callsSince(start) {
      return calls.slice(start);
    },
    comparisonsSince(start) {
      return calls.slice(start).filter((url) => url.includes("/compare/"));
    },
  };
}

test("membership stays tied to each repository when one pin becomes the tip and another ceases to be the tip", async () => {
  const fixture = createFixture();

  // Phase 1: primary main tip is PIN_A; PIN_B is a historical member on main.
  // Other repo has a different default branch (trunk) with tip OTHER_TIP.
  const p1Start = fixture.snapshotCalls();
  const p1PrimaryA = await fixture.check(PRIMARY_REPO, PIN_A);
  const p1PrimaryB = await fixture.check(PRIMARY_REPO, PIN_B);
  const p1PrimaryFork = await fixture.check(PRIMARY_REPO, FORK_ONLY);
  const p1OtherA = await fixture.check(OTHER_REPO, PIN_A);
  const p1OtherB = await fixture.check(OTHER_REPO, PIN_B);
  const p1OtherFork = await fixture.check(OTHER_REPO, FORK_ONLY);

  assert.deepEqual(p1PrimaryA, {
    status: "member",
    branch: PRIMARY_BRANCH,
    tip: PIN_A,
  });
  assert.deepEqual(p1PrimaryB, {
    status: "member",
    branch: PRIMARY_BRANCH,
    tip: PIN_A,
  });
  assert.deepEqual(p1PrimaryFork, {
    status: "not-member",
    branch: PRIMARY_BRANCH,
    tip: PIN_A,
  });
  assert.deepEqual(p1OtherA, {
    status: "member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });
  assert.deepEqual(p1OtherB, {
    status: "not-member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });
  assert.deepEqual(p1OtherFork, {
    status: "not-member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });

  assert.equal(isTrustedCommit(p1PrimaryA), true);
  assert.equal(isTrustedCommit(p1PrimaryB), true);
  assert.equal(isTrustedCommit(p1PrimaryFork), false);
  assert.equal(isTrustedCommit(p1OtherA), true);
  assert.equal(isTrustedCommit(p1OtherB), false);
  assert.equal(isTrustedCommit(p1OtherFork), false);

  assert.deepEqual(fixture.comparisonsSince(p1Start), [
    compareUrl(PRIMARY_REPO, PIN_B, PIN_A),
    compareUrl(PRIMARY_REPO, FORK_ONLY, PIN_A),
    compareUrl(PRIMARY_REPO, FORK_ONLY, PIN_A),
    compareUrl(OTHER_REPO, PIN_A, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
    compareUrl(OTHER_REPO, FORK_ONLY, OTHER_TIP),
    compareUrl(OTHER_REPO, FORK_ONLY, OTHER_TIP),
  ]);

  // Phase 2: after expiry, primary main moves forward to PIN_B.
  // PIN_B is now direct tip equality on primary (no comparison request),
  // while PIN_A ceases to be the tip and requires comparison against PIN_B.
  fixture.advance(MAX_AGE_MS + 1);
  fixture.setPrimaryTip(PIN_B);
  const p2Start = fixture.snapshotCalls();
  const p2PrimaryB = await fixture.check(PRIMARY_REPO, PIN_B);
  const p2PrimaryA = await fixture.check(PRIMARY_REPO, PIN_A);
  const p2PrimaryFork = await fixture.check(PRIMARY_REPO, FORK_ONLY);
  const p2OtherB = await fixture.check(OTHER_REPO, PIN_B);
  const p2OtherA = await fixture.check(OTHER_REPO, PIN_A);

  assert.deepEqual(p2PrimaryB, {
    status: "member",
    branch: PRIMARY_BRANCH,
    tip: PIN_B,
  });
  assert.deepEqual(p2PrimaryA, {
    status: "member",
    branch: PRIMARY_BRANCH,
    tip: PIN_B,
  });
  assert.deepEqual(p2PrimaryFork, {
    status: "not-member",
    branch: PRIMARY_BRANCH,
    tip: PIN_B,
  });
  assert.deepEqual(p2OtherB, {
    status: "not-member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });
  assert.deepEqual(p2OtherA, {
    status: "member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });

  assert.equal(isTrustedCommit(p2PrimaryB), true);
  assert.equal(isTrustedCommit(p2PrimaryA), true);
  assert.equal(isTrustedCommit(p2PrimaryFork), false);
  assert.equal(isTrustedCommit(p2OtherB), false);
  assert.equal(isTrustedCommit(p2OtherA), true);

  assert.deepEqual(fixture.comparisonsSince(p2Start), [
    compareUrl(PRIMARY_REPO, PIN_A, PIN_B),
    compareUrl(PRIMARY_REPO, FORK_ONLY, PIN_B),
    compareUrl(PRIMARY_REPO, FORK_ONLY, PIN_B),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_A, OTHER_TIP),
  ]);

  // Phase 3: after expiry, primary refresh is unavailable.
  // Unavailable evidence must never count as success and emits no comparisons
  // for primary; the independent repository keeps its own trunk evidence.
  fixture.advance(MAX_AGE_MS + 1);
  fixture.setPrimaryUnavailable(true);
  const p3Start = fixture.snapshotCalls();
  const p3PrimaryA = await fixture.check(PRIMARY_REPO, PIN_A);
  const p3PrimaryB = await fixture.check(PRIMARY_REPO, PIN_B);
  const p3PrimaryFork = await fixture.check(PRIMARY_REPO, FORK_ONLY);
  const p3OtherA = await fixture.check(OTHER_REPO, PIN_A);
  const p3OtherB = await fixture.check(OTHER_REPO, PIN_B);

  for (const result of [p3PrimaryA, p3PrimaryB, p3PrimaryFork]) {
    assert.deepEqual(result, { status: "unknown", reason: "offline" });
    assert.equal(isTrustedCommit(result), false);
  }
  assert.deepEqual(p3OtherA, {
    status: "member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });
  assert.deepEqual(p3OtherB, {
    status: "not-member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });
  assert.equal(isTrustedCommit(p3OtherA), true);
  assert.equal(isTrustedCommit(p3OtherB), false);

  assert.deepEqual(fixture.comparisonsSince(p3Start), [
    compareUrl(OTHER_REPO, PIN_A, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
  ]);

  // Phase 4: after expiry and recovery, primary main returns to PIN_A.
  // PIN_A returns to direct tip equality on primary while PIN_B requires
  // historical comparison against PIN_A again.
  fixture.advance(MAX_AGE_MS + 1);
  fixture.setPrimaryUnavailable(false);
  fixture.setPrimaryTip(PIN_A);
  const p4Start = fixture.snapshotCalls();
  const p4PrimaryA = await fixture.check(PRIMARY_REPO, PIN_A);
  const p4PrimaryB = await fixture.check(PRIMARY_REPO, PIN_B);
  const p4PrimaryFork = await fixture.check(PRIMARY_REPO, FORK_ONLY);
  const p4OtherA = await fixture.check(OTHER_REPO, PIN_A);
  const p4OtherB = await fixture.check(OTHER_REPO, PIN_B);

  assert.deepEqual(p4PrimaryA, {
    status: "member",
    branch: PRIMARY_BRANCH,
    tip: PIN_A,
  });
  assert.deepEqual(p4PrimaryB, {
    status: "member",
    branch: PRIMARY_BRANCH,
    tip: PIN_A,
  });
  assert.deepEqual(p4PrimaryFork, {
    status: "not-member",
    branch: PRIMARY_BRANCH,
    tip: PIN_A,
  });
  assert.deepEqual(p4OtherA, {
    status: "member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });
  assert.deepEqual(p4OtherB, {
    status: "not-member",
    branch: OTHER_BRANCH,
    tip: OTHER_TIP,
  });

  assert.equal(isTrustedCommit(p4PrimaryA), true);
  assert.equal(isTrustedCommit(p4PrimaryB), true);
  assert.equal(isTrustedCommit(p4PrimaryFork), false);
  assert.equal(isTrustedCommit(p4OtherA), true);
  assert.equal(isTrustedCommit(p4OtherB), false);

  assert.deepEqual(fixture.comparisonsSince(p4Start), [
    compareUrl(PRIMARY_REPO, PIN_B, PIN_A),
    compareUrl(PRIMARY_REPO, FORK_ONLY, PIN_A),
    compareUrl(PRIMARY_REPO, FORK_ONLY, PIN_A),
    compareUrl(OTHER_REPO, PIN_A, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
    compareUrl(OTHER_REPO, PIN_B, OTHER_TIP),
  ]);
});

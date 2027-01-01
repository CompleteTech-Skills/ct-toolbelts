import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";
import { explainCrossBeltCoverage } from "../packages/core/src/membership-cross-belt-coverage.ts";
import { countMembershipRequests } from "../packages/core/src/membership-request-cost.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";

const SHARED_REPO = "example-org/shared";
const MIRROR_REPO = "other-org/mirror";
const CLEAN_REPO = "example-org/clean";

const SHARED_COMMIT = "a".repeat(40);
const CLEAN_COMMIT = "c".repeat(40);
const TIP_1 = "1".repeat(40);
const TIP_2 = "2".repeat(40);
const NOW = 1_700_000_000_000;

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function json(status, value, headers = {}) {
  return new Response(JSON.stringify(value), { status, headers });
}

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return value;
}

function snapshot(value) {
  return structuredClone(value);
}

function createFixtureTransport(behaviors) {
  return async (input) => {
    const url = String(input);
    const { pathname } = new URL(url);

    for (const [repo, handler] of Object.entries(behaviors)) {
      if (pathname === `/repos/${repo}`) {
        return handler.repository(url);
      }
      if (pathname.startsWith(`/repos/${repo}/branches/`)) {
        return handler.branch(url);
      }
      if (pathname.startsWith(`/repos/${repo}/compare/`)) {
        return handler.comparison(url);
      }
    }

    throw new Error(`Unexpected fixture request: ${url}`);
  };
}

function memberBehavior(repo, tip) {
  return {
    repository: () => json(200, { full_name: repo, default_branch: "main" }),
    branch: () => json(200, { commit: { sha: tip } }),
    comparison: () =>
      json(200, {
        status: "ahead",
        ahead_by: 2,
        behind_by: 0,
        merge_base_commit: { sha: SHARED_COMMIT },
      }),
  };
}

function notMemberBehavior(repo, tip) {
  return {
    repository: () => json(200, { full_name: repo, default_branch: "main" }),
    branch: () => json(200, { commit: { sha: tip } }),
    comparison: () =>
      json(200, {
        status: "behind",
        ahead_by: 0,
        behind_by: 1,
        merge_base_commit: { sha: tip },
      }),
  };
}

test("cross-belt disagreement tracks request counts separately and keeps contradictions and unknowns after partial retry", async () => {
  // belt-alpha sees SHARED_REPO@SHARED_COMMIT as member and CLEAN_REPO@CLEAN_COMMIT as member.
  const alphaTransport = countMembershipRequests(
    createFixtureTransport({
      [SHARED_REPO]: memberBehavior(SHARED_REPO, TIP_1),
      [CLEAN_REPO]: memberBehavior(CLEAN_REPO, CLEAN_COMMIT),
    }),
  );
  const alphaEvidence = await collectBeltCommitEvidence(
    [
      skill("alpha-one", SHARED_REPO, "skills/alpha-one", SHARED_COMMIT),
      skill("alpha-two", SHARED_REPO, "skills/alpha-two", SHARED_COMMIT),
      skill("alpha-clean", CLEAN_REPO, "skills/alpha-clean", CLEAN_COMMIT),
    ],
    createMembershipCheck({ fetch: alphaTransport.fetch, now: () => NOW }),
  );
  assert.deepEqual(alphaTransport.counts, {
    repository: 2,
    branch: 2,
    comparison: 1,
    total: 5,
  });

  // belt-beta sees SHARED_REPO@SHARED_COMMIT as not-member (triggers tip refresh)
  // and MIRROR_REPO@SHARED_COMMIT (same commit text!) as rate-limited unknown.
  const betaTransport = countMembershipRequests(
    createFixtureTransport({
      [SHARED_REPO]: notMemberBehavior(SHARED_REPO, TIP_2),
      [MIRROR_REPO]: {
        repository: () =>
          json(429, { message: "rate limit" }, { "retry-after": "0" }),
        branch: () => {
          throw new Error(
            "branch must not be called when repo is rate-limited",
          );
        },
        comparison: () => {
          throw new Error(
            "comparison must not be called when repo is rate-limited",
          );
        },
      },
    }),
  );
  const betaEvidence = await collectBeltCommitEvidence(
    [
      skill("beta-shared", SHARED_REPO, "skills/beta-shared", SHARED_COMMIT),
      skill("beta-mirror", MIRROR_REPO, "skills/beta-mirror", SHARED_COMMIT),
    ],
    createMembershipCheck({ fetch: betaTransport.fetch, now: () => NOW }),
  );
  assert.deepEqual(betaTransport.counts, {
    repository: 3,
    branch: 2,
    comparison: 2,
    total: 7,
  });

  // belt-gamma sees SHARED_REPO@SHARED_COMMIT as offline unknown.
  const gammaTransport = countMembershipRequests(
    createFixtureTransport({
      [SHARED_REPO]: {
        repository: () => {
          throw new Error("fixture offline");
        },
        branch: () => {
          throw new Error("branch must not be called when repo is offline");
        },
        comparison: () => {
          throw new Error("comparison must not be called when repo is offline");
        },
      },
    }),
  );
  const gammaEvidence = await collectBeltCommitEvidence(
    [skill("gamma-shared", SHARED_REPO, "skills/gamma-shared", SHARED_COMMIT)],
    createMembershipCheck({ fetch: gammaTransport.fetch, now: () => NOW }),
  );
  assert.deepEqual(gammaTransport.counts, {
    repository: 1,
    branch: 0,
    comparison: 0,
    total: 1,
  });

  // Confirm missing answers are never treated as confirmation.
  assert.equal(isTrustedCommit(gammaEvidence.skills[0].membership), false);
  assert.equal(isTrustedCommit(betaEvidence.skills[1].membership), false);
  assert.equal(isTrustedCommit(betaEvidence.skills[0].membership), false);
  assert.equal(isTrustedCommit(alphaEvidence.skills[2].membership), true);

  const initialMap = deepFreeze({
    "belt-alpha": alphaEvidence,
    "belt-beta": betaEvidence,
    "belt-gamma": gammaEvidence,
  });

  const beforeReport = explainCrossBeltCoverage(initialMap, {
    reviewedRevision: { repository: SHARED_REPO, commit: SHARED_COMMIT },
  });

  assert.deepEqual(beforeReport.summary, {
    totalBelts: 3,
    toolsOnlyBeltCount: 0,
    completeBeltCount: 0,
    incompleteBeltCount: 3,
    notMemberBeltCount: 1,
    unknownBeltCount: 2,
    contradictoryBeltCount: 3,
    unresolvedGroupCount: 2,
    notMemberGroupCount: 0,
    unknownGroupCount: 1,
    contradictoryGroupCount: 1,
  });
  assert.deepEqual(beforeReport.incompleteBeltIds, [
    "belt-alpha",
    "belt-beta",
    "belt-gamma",
  ]);
  assert.deepEqual(beforeReport.beltsStillIncompleteAfterReview, [
    "belt-alpha",
    "belt-beta",
    "belt-gamma",
  ]);

  const sharedConflictBefore = beforeReport.contradictoryGroups[0];
  assert.equal(sharedConflictBefore.repository, SHARED_REPO);
  assert.equal(sharedConflictBefore.commit, SHARED_COMMIT);
  assert.equal(sharedConflictBefore.reviewed, true);
  assert.equal(sharedConflictBefore.beltCount, 3);
  assert.equal(sharedConflictBefore.skillCount, 4);
  assert.deepEqual(sharedConflictBefore.affectedSkillPaths, [
    "skills/alpha-one",
    "skills/alpha-two",
    "skills/beta-shared",
    "skills/gamma-shared",
  ]);
  assert.deepEqual(sharedConflictBefore.observations, [
    { status: "member", branch: "main", tip: TIP_1 },
    { status: "not-member", branch: "main", tip: TIP_2 },
    { status: "unknown", reason: "offline" },
  ]);

  // Same commit text in another repository stays an independent unknown group.
  const mirrorUnknownBefore = beforeReport.unknownGroups[0];
  assert.equal(mirrorUnknownBefore.repository, MIRROR_REPO);
  assert.equal(mirrorUnknownBefore.commit, SHARED_COMMIT);
  assert.equal(mirrorUnknownBefore.contradictory, false);
  assert.deepEqual(mirrorUnknownBefore.affectedBeltIds, ["belt-beta"]);
  assert.deepEqual(mirrorUnknownBefore.unknownReasons, ["rate-limited"]);

  // Verify retry subsets before partial retry.
  const alphaRetry = extractMembershipRetrySubset(alphaEvidence, NOW);
  assert.deepEqual(alphaRetry.readyToCheck, []);
  assert.deepEqual(alphaRetry.notMembers, []);

  const betaRetry = extractMembershipRetrySubset(betaEvidence, NOW);
  assert.deepEqual(
    betaRetry.notMembers.map((pin) => [pin.repository, pin.commit]),
    [[SHARED_REPO, SHARED_COMMIT]],
  );
  assert.deepEqual(
    betaRetry.due.map((pin) => [pin.repository, pin.commit]),
    [[MIRROR_REPO, SHARED_COMMIT]],
  );
  assert.deepEqual(
    betaRetry.readyToCheck.map((pin) => [pin.repository, pin.commit]),
    [[MIRROR_REPO, SHARED_COMMIT]],
  );

  const gammaRetry = extractMembershipRetrySubset(gammaEvidence, NOW);
  assert.deepEqual(
    gammaRetry.undated.map((pin) => [pin.repository, pin.commit]),
    [[SHARED_REPO, SHARED_COMMIT]],
  );

  // Partial retry scoped only to SHARED_REPO for belt-gamma.
  const mirrorSnapshotBefore = snapshot(betaEvidence.skills[1].membership);
  const cleanSnapshotBefore = snapshot(alphaEvidence.skills[2].membership);
  const retryTransport = countMembershipRequests(
    createFixtureTransport({
      [SHARED_REPO]: memberBehavior(SHARED_REPO, TIP_1),
      [MIRROR_REPO]: {
        repository: () => {
          throw new Error(
            "mirror repo must not be queried during scoped retry",
          );
        },
        branch: () => {
          throw new Error(
            "mirror repo must not be queried during scoped retry",
          );
        },
        comparison: () => {
          throw new Error(
            "mirror repo must not be queried during scoped retry",
          );
        },
      },
    }),
  );
  const retryCheck = createMembershipCheck({
    fetch: retryTransport.fetch,
    now: () => NOW + 1_000,
  });
  const scopedPins = gammaRetry.readyToCheck.filter(
    (pin) => pin.repository === SHARED_REPO,
  );
  assert.equal(scopedPins.length, 1);

  const gammaRetriedItems = scopedPins.flatMap((pin) =>
    pin.skills.map((ref) =>
      skill(ref.name, pin.repository, ref.path, pin.commit),
    ),
  );
  const gammaAfterRetry = await collectBeltCommitEvidence(
    gammaRetriedItems,
    retryCheck,
  );

  assert.deepEqual(retryTransport.counts, {
    repository: 1,
    branch: 1,
    comparison: 1,
    total: 3,
  });

  // Other repository's evidence and unrelated resolved pin are untouched.
  assert.deepEqual(betaEvidence.skills[1].membership, mirrorSnapshotBefore);
  assert.deepEqual(alphaEvidence.skills[2].membership, cleanSnapshotBefore);

  // Cross-belt coverage after partial retry still reports contradiction and unknown.
  const afterReport = explainCrossBeltCoverage({
    "belt-alpha": alphaEvidence,
    "belt-beta": betaEvidence,
    "belt-gamma": gammaAfterRetry,
  });

  assert.equal(afterReport.summary.completeBeltCount, 0);
  assert.equal(afterReport.summary.incompleteBeltCount, 3);
  assert.equal(afterReport.summary.contradictoryGroupCount, 1);
  assert.equal(afterReport.summary.unknownGroupCount, 1);

  const sharedConflictAfter = afterReport.contradictoryGroups[0];
  assert.equal(sharedConflictAfter.repository, SHARED_REPO);
  assert.equal(sharedConflictAfter.commit, SHARED_COMMIT);
  assert.deepEqual(sharedConflictAfter.observations, [
    { status: "member", branch: "main", tip: TIP_1 },
    { status: "not-member", branch: "main", tip: TIP_2 },
  ]);
  assert.equal(afterReport.unknownGroups[0].repository, MIRROR_REPO);
  assert.equal(afterReport.unknownGroups[0].commit, SHARED_COMMIT);
  assert.deepEqual(afterReport.unknownGroups[0].unknownReasons, [
    "rate-limited",
  ]);
});

test("scoped retry returning missing answer never confirms membership or alters other repositories", async () => {
  const sharedTransport = countMembershipRequests(
    createFixtureTransport({
      [SHARED_REPO]: memberBehavior(SHARED_REPO, TIP_1),
      [CLEAN_REPO]: memberBehavior(CLEAN_REPO, CLEAN_COMMIT),
      [MIRROR_REPO]: {
        repository: () => {
          throw new Error("fixture offline");
        },
        branch: () => {
          throw new Error("branch must not be called when repo is offline");
        },
        comparison: () => {
          throw new Error("comparison must not be called when repo is offline");
        },
      },
    }),
  );

  const initialEvidence = await collectBeltCommitEvidence(
    [
      skill("shared-a", SHARED_REPO, "skills/shared-a", SHARED_COMMIT),
      skill("shared-b", SHARED_REPO, "skills/shared-b", SHARED_COMMIT),
      skill("mirror-a", MIRROR_REPO, "skills/mirror-a", SHARED_COMMIT),
      skill("clean-a", CLEAN_REPO, "skills/clean-a", CLEAN_COMMIT),
    ],
    createMembershipCheck({ fetch: sharedTransport.fetch, now: () => NOW }),
  );

  assert.deepEqual(sharedTransport.counts, {
    repository: 3,
    branch: 2,
    comparison: 1,
    total: 6,
  });

  const sharedBefore = snapshot(
    initialEvidence.skills.filter((s) => s.repository === SHARED_REPO),
  );
  const cleanBefore = snapshot(
    initialEvidence.skills.filter((s) => s.repository === CLEAN_REPO),
  );

  const subset = extractMembershipRetrySubset(initialEvidence, NOW);
  assert.deepEqual(
    subset.readyToCheck.map((pin) => [pin.repository, pin.commit]),
    [[MIRROR_REPO, SHARED_COMMIT]],
  );

  // Scoped retry against MIRROR_REPO returns 404 (not-found).
  const mirrorRetryTransport = countMembershipRequests(
    createFixtureTransport({
      [MIRROR_REPO]: {
        repository: () => json(404, { message: "Not Found" }),
        branch: () => {
          throw new Error("branch must not be called on 404");
        },
        comparison: () => {
          throw new Error("comparison must not be called on 404");
        },
      },
      [SHARED_REPO]: {
        repository: () => {
          throw new Error(
            "shared repo must not be queried during mirror retry",
          );
        },
        branch: () => {
          throw new Error(
            "shared repo must not be queried during mirror retry",
          );
        },
        comparison: () => {
          throw new Error(
            "shared repo must not be queried during mirror retry",
          );
        },
      },
    }),
  );

  const mirrorRetryEvidence = await collectBeltCommitEvidence(
    subset.readyToCheck.flatMap((pin) =>
      pin.skills.map((ref) =>
        skill(ref.name, pin.repository, ref.path, pin.commit),
      ),
    ),
    createMembershipCheck({
      fetch: mirrorRetryTransport.fetch,
      now: () => NOW + 5_000,
    }),
  );

  assert.deepEqual(mirrorRetryTransport.counts, {
    repository: 1,
    branch: 0,
    comparison: 0,
    total: 1,
  });
  assert.equal(mirrorRetryEvidence.status, "unknown");
  assert.deepEqual(mirrorRetryEvidence.skills[0].membership, {
    status: "unknown",
    reason: "not-found",
  });
  assert.equal(
    isTrustedCommit(mirrorRetryEvidence.skills[0].membership),
    false,
  );

  const coverage = explainCrossBeltCoverage({
    "main-belt": initialEvidence,
    "mirror-retry": mirrorRetryEvidence,
  });
  assert.equal(coverage.summary.completeBeltCount, 0);
  assert.equal(coverage.summary.contradictoryGroupCount, 0);
  assert.equal(coverage.summary.unknownGroupCount, 1);
  const mirrorGroup = coverage.unknownGroups[0];
  assert.equal(mirrorGroup.repository, MIRROR_REPO);
  assert.equal(mirrorGroup.commit, SHARED_COMMIT);
  assert.deepEqual(mirrorGroup.unknownReasons, ["not-found", "offline"]);

  // Other repositories' observations did not change.
  assert.deepEqual(
    initialEvidence.skills.filter((s) => s.repository === SHARED_REPO),
    sharedBefore,
  );
  assert.deepEqual(
    initialEvidence.skills.filter((s) => s.repository === CLEAN_REPO),
    cleanBefore,
  );
});

test("shared membership check reduces repeated repository and branch requests across conflicting belts", async () => {
  const belts = [
    [
      skill("one", SHARED_REPO, "skills/one", SHARED_COMMIT),
      skill("two", SHARED_REPO, "skills/two", SHARED_COMMIT),
      skill("clean", CLEAN_REPO, "skills/clean", CLEAN_COMMIT),
    ],
    [
      skill("three", SHARED_REPO, "skills/three", SHARED_COMMIT),
      skill("mirror", MIRROR_REPO, "skills/mirror", SHARED_COMMIT),
    ],
  ];

  async function collect(mode) {
    const transport = countMembershipRequests(
      createFixtureTransport({
        [SHARED_REPO]: memberBehavior(SHARED_REPO, TIP_1),
        [CLEAN_REPO]: memberBehavior(CLEAN_REPO, CLEAN_COMMIT),
        [MIRROR_REPO]: {
          repository: () => json(503, { message: "unavailable" }),
          branch: () => {
            throw new Error("branch must not be called on 503");
          },
          comparison: () => {
            throw new Error("comparison must not be called on 503");
          },
        },
      }),
    );
    const sharedCheck = createMembershipCheck({
      fetch: transport.fetch,
      now: () => NOW,
    });
    const evidence = [];
    for (const items of belts) {
      const check =
        mode === "shared"
          ? sharedCheck
          : createMembershipCheck({
              fetch: transport.fetch,
              now: () => NOW,
            });
      evidence.push(await collectBeltCommitEvidence(items, check));
    }
    return { evidence, counts: transport.counts };
  }

  const fresh = await collect("fresh");
  const shared = await collect("shared");

  assert.deepEqual(shared.evidence, fresh.evidence);
  assert.deepEqual(fresh.counts, {
    repository: 4,
    branch: 3,
    comparison: 2,
    total: 9,
  });
  assert.deepEqual(shared.counts, {
    repository: 3,
    branch: 2,
    comparison: 2,
    total: 7,
  });

  // Verify the unrelated resolved pin never appears in the retry subset.
  const retryBelt0 = extractMembershipRetrySubset(shared.evidence[0], NOW);
  assert.deepEqual(retryBelt0.readyToCheck, []);
  const retryBelt1 = extractMembershipRetrySubset(shared.evidence[1], NOW);
  assert.deepEqual(
    retryBelt1.readyToCheck.map((pin) => [pin.repository, pin.commit]),
    [[MIRROR_REPO, SHARED_COMMIT]],
  );
  assert.equal(isTrustedCommit(shared.evidence[1].skills[1].membership), false);
});

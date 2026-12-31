import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const COMMIT_E = "e".repeat(40);
const TIP_A = "1".repeat(40);
const TIP_B = "2".repeat(40);

const NOW = 1_700_000_000_000;

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function tool(server) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
  };
}

test("mixed belt separates members, definitive non-members, due, undated, and deferred unknowns", async () => {
  const items = [
    skill("ok-one", "example-org/ok-repo", "skills/ok-one", COMMIT_A),
    tool("helper"),
    skill("bad-one", "example-org/bad-repo", "skills/bad-one", COMMIT_B),
    skill("due-one", "example-org/due-repo", "skills/due-one", COMMIT_C),
    skill(
      "undated-one",
      "example-org/undated-repo",
      "skills/undated-one",
      COMMIT_D,
    ),
    skill(
      "deferred-one",
      "example-org/deferred-repo",
      "skills/deferred-one",
      COMMIT_E,
    ),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      switch (repository) {
        case "example-org/ok-repo":
          return { status: "member", branch: "main", tip: TIP_A };
        case "example-org/bad-repo":
          return { status: "not-member", branch: "main", tip: TIP_B };
        case "example-org/due-repo":
          return {
            status: "unknown",
            reason: "rate-limited",
            retryAt: NOW,
          };
        case "example-org/undated-repo":
          return { status: "unknown", reason: "offline" };
        case "example-org/deferred-repo":
          return {
            status: "unknown",
            reason: "rate-limited",
            retryAt: NOW + 60_000,
          };
        default:
          throw new Error(`unexpected repository: ${repository}`);
      }
    },
  );

  const subset = extractMembershipRetrySubset(evidence, NOW);

  assert.equal(subset.now, NOW);
  assert.deepEqual(subset.notMembers, [
    {
      repository: "example-org/bad-repo",
      commit: COMMIT_B,
      membership: { status: "not-member", branch: "main", tip: TIP_B },
      skills: [{ index: 2, name: "bad-one", path: "skills/bad-one" }],
    },
  ]);
  assert.deepEqual(subset.due, [
    {
      repository: "example-org/due-repo",
      commit: COMMIT_C,
      membership: { status: "unknown", reason: "rate-limited", retryAt: NOW },
      skills: [{ index: 3, name: "due-one", path: "skills/due-one" }],
    },
  ]);
  assert.deepEqual(subset.undated, [
    {
      repository: "example-org/undated-repo",
      commit: COMMIT_D,
      membership: { status: "unknown", reason: "offline" },
      skills: [{ index: 4, name: "undated-one", path: "skills/undated-one" }],
    },
  ]);
  assert.deepEqual(subset.deferred, [
    {
      repository: "example-org/deferred-repo",
      commit: COMMIT_E,
      membership: {
        status: "unknown",
        reason: "rate-limited",
        retryAt: NOW + 60_000,
      },
      skills: [{ index: 5, name: "deferred-one", path: "skills/deferred-one" }],
    },
  ]);
  assert.deepEqual(
    subset.readyToCheck.map((entry) => [entry.repository, entry.commit]),
    [
      ["example-org/due-repo", COMMIT_C],
      ["example-org/undated-repo", COMMIT_D],
    ],
  );
});

test("duplicate pins across several folders are grouped once and preserve indexes, names, and paths", async () => {
  const items = [
    skill(
      "alpha",
      "github.com/Example-Org/Shared",
      "skills/alpha",
      COMMIT_A.toUpperCase(),
    ),
    tool("lint"),
    skill("beta", "example-org/shared", "skills/beta", COMMIT_A),
    skill("gamma", "GITHUB.COM/example-org/SHARED", "nested/gamma", COMMIT_A),
    skill("other-repo", "other-org/shared", "skills/other", COMMIT_A),
    skill("other-commit", "example-org/shared", "skills/other-c", COMMIT_B),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      if (repository === "example-org/shared" && commit === COMMIT_A) {
        return { status: "unknown", reason: "offline" };
      }
      if (repository === "other-org/shared") {
        return { status: "unknown", reason: "not-found" };
      }
      return { status: "not-member", branch: "trunk", tip: TIP_A };
    },
  );

  const subset = extractMembershipRetrySubset(evidence, NOW);

  assert.equal(subset.undated.length, 2);
  assert.deepEqual(subset.undated[0], {
    repository: "example-org/shared",
    commit: COMMIT_A,
    membership: { status: "unknown", reason: "offline" },
    skills: [
      { index: 0, name: "alpha", path: "skills/alpha" },
      { index: 2, name: "beta", path: "skills/beta" },
      { index: 3, name: "gamma", path: "nested/gamma" },
    ],
  });
  assert.deepEqual(subset.undated[1], {
    repository: "other-org/shared",
    commit: COMMIT_A,
    membership: { status: "unknown", reason: "not-found" },
    skills: [{ index: 4, name: "other-repo", path: "skills/other" }],
  });
  assert.deepEqual(subset.notMembers, [
    {
      repository: "example-org/shared",
      commit: COMMIT_B,
      membership: { status: "not-member", branch: "trunk", tip: TIP_A },
      skills: [{ index: 5, name: "other-commit", path: "skills/other-c" }],
    },
  ]);

  // Mutating returned objects does not mutate input evidence or sibling arrays.
  subset.undated[0].membership.reason = "moved";
  subset.undated[0].skills[0].name = "changed";
  assert.equal(evidence.skills[0].membership.reason, "offline");
  assert.equal(evidence.skills[0].name, "alpha");
  assert.equal(subset.readyToCheck[0].membership.reason, "offline");
  assert.equal(subset.readyToCheck[0].skills[0].name, "alpha");
});

test("explicit clock classifies retryAt before, equal to, and after now", async () => {
  const items = [
    skill("past", "org/past", "skills/past", COMMIT_A),
    skill("exact", "org/exact", "skills/exact", COMMIT_B),
    skill("future", "org/future", "skills/future", COMMIT_C),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "org/past") {
        return { status: "unknown", reason: "rate-limited", retryAt: NOW - 1 };
      }
      if (repository === "org/exact") {
        return { status: "unknown", reason: "rate-limited", retryAt: NOW };
      }
      return { status: "unknown", reason: "rate-limited", retryAt: NOW + 1 };
    },
  );

  const atNow = extractMembershipRetrySubset(evidence, NOW);
  assert.deepEqual(
    atNow.due.map((entry) => entry.repository),
    ["org/past", "org/exact"],
  );
  assert.deepEqual(
    atNow.deferred.map((entry) => entry.repository),
    ["org/future"],
  );

  const later = extractMembershipRetrySubset(evidence, NOW + 1);
  assert.deepEqual(
    later.due.map((entry) => entry.repository),
    ["org/past", "org/exact", "org/future"],
  );
  assert.equal(later.deferred.length, 0);
});

test("tool-only and empty belts return empty retry subsets", async () => {
  for (const items of [[], [tool("server-one"), tool("server-two")]]) {
    const evidence = await collectBeltCommitEvidence(items, async () => {
      throw new Error("should not be called");
    });
    assert.deepEqual(extractMembershipRetrySubset(evidence, NOW), {
      now: NOW,
      notMembers: [],
      due: [],
      undated: [],
      deferred: [],
      readyToCheck: [],
    });
  }
});

test("second independently collected snapshot with fewer unknowns does not keep old positive answers", async () => {
  const items = [
    skill("first", "example-org/first", "skills/first", COMMIT_A),
    skill("second", "example-org/second", "skills/second", COMMIT_B),
    skill("third", "example-org/third", "skills/third", COMMIT_C),
  ];

  // Snapshot 1: first is member, second and third are unknown.
  const firstSnapshot = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "example-org/first") {
        return { status: "member", branch: "main", tip: TIP_A };
      }
      if (repository === "example-org/second") {
        return {
          status: "unknown",
          reason: "rate-limited",
          retryAt: NOW + 30_000,
        };
      }
      return { status: "unknown", reason: "offline" };
    },
  );

  const firstSubset = extractMembershipRetrySubset(firstSnapshot, NOW);
  assert.equal(firstSubset.due.length, 0);
  assert.equal(firstSubset.undated.length, 1);
  assert.equal(firstSubset.deferred.length, 1);
  assert.equal(firstSubset.notMembers.length, 0);

  // Snapshot 2 collected independently later: fewer unknowns overall,
  // second resolved to member, third still unknown, and first changed to not-member.
  const secondSnapshot = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "example-org/first") {
        return { status: "not-member", branch: "main", tip: TIP_B };
      }
      if (repository === "example-org/second") {
        return { status: "member", branch: "main", tip: TIP_A };
      }
      return { status: "unknown", reason: "offline" };
    },
  );

  const secondSubset = extractMembershipRetrySubset(
    secondSnapshot,
    NOW + 30_000,
  );
  assert.equal(secondSubset.due.length, 0);
  assert.equal(secondSubset.deferred.length, 0);
  assert.deepEqual(
    secondSubset.undated.map((entry) => entry.repository),
    ["example-org/third"],
  );
  assert.deepEqual(
    secondSubset.notMembers.map((entry) => entry.repository),
    ["example-org/first"],
  );
});

test("malformed membership entries are normalized to undated unknown and never dropped as members", () => {
  const evidence = {
    status: "unknown",
    checkedGroups: 2,
    memberCount: 0,
    notMemberCount: 0,
    unknownCount: 2,
    groups: [],
    skills: [
      {
        index: 0,
        name: "bad-member",
        repo: "example-org/one",
        repository: "example-org/one",
        path: "skills/one",
        commit: COMMIT_A,
        fullCommit: COMMIT_A,
        membership: { status: "member" },
      },
      {
        index: 1,
        name: "bad-retry",
        repo: "example-org/two",
        repository: "example-org/two",
        path: "skills/two",
        commit: COMMIT_B,
        fullCommit: COMMIT_B,
        membership: {
          status: "unknown",
          reason: "rate-limited",
          retryAt: Number.NaN,
        },
      },
    ],
  };

  const subset = extractMembershipRetrySubset(evidence, NOW);
  assert.equal(subset.notMembers.length, 0);
  assert.equal(subset.due.length, 0);
  assert.equal(subset.deferred.length, 0);
  assert.deepEqual(subset.undated, [
    {
      repository: "example-org/one",
      commit: COMMIT_A,
      membership: { status: "unknown", reason: "invalid-response" },
      skills: [{ index: 0, name: "bad-member", path: "skills/one" }],
    },
    {
      repository: "example-org/two",
      commit: COMMIT_B,
      membership: { status: "unknown", reason: "rate-limited" },
      skills: [{ index: 1, name: "bad-retry", path: "skills/two" }],
    },
  ]);
});

test("conflicting duplicate entries keep the stricter non-member or unknown status", () => {
  const evidence = {
    status: "has-not-member",
    checkedGroups: 1,
    memberCount: 1,
    notMemberCount: 1,
    unknownCount: 1,
    groups: [],
    skills: [
      {
        index: 0,
        name: "claimed-member",
        repo: "example-org/shared",
        repository: "example-org/shared",
        path: "skills/a",
        commit: COMMIT_A,
        fullCommit: COMMIT_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
      {
        index: 1,
        name: "seen-unknown",
        repo: "example-org/shared",
        repository: "example-org/shared",
        path: "skills/b",
        commit: COMMIT_A,
        fullCommit: COMMIT_A,
        membership: { status: "unknown", reason: "offline" },
      },
      {
        index: 2,
        name: "seen-not-member",
        repo: "example-org/shared",
        repository: "example-org/shared",
        path: "skills/c",
        commit: COMMIT_A,
        fullCommit: COMMIT_A,
        membership: { status: "not-member", branch: "main", tip: TIP_B },
      },
    ],
  };

  const subset = extractMembershipRetrySubset(evidence, NOW);
  assert.equal(subset.due.length, 0);
  assert.equal(subset.undated.length, 0);
  assert.equal(subset.deferred.length, 0);
  assert.deepEqual(subset.notMembers, [
    {
      repository: "example-org/shared",
      commit: COMMIT_A,
      membership: { status: "not-member", branch: "main", tip: TIP_B },
      skills: [
        { index: 0, name: "claimed-member", path: "skills/a" },
        { index: 1, name: "seen-unknown", path: "skills/b" },
        { index: 2, name: "seen-not-member", path: "skills/c" },
      ],
    },
  ]);
});

test("invalid inputs and non-finite clocks reject with TypeError", () => {
  const emptyEvidence = {
    status: "no-skills",
    checkedGroups: 0,
    skills: [],
    groups: [],
    memberCount: 0,
    notMemberCount: 0,
    unknownCount: 0,
  };

  assert.throws(() => extractMembershipRetrySubset(null, NOW), TypeError);
  assert.throws(() => extractMembershipRetrySubset({}, NOW), TypeError);
  assert.throws(
    () => extractMembershipRetrySubset(emptyEvidence, Number.NaN),
    TypeError,
  );
  assert.throws(
    () => extractMembershipRetrySubset(emptyEvidence, Number.POSITIVE_INFINITY),
    TypeError,
  );
  assert.throws(
    () => extractMembershipRetrySubset(emptyEvidence, "2026-01-01"),
    TypeError,
  );
  assert.throws(
    () =>
      extractMembershipRetrySubset(
        {
          ...emptyEvidence,
          skills: [
            {
              index: 0,
              name: "short",
              repo: "example-org/repo",
              repository: "example-org/repo",
              path: "skills/short",
              commit: "abcdef",
              fullCommit: "abcdef",
              membership: { status: "unknown", reason: "offline" },
            },
          ],
        },
        NOW,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      extractMembershipRetrySubset(
        {
          ...emptyEvidence,
          skills: [
            {
              index: 0,
              name: "bad-repo",
              repo: "not a repo",
              repository: "not a repo",
              path: "skills/bad",
              commit: COMMIT_A,
              fullCommit: COMMIT_A,
              membership: { status: "unknown", reason: "offline" },
            },
          ],
        },
        NOW,
      ),
    TypeError,
  );
});

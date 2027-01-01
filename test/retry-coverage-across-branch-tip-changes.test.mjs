import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { summarizeMembershipBranchEvidence } from "../packages/core/src/membership-branch-evidence-summary.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const TIP_OLD = "1".repeat(40);
const TIP_NEW = "2".repeat(40);
const NOW = 1_800_000_000_000;

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

const ITEMS = [
  skill("alpha-a-one", "example-org/alpha", "skills/one", COMMIT_A),
  skill("alpha-a-two", "example-org/alpha", "skills/two", COMMIT_A),
  skill("alpha-b", "example-org/alpha", "skills/three", COMMIT_B),
  skill("alpha-c", "example-org/alpha", "skills/four", COMMIT_C),
  skill("alpha-d", "example-org/alpha", "skills/five", COMMIT_D),
  skill("beta-a", "other-org/beta", "skills/six", COMMIT_A),
];

const key = (repository, commit) => `${repository}@${commit}`;

test("retry selection and branch summaries track explicit answers across tip changes", async () => {
  const firstCalls = [];
  const initial = await collectBeltCommitEvidence(
    ITEMS,
    async (repository, commit) => {
      firstCalls.push(key(repository, commit));
      if (repository === "example-org/alpha" && commit === COMMIT_A) {
        return { status: "member", branch: "main", tip: TIP_OLD };
      }
      if (repository === "example-org/alpha" && commit === COMMIT_B) {
        return { status: "unknown", reason: "rate-limited", retryAt: NOW };
      }
      if (repository === "example-org/alpha" && commit === COMMIT_C) {
        return { status: "unknown", reason: "offline" };
      }
      if (repository === "example-org/alpha" && commit === COMMIT_D) {
        return { status: "not-member", branch: "main", tip: TIP_OLD };
      }
      return { status: "unknown", reason: "rate-limited", retryAt: NOW };
    },
  );

  assert.deepEqual(firstCalls, [
    key("example-org/alpha", COMMIT_A),
    key("example-org/alpha", COMMIT_B),
    key("example-org/alpha", COMMIT_C),
    key("example-org/alpha", COMMIT_D),
    key("other-org/beta", COMMIT_A),
  ]);

  const initialRetries = extractMembershipRetrySubset(initial, NOW);
  assert.deepEqual(
    initialRetries.notMembers.map(({ repository, commit, skills }) => [
      repository,
      commit,
      skills.map(({ index }) => index),
    ]),
    [["example-org/alpha", COMMIT_D, [4]]],
  );
  assert.deepEqual(
    initialRetries.due.map(({ repository, commit, skills }) => [
      repository,
      commit,
      skills.map(({ index }) => index),
    ]),
    [
      ["example-org/alpha", COMMIT_B, [2]],
      ["other-org/beta", COMMIT_A, [5]],
    ],
  );
  assert.deepEqual(
    initialRetries.undated.map(({ repository, commit }) => [
      repository,
      commit,
    ]),
    [["example-org/alpha", COMMIT_C]],
  );
  assert.deepEqual(
    initialRetries.readyToCheck.map(({ repository, commit }) =>
      key(repository, commit),
    ),
    [
      key("example-org/alpha", COMMIT_B),
      key("example-org/alpha", COMMIT_C),
      key("other-org/beta", COMMIT_A),
    ],
  );

  const retryCalls = [];
  const retryAnswers = new Map();
  for (const pin of initialRetries.readyToCheck) {
    retryCalls.push(key(pin.repository, pin.commit));
    if (pin.repository === "example-org/alpha" && pin.commit === COMMIT_B) {
      retryAnswers.set(key(pin.repository, pin.commit), {
        status: "member",
        branch: "main",
        tip: TIP_NEW,
      });
    } else if (pin.repository === "other-org/beta") {
      retryAnswers.set(key(pin.repository, pin.commit), {
        status: "not-member",
        branch: "trunk",
        tip: TIP_NEW,
      });
    } else {
      retryAnswers.set(key(pin.repository, pin.commit), {
        status: "unknown",
        reason: "offline",
      });
    }
  }
  assert.deepEqual(
    retryCalls,
    initialRetries.readyToCheck.map(({ repository, commit }) =>
      key(repository, commit),
    ),
  );

  const refreshedSkills = initial.skills.map((entry) => ({
    ...entry,
    membership:
      retryAnswers.get(key(entry.repository, entry.fullCommit)) ??
      entry.membership,
  }));
  const refreshed = {
    ...initial,
    skills: refreshedSkills,
    groups: initial.groups.map((group) => ({
      ...group,
      membership:
        retryAnswers.get(key(group.repository, group.commit)) ??
        group.membership,
    })),
    memberCount: refreshedSkills.filter(
      ({ membership }) => membership.status === "member",
    ).length,
    notMemberCount: refreshedSkills.filter(
      ({ membership }) => membership.status === "not-member",
    ).length,
    unknownCount: refreshedSkills.filter(
      ({ membership }) => membership.status === "unknown",
    ).length,
    status: refreshedSkills.some(
      ({ membership }) => membership.status === "not-member",
    )
      ? "has-not-member"
      : refreshedSkills.some(
            ({ membership }) => membership.status === "unknown",
          )
        ? "unknown"
        : "all-members",
  };

  assert.deepEqual(summarizeMembershipBranchEvidence(refreshed), [
    {
      repository: "example-org/alpha",
      hasDifferentTips: true,
      observations: [
        {
          branch: "main",
          tip: TIP_OLD,
          skills: [
            {
              index: 0,
              name: "alpha-a-one",
              path: "skills/one",
              commit: COMMIT_A,
              fullCommit: COMMIT_A,
              status: "member",
            },
            {
              index: 1,
              name: "alpha-a-two",
              path: "skills/two",
              commit: COMMIT_A,
              fullCommit: COMMIT_A,
              status: "member",
            },
            {
              index: 4,
              name: "alpha-d",
              path: "skills/five",
              commit: COMMIT_D,
              fullCommit: COMMIT_D,
              status: "not-member",
            },
          ],
        },
        {
          branch: "main",
          tip: TIP_NEW,
          skills: [
            {
              index: 2,
              name: "alpha-b",
              path: "skills/three",
              commit: COMMIT_B,
              fullCommit: COMMIT_B,
              status: "member",
            },
          ],
        },
      ],
      unknown: [
        {
          reason: "offline",
          skills: [
            {
              index: 3,
              name: "alpha-c",
              path: "skills/four",
              commit: COMMIT_C,
              fullCommit: COMMIT_C,
            },
          ],
        },
      ],
    },
    {
      repository: "other-org/beta",
      hasDifferentTips: false,
      observations: [
        {
          branch: "trunk",
          tip: TIP_NEW,
          skills: [
            {
              index: 5,
              name: "beta-a",
              path: "skills/six",
              commit: COMMIT_A,
              fullCommit: COMMIT_A,
              status: "not-member",
            },
          ],
        },
      ],
      unknown: [],
    },
  ]);

  const laterRetries = extractMembershipRetrySubset(refreshed, NOW);
  assert.deepEqual(
    laterRetries.notMembers.map(({ repository, commit, skills }) => [
      repository,
      commit,
      skills.map(({ index }) => index),
    ]),
    [
      ["example-org/alpha", COMMIT_D, [4]],
      ["other-org/beta", COMMIT_A, [5]],
    ],
  );
  assert.deepEqual(
    laterRetries.undated.map(({ repository, commit }) => [repository, commit]),
    [["example-org/alpha", COMMIT_C]],
  );
  assert.deepEqual(
    laterRetries.readyToCheck.map(({ repository, commit }) =>
      key(repository, commit),
    ),
    [key("example-org/alpha", COMMIT_C)],
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";

const REVISION_A = "a".repeat(40);
const REVISION_B = "b".repeat(40);
const TIP_A = "1".repeat(40);
const TIP_B = "2".repeat(40);

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function observed(evidence) {
  return {
    status: evidence.status,
    checkedGroups: evidence.checkedGroups,
    memberCount: evidence.memberCount,
    notMemberCount: evidence.notMemberCount,
    unknownCount: evidence.unknownCount,
    groups: evidence.groups.map(
      ({ repository, commit, membership, skillCount }) => ({
        repository,
        commit,
        membership,
        skillCount,
      }),
    ),
    skills: evidence.skills.map(({ name, repository, commit, membership }) => ({
      name,
      repository,
      commit,
      membership,
    })),
  };
}

test("pin swaps recheck repository and commit, preserve per-folder outcomes, and retry unavailable evidence", async () => {
  const mainRepo = "example-org/shared-skills";
  const otherRepo = "example-org/other-skills";
  const initial = [
    skill("folder-one", mainRepo, "skills/one", REVISION_A),
    skill("folder-two", mainRepo, "skills/two", REVISION_B),
    skill("folder-one-copy", mainRepo, "skills/one-copy", REVISION_A),
    skill("other-repository", otherRepo, "skills/other", REVISION_A),
  ];
  const swapped = [
    skill("folder-two", mainRepo, "skills/two", REVISION_A),
    skill("folder-one", mainRepo, "skills/one", REVISION_B),
    skill("folder-two-copy", mainRepo, "skills/two-copy", REVISION_A),
    skill("other-repository", otherRepo, "skills/other", REVISION_A),
  ];
  const calls = [];
  let phase = "initial";
  const check = async (repository, commit) => {
    calls.push({ phase, repository, commit });
    if (phase === "unavailable") {
      return { status: "unknown", reason: "offline", retryAt: 5000 };
    }
    if (repository === otherRepo) {
      return { status: "not-member", branch: "trunk", tip: TIP_B };
    }
    if (commit === REVISION_A) {
      return { status: "member", branch: "main", tip: TIP_A };
    }
    return { status: "not-member", branch: "main", tip: TIP_B };
  };

  const first = await collectBeltCommitEvidence(initial, check);
  assert.deepEqual(observed(first), {
    status: "has-not-member",
    checkedGroups: 3,
    memberCount: 2,
    notMemberCount: 2,
    unknownCount: 0,
    groups: [
      {
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
        skillCount: 2,
      },
      {
        repository: mainRepo,
        commit: REVISION_B,
        membership: { status: "not-member", branch: "main", tip: TIP_B },
        skillCount: 1,
      },
      {
        repository: otherRepo,
        commit: REVISION_A,
        membership: { status: "not-member", branch: "trunk", tip: TIP_B },
        skillCount: 1,
      },
    ],
    skills: [
      {
        name: "folder-one",
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
      {
        name: "folder-two",
        repository: mainRepo,
        commit: REVISION_B,
        membership: { status: "not-member", branch: "main", tip: TIP_B },
      },
      {
        name: "folder-one-copy",
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
      {
        name: "other-repository",
        repository: otherRepo,
        commit: REVISION_A,
        membership: { status: "not-member", branch: "trunk", tip: TIP_B },
      },
    ],
  });

  phase = "unavailable";
  const unavailable = await collectBeltCommitEvidence(swapped, check);
  assert.deepEqual(observed(unavailable), {
    status: "unknown",
    checkedGroups: 3,
    memberCount: 0,
    notMemberCount: 0,
    unknownCount: 4,
    groups: [
      {
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "unknown", reason: "offline", retryAt: 5000 },
        skillCount: 2,
      },
      {
        repository: mainRepo,
        commit: REVISION_B,
        membership: { status: "unknown", reason: "offline", retryAt: 5000 },
        skillCount: 1,
      },
      {
        repository: otherRepo,
        commit: REVISION_A,
        membership: { status: "unknown", reason: "offline", retryAt: 5000 },
        skillCount: 1,
      },
    ],
    skills: [
      {
        name: "folder-two",
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "unknown", reason: "offline", retryAt: 5000 },
      },
      {
        name: "folder-one",
        repository: mainRepo,
        commit: REVISION_B,
        membership: { status: "unknown", reason: "offline", retryAt: 5000 },
      },
      {
        name: "folder-two-copy",
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "unknown", reason: "offline", retryAt: 5000 },
      },
      {
        name: "other-repository",
        repository: otherRepo,
        commit: REVISION_A,
        membership: { status: "unknown", reason: "offline", retryAt: 5000 },
      },
    ],
  });

  phase = "retry";
  const retried = await collectBeltCommitEvidence(swapped, check);
  assert.deepEqual(observed(retried), {
    status: "has-not-member",
    checkedGroups: 3,
    memberCount: 2,
    notMemberCount: 2,
    unknownCount: 0,
    groups: [
      {
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
        skillCount: 2,
      },
      {
        repository: mainRepo,
        commit: REVISION_B,
        membership: { status: "not-member", branch: "main", tip: TIP_B },
        skillCount: 1,
      },
      {
        repository: otherRepo,
        commit: REVISION_A,
        membership: { status: "not-member", branch: "trunk", tip: TIP_B },
        skillCount: 1,
      },
    ],
    skills: [
      {
        name: "folder-two",
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
      {
        name: "folder-one",
        repository: mainRepo,
        commit: REVISION_B,
        membership: { status: "not-member", branch: "main", tip: TIP_B },
      },
      {
        name: "folder-two-copy",
        repository: mainRepo,
        commit: REVISION_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
      {
        name: "other-repository",
        repository: otherRepo,
        commit: REVISION_A,
        membership: { status: "not-member", branch: "trunk", tip: TIP_B },
      },
    ],
  });

  assert.deepEqual(
    calls.map(({ phase: callPhase, repository, commit }) => [
      callPhase,
      repository,
      commit,
    ]),
    [
      ["initial", mainRepo, REVISION_A],
      ["initial", mainRepo, REVISION_B],
      ["initial", otherRepo, REVISION_A],
      ["unavailable", mainRepo, REVISION_A],
      ["unavailable", mainRepo, REVISION_B],
      ["unavailable", otherRepo, REVISION_A],
      ["retry", mainRepo, REVISION_A],
      ["retry", mainRepo, REVISION_B],
      ["retry", otherRepo, REVISION_A],
    ],
  );
});

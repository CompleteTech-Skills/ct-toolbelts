import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { summarizeMembershipFolderCoverage } from "../packages/core/src/membership-folder-coverage.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const TIP_MAIN = "1".repeat(40);
const TIP_TRUNK = "2".repeat(40);

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function tool(server = "offline-tools") {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
  };
}

function assertTotalsMatchEvidence(summary, evidence) {
  assert.equal(summary.overallStatus, evidence.status);
  assert.equal(summary.checkedGroupCount, evidence.checkedGroups);
  assert.equal(summary.skillCount, evidence.skills.length);
  assert.equal(summary.memberCount, evidence.memberCount);
  assert.equal(summary.notMemberCount, evidence.notMemberCount);
  assert.equal(summary.unknownCount, evidence.unknownCount);
  assert.equal(
    summary.memberCount + summary.notMemberCount + summary.unknownCount,
    summary.skillCount,
  );
  assert.equal(
    summary.folders.reduce((sum, folder) => sum + folder.skillCount, 0),
    evidence.skills.length,
  );
  assert.equal(
    summary.folders.reduce((sum, folder) => sum + folder.memberCount, 0),
    evidence.memberCount,
  );
  assert.equal(
    summary.folders.reduce((sum, folder) => sum + folder.notMemberCount, 0),
    evidence.notMemberCount,
  );
  assert.equal(
    summary.folders.reduce((sum, folder) => sum + folder.unknownCount, 0),
    evidence.unknownCount,
  );
  assert.equal(
    summary.unknownReasons.reduce((sum, reason) => sum + reason.skillCount, 0),
    evidence.unknownCount,
  );
}

test("counts distinct folders separately from checked groups and skill rows on a mixed belt", async () => {
  const items = [
    tool("leading-tool"),
    skill("alpha-one", "example-org/alpha", "skills/one", COMMIT_A),
    skill("alpha-two", "example-org/alpha", "skills/two", COMMIT_A),
    skill("alpha-bad", "example-org/alpha", "skills/bad", COMMIT_B),
    tool("middle-tool"),
    skill("alpha-offline", "example-org/alpha", "skills/offline", COMMIT_C),
    skill("alpha-rate", "example-org/alpha", "skills/rate", COMMIT_D),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (_repo, commit) => {
      if (commit === COMMIT_A) {
        return { status: "member", branch: "main", tip: TIP_MAIN };
      }
      if (commit === COMMIT_B) {
        return { status: "not-member", branch: "main", tip: TIP_MAIN };
      }
      if (commit === COMMIT_C) {
        return { status: "unknown", reason: "offline", retryAt: 5000 };
      }
      return { status: "unknown", reason: "rate-limited", retryAt: 9000 };
    },
  );

  const summary = summarizeMembershipFolderCoverage(evidence);
  assertTotalsMatchEvidence(summary, evidence);

  assert.equal(summary.overallStatus, "has-not-member");
  assert.equal(summary.folderCount, 5);
  assert.equal(summary.checkedGroupCount, 4);
  assert.equal(summary.skillCount, 5);
  assert.equal(summary.memberCount, 2);
  assert.equal(summary.notMemberCount, 1);
  assert.equal(summary.unknownCount, 2);

  assert.deepEqual(
    summary.folders.map((folder) => ({
      repository: folder.repository,
      path: folder.path,
      indices: folder.indices,
      members: folder.members.length,
      notMembers: folder.notMembers.length,
      unknowns: folder.unknowns.length,
    })),
    [
      {
        repository: "example-org/alpha",
        path: "skills/bad",
        indices: [3],
        members: 0,
        notMembers: 1,
        unknowns: 0,
      },
      {
        repository: "example-org/alpha",
        path: "skills/offline",
        indices: [5],
        members: 0,
        notMembers: 0,
        unknowns: 1,
      },
      {
        repository: "example-org/alpha",
        path: "skills/one",
        indices: [1],
        members: 1,
        notMembers: 0,
        unknowns: 0,
      },
      {
        repository: "example-org/alpha",
        path: "skills/rate",
        indices: [6],
        members: 0,
        notMembers: 0,
        unknowns: 1,
      },
      {
        repository: "example-org/alpha",
        path: "skills/two",
        indices: [2],
        members: 1,
        notMembers: 0,
        unknowns: 0,
      },
    ],
  );

  // Unknown reasons exclude confirmed negative evidence.
  assert.deepEqual(summary.unknownReasons, [
    { reason: "offline", folderCount: 1, groupCount: 1, skillCount: 1 },
    { reason: "rate-limited", folderCount: 1, groupCount: 1, skillCount: 1 },
  ]);
});

test("retains exact revisions and original indices for repeated paths across revisions", async () => {
  const items = [
    skill("shared-old", "example-org/repo", "skills/shared", COMMIT_A),
    skill("shared-dup", "example-org/repo", "skills/shared", COMMIT_A),
    tool(),
    skill("shared-new", "example-org/repo", "skills/shared", COMMIT_B),
    skill("shared-unknown", "example-org/repo", "skills/shared", COMMIT_C),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (_repo, commit) => {
      if (commit === COMMIT_A) {
        return { status: "member", branch: "main", tip: TIP_MAIN };
      }
      if (commit === COMMIT_B) {
        return { status: "not-member", branch: "main", tip: TIP_TRUNK };
      }
      return { status: "unknown", reason: "moved" };
    },
  );

  const summary = summarizeMembershipFolderCoverage(evidence);
  assertTotalsMatchEvidence(summary, evidence);

  assert.equal(summary.folderCount, 1);
  assert.equal(summary.checkedGroupCount, 3);
  assert.equal(summary.skillCount, 4);

  const [folder] = summary.folders;
  assert.equal(folder.repository, "example-org/repo");
  assert.equal(folder.path, "skills/shared");
  assert.equal(folder.revisionCount, 3);
  assert.equal(folder.hasMultipleRevisions, true);
  assert.deepEqual(folder.indices, [0, 1, 3, 4]);
  assert.deepEqual(folder.members, [
    {
      fullCommit: COMMIT_A,
      branch: "main",
      tip: TIP_MAIN,
      indices: [0, 1],
      skills: [
        {
          index: 0,
          name: "shared-old",
          commit: COMMIT_A,
          fullCommit: COMMIT_A,
        },
        {
          index: 1,
          name: "shared-dup",
          commit: COMMIT_A,
          fullCommit: COMMIT_A,
        },
      ],
    },
  ]);
  assert.deepEqual(folder.notMembers, [
    {
      fullCommit: COMMIT_B,
      branch: "main",
      tip: TIP_TRUNK,
      indices: [3],
      skills: [
        {
          index: 3,
          name: "shared-new",
          commit: COMMIT_B,
          fullCommit: COMMIT_B,
        },
      ],
    },
  ]);
  assert.deepEqual(folder.unknowns, [
    {
      fullCommit: COMMIT_C,
      reason: "moved",
      indices: [4],
      skills: [
        {
          index: 4,
          name: "shared-unknown",
          commit: COMMIT_C,
          fullCommit: COMMIT_C,
        },
      ],
    },
  ]);
});

test("keeps identical folder names in separate repositories distinct", async () => {
  const items = [
    skill("alpha-shared", "example-org/alpha", "skills/shared", COMMIT_A),
    skill("beta-shared", "example-org/beta", "skills/shared", COMMIT_A),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repo, _commit) => {
      if (repo === "example-org/alpha") {
        return { status: "member", branch: "main", tip: TIP_MAIN };
      }
      return { status: "not-member", branch: "trunk", tip: TIP_TRUNK };
    },
  );

  const summary = summarizeMembershipFolderCoverage(evidence);
  assertTotalsMatchEvidence(summary, evidence);

  assert.equal(summary.folderCount, 2);
  assert.equal(summary.checkedGroupCount, 2);
  assert.equal(summary.skillCount, 2);
  assert.equal(summary.folders[0].repository, "example-org/alpha");
  assert.equal(summary.folders[0].path, "skills/shared");
  assert.equal(summary.folders[0].memberCount, 1);
  assert.equal(summary.folders[0].notMemberCount, 0);
  assert.equal(summary.folders[1].repository, "example-org/beta");
  assert.equal(summary.folders[1].path, "skills/shared");
  assert.equal(summary.folders[1].memberCount, 0);
  assert.equal(summary.folders[1].notMemberCount, 1);
});

test("summarizes tools-only belt with zero folders, groups, and skills", async () => {
  let calls = 0;
  const evidence = await collectBeltCommitEvidence(
    [tool("one"), tool("two")],
    async () => {
      calls += 1;
      throw new Error("must not be called");
    },
  );

  assert.equal(calls, 0);
  const summary = summarizeMembershipFolderCoverage(evidence);
  assertTotalsMatchEvidence(summary, evidence);

  assert.deepEqual(summary, {
    overallStatus: "no-skills",
    folderCount: 0,
    checkedGroupCount: 0,
    skillCount: 0,
    memberCount: 0,
    notMemberCount: 0,
    unknownCount: 0,
    folders: [],
    unknownReasons: [],
  });
});

test("later observation resolving one unknown group leaves other unknown intact", async () => {
  const items = [
    skill("one", "example-org/alpha", "skills/one", COMMIT_A),
    skill("two", "example-org/alpha", "skills/two", COMMIT_A),
    skill("three", "example-org/beta", "skills/three", COMMIT_B),
  ];

  const firstEvidence = await collectBeltCommitEvidence(
    items,
    async (_repo, commit) => {
      if (commit === COMMIT_A) {
        return { status: "unknown", reason: "offline", retryAt: 1000 };
      }
      return { status: "unknown", reason: "rate-limited", retryAt: 2000 };
    },
  );

  const before = summarizeMembershipFolderCoverage(firstEvidence);
  assertTotalsMatchEvidence(before, firstEvidence);
  assert.equal(before.overallStatus, "unknown");
  assert.equal(before.folderCount, 3);
  assert.equal(before.checkedGroupCount, 2);
  assert.equal(before.unknownCount, 3);
  assert.deepEqual(before.unknownReasons, [
    { reason: "offline", folderCount: 2, groupCount: 1, skillCount: 2 },
    { reason: "rate-limited", folderCount: 1, groupCount: 1, skillCount: 1 },
  ]);

  // Later supplied observation resolves only COMMIT_A while COMMIT_B remains unknown.
  const secondEvidence = await collectBeltCommitEvidence(
    items,
    async (_repo, commit) => {
      if (commit === COMMIT_A) {
        return { status: "member", branch: "main", tip: TIP_MAIN };
      }
      return { status: "unknown", reason: "rate-limited", retryAt: 2000 };
    },
  );

  const after = summarizeMembershipFolderCoverage(secondEvidence);
  assertTotalsMatchEvidence(after, secondEvidence);
  assert.equal(after.overallStatus, "unknown");
  assert.equal(after.folderCount, 3);
  assert.equal(after.checkedGroupCount, 2);
  assert.equal(after.memberCount, 2);
  assert.equal(after.notMemberCount, 0);
  assert.equal(after.unknownCount, 1);
  assert.deepEqual(after.unknownReasons, [
    { reason: "rate-limited", folderCount: 1, groupCount: 1, skillCount: 1 },
  ]);

  const betaFolder = after.folders.find(
    (folder) => folder.repository === "example-org/beta",
  );
  assert.deepEqual(betaFolder.unknowns, [
    {
      fullCommit: COMMIT_B,
      reason: "rate-limited",
      retryAt: 2000,
      indices: [2],
      skills: [
        { index: 2, name: "three", commit: COMMIT_B, fullCommit: COMMIT_B },
      ],
    },
  ]);

  // Confirm the earlier snapshot was not mutated.
  assert.equal(before.unknownCount, 3);
  assert.equal(before.memberCount, 0);
});

test("rejects malformed evidence inputs and normalizes invalid membership replies to unknown", () => {
  assert.throws(() => summarizeMembershipFolderCoverage(null), TypeError);
  assert.throws(
    () =>
      summarizeMembershipFolderCoverage({
        status: "invalid",
        checkedGroups: 0,
        skills: [],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeMembershipFolderCoverage({
        status: "unknown",
        checkedGroups: -1,
        skills: [],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeMembershipFolderCoverage({
        status: "unknown",
        checkedGroups: 0,
        skills: "nope",
      }),
    TypeError,
  );

  const summary = summarizeMembershipFolderCoverage({
    status: "unknown",
    checkedGroups: 1,
    groups: [],
    memberCount: 0,
    notMemberCount: 0,
    unknownCount: 1,
    skills: [
      {
        index: 0,
        name: "bad-reply",
        repo: "github.com/example-org/alpha",
        repository: "example-org/alpha",
        path: "skills/bad-reply",
        commit: COMMIT_A,
        fullCommit: COMMIT_A,
        membership: { status: "member", branch: "", tip: "not-a-sha" },
      },
    ],
  });

  assert.equal(summary.unknownCount, 1);
  assert.equal(summary.memberCount, 0);
  assert.deepEqual(summary.unknownReasons, [
    {
      reason: "invalid-response",
      folderCount: 1,
      groupCount: 1,
      skillCount: 1,
    },
  ]);
});

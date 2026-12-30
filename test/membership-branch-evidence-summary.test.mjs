import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { summarizeMembershipBranchEvidence } from "../packages/core/src/membership-branch-evidence-summary.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const TIP_MAIN = "1".repeat(40);
const TIP_TRUNK = "2".repeat(40);

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function tool() {
  return {
    kind: "tool",
    server: "offline-tools",
    package: "npm:@example/offline-tools@1.0.0",
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
  };
}

test("summarizes mixed branches and tips while preserving each source pin", async () => {
  const items = [
    skill("main-one", "example-org/alpha", "skills/shared", COMMIT_A),
    skill("trunk-one", "example-org/beta", "skills/other", COMMIT_A),
    skill("main-two", "example-org/alpha", "skills/shared", COMMIT_B),
    skill("same-check", "example-org/alpha", "skills/another", COMMIT_A),
    skill("offline", "example-org/alpha", "skills/offline", COMMIT_C),
  ];
  const evidence = await collectBeltCommitEvidence(
    items,
    async (repo, commit) => {
      if (commit === COMMIT_C) {
        return { status: "unknown", reason: "offline", retryAt: 9000 };
      }
      if (repo.endsWith("/beta")) {
        return { status: "not-member", branch: "trunk", tip: TIP_TRUNK };
      }
      return {
        status: "member",
        branch: "main",
        tip: commit === COMMIT_B ? TIP_TRUNK : TIP_MAIN,
      };
    },
  );

  assert.deepEqual(summarizeMembershipBranchEvidence(evidence), [
    {
      repository: "example-org/alpha",
      hasDifferentTips: true,
      observations: [
        {
          branch: "main",
          tip: TIP_MAIN,
          skills: [
            {
              index: 0,
              name: "main-one",
              path: "skills/shared",
              commit: COMMIT_A,
              fullCommit: COMMIT_A,
              status: "member",
            },
            {
              index: 3,
              name: "same-check",
              path: "skills/another",
              commit: COMMIT_A,
              fullCommit: COMMIT_A,
              status: "member",
            },
          ],
        },
        {
          branch: "main",
          tip: TIP_TRUNK,
          skills: [
            {
              index: 2,
              name: "main-two",
              path: "skills/shared",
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
          retryAt: 9000,
          skills: [
            {
              index: 4,
              name: "offline",
              path: "skills/offline",
              commit: COMMIT_C,
              fullCommit: COMMIT_C,
            },
          ],
        },
      ],
    },
    {
      repository: "example-org/beta",
      hasDifferentTips: false,
      observations: [
        {
          branch: "trunk",
          tip: TIP_TRUNK,
          skills: [
            {
              index: 1,
              name: "trunk-one",
              path: "skills/other",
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
});

test("keeps repeated folder pins at different revisions distinct", async () => {
  const evidence = await collectBeltCommitEvidence(
    [
      skill("old-pin", "example-org/skills", "skills/shared", COMMIT_A),
      skill("new-pin", "example-org/skills", "skills/shared", COMMIT_B),
    ],
    async (_repo, commit) => ({
      status: "member",
      branch: "main",
      tip: commit === COMMIT_A ? TIP_MAIN : TIP_TRUNK,
    }),
  );
  const [summary] = summarizeMembershipBranchEvidence(evidence);
  assert.equal(summary.hasDifferentTips, true);
  assert.deepEqual(
    summary.observations.flatMap(({ skills }) =>
      skills.map(({ index, path, commit }) => ({ index, path, commit })),
    ),
    [
      { index: 0, path: "skills/shared", commit: COMMIT_A },
      { index: 1, path: "skills/shared", commit: COMMIT_B },
    ],
  );
});

test("tools-only evidence has no repository summaries and performs no lookups", async () => {
  let calls = 0;
  const evidence = await collectBeltCommitEvidence([tool()], async () => {
    calls += 1;
    throw new Error("must not be called");
  });
  assert.equal(calls, 0);
  assert.deepEqual(summarizeMembershipBranchEvidence(evidence), []);
});

test("offline batch remains unknown with its reason and retry time", async () => {
  const evidence = await collectBeltCommitEvidence(
    [skill("offline-one", "example-org/offline", "skills/one", COMMIT_A)],
    async () => ({ status: "unknown", reason: "offline", retryAt: 1234 }),
  );
  assert.deepEqual(summarizeMembershipBranchEvidence(evidence), [
    {
      repository: "example-org/offline",
      hasDifferentTips: false,
      observations: [],
      unknown: [
        {
          reason: "offline",
          retryAt: 1234,
          skills: [
            {
              index: 0,
              name: "offline-one",
              path: "skills/one",
              commit: COMMIT_A,
              fullCommit: COMMIT_A,
            },
          ],
        },
      ],
    },
  ]);
});

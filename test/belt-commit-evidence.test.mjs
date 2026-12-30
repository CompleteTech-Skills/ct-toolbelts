import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIP_A = "1".repeat(40);
const TIP_B = "2".repeat(40);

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

test("repeated folders at one canonical revision run one check and map back in belt order", async () => {
  const calls = [];
  const items = [
    skill("alpha", "github.com/Example-Org/Skills", "skills/alpha", COMMIT_A),
    tool("helper"),
    skill("beta", "example-org/skills", "skills/beta", COMMIT_A.toUpperCase()),
    skill("gamma", "GITHUB.COM/example-org/Skills", "skills/gamma", COMMIT_A),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      calls.push({ repository, commit });
      return { status: "member", branch: "main", tip: TIP_A.toUpperCase() };
    },
  );

  assert.deepEqual(calls, [
    { repository: "example-org/skills", commit: COMMIT_A },
  ]);
  assert.equal(evidence.status, "all-members");
  assert.equal(evidence.checkedGroups, 1);
  assert.equal(evidence.memberCount, 3);
  assert.equal(evidence.notMemberCount, 0);
  assert.equal(evidence.unknownCount, 0);
  assert.deepEqual(
    evidence.skills.map((entry) => ({
      index: entry.index,
      name: entry.name,
      path: entry.path,
      repository: entry.repository,
      fullCommit: entry.fullCommit,
      membership: entry.membership,
    })),
    [
      {
        index: 0,
        name: "alpha",
        path: "skills/alpha",
        repository: "example-org/skills",
        fullCommit: COMMIT_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
      {
        index: 2,
        name: "beta",
        path: "skills/beta",
        repository: "example-org/skills",
        fullCommit: COMMIT_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
      {
        index: 3,
        name: "gamma",
        path: "skills/gamma",
        repository: "example-org/skills",
        fullCommit: COMMIT_A,
        membership: { status: "member", branch: "main", tip: TIP_A },
      },
    ],
  );
  assert.equal(evidence.groups.length, 1);
  assert.equal(evidence.groups[0].skillCount, 3);

  // Returned membership objects are isolated copies per skill and group.
  evidence.skills[0].membership.branch = "changed";
  assert.equal(evidence.skills[1].membership.branch, "main");
  assert.equal(evidence.groups[0].membership.branch, "main");
});

test("two revisions of the same repository are checked separately", async () => {
  const calls = [];
  const items = [
    skill("older", "example-org/skills", "skills/older", COMMIT_A),
    skill("newer", "example-org/skills", "skills/newer", COMMIT_B),
    skill("older-copy", "example-org/skills", "skills/older-copy", COMMIT_A),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      calls.push({ repository, commit });
      if (commit === COMMIT_A) {
        return { status: "member", branch: "main", tip: TIP_A };
      }
      return { status: "not-member", branch: "main", tip: TIP_A };
    },
  );

  assert.deepEqual(calls, [
    { repository: "example-org/skills", commit: COMMIT_A },
    { repository: "example-org/skills", commit: COMMIT_B },
  ]);
  assert.equal(evidence.status, "has-not-member");
  assert.equal(evidence.checkedGroups, 2);
  assert.equal(evidence.memberCount, 2);
  assert.equal(evidence.notMemberCount, 1);
  assert.equal(evidence.unknownCount, 0);
  assert.deepEqual(
    evidence.skills.map((entry) => [entry.name, entry.membership.status]),
    [
      ["older", "member"],
      ["newer", "not-member"],
      ["older-copy", "member"],
    ],
  );
});

test("identical commit strings in different repositories are never grouped together", async () => {
  const calls = [];
  const items = [
    skill("first", "org-one/skills", "skills/one", COMMIT_A),
    skill("second", "org-two/skills", "skills/two", COMMIT_A),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      calls.push({ repository, commit });
      if (repository === "org-one/skills") {
        return { status: "member", branch: "main", tip: TIP_A };
      }
      return { status: "not-member", branch: "trunk", tip: TIP_B };
    },
  );

  assert.deepEqual(calls, [
    { repository: "org-one/skills", commit: COMMIT_A },
    { repository: "org-two/skills", commit: COMMIT_A },
  ]);
  assert.equal(evidence.status, "has-not-member");
  assert.equal(evidence.checkedGroups, 2);
  assert.deepEqual(evidence.skills[0].membership, {
    status: "member",
    branch: "main",
    tip: TIP_A,
  });
  assert.deepEqual(evidence.skills[1].membership, {
    status: "not-member",
    branch: "trunk",
    tip: TIP_B,
  });
});

test("unavailable check preserves unknown status and retry information without passing", async () => {
  const retryAt = 1_700_000_060_000;
  const items = [
    skill("rate-a", "example-org/skills", "skills/a", COMMIT_A),
    skill("rate-b", "example-org/skills", "skills/b", COMMIT_A),
    skill("thrown", "other-org/skills", "skills/c", COMMIT_B),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "example-org/skills") {
        return { status: "unknown", reason: "rate-limited", retryAt };
      }
      throw new Error("network down");
    },
  );

  assert.equal(evidence.status, "unknown");
  assert.equal(evidence.checkedGroups, 2);
  assert.equal(evidence.memberCount, 0);
  assert.equal(evidence.notMemberCount, 0);
  assert.equal(evidence.unknownCount, 3);
  assert.deepEqual(evidence.skills[0].membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt,
  });
  assert.deepEqual(evidence.skills[1].membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt,
  });
  assert.deepEqual(evidence.skills[2].membership, {
    status: "unknown",
    reason: "offline",
  });
});

test("missing or malformed checker answers are never treated as a pass", async () => {
  const responses = [
    undefined,
    null,
    { status: "member" },
    { status: "unknown", reason: "not-real" },
  ];
  const items = responses.map((_, i) =>
    skill(`s${i}`, `org-${i}/skills`, `skills/s${i}`, COMMIT_A),
  );

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      const index = Number(repository.slice(4, 5));
      return responses[index];
    },
  );

  assert.equal(evidence.status, "unknown");
  assert.equal(evidence.memberCount, 0);
  assert.equal(evidence.notMemberCount, 0);
  assert.equal(evidence.unknownCount, responses.length);
  for (const entry of evidence.skills) {
    assert.deepEqual(entry.membership, {
      status: "unknown",
      reason: "invalid-response",
    });
  }
});

test("tool-only and empty belts perform no checks and report no-skills", async () => {
  let calls = 0;
  const check = async () => {
    calls += 1;
    return { status: "member", branch: "main", tip: TIP_A };
  };

  for (const items of [[], [tool("server-one"), tool("server-two")]]) {
    const evidence = await collectBeltCommitEvidence(items, check);
    assert.deepEqual(evidence, {
      status: "no-skills",
      checkedGroups: 0,
      skills: [],
      groups: [],
      memberCount: 0,
      notMemberCount: 0,
      unknownCount: 0,
    });
  }
  assert.equal(calls, 0);
});

test("grouping is scoped to one invocation", async () => {
  let calls = 0;
  const items = [
    skill("alpha", "example-org/skills", "skills/alpha", COMMIT_A),
  ];
  const check = async () => {
    calls += 1;
    return { status: "member", branch: "main", tip: TIP_A };
  };

  await collectBeltCommitEvidence(items, check);
  await collectBeltCommitEvidence(items, check);
  assert.equal(calls, 2);
});

test("invalid repository or short commit rejects before calling the checker", async () => {
  let calls = 0;
  const check = async () => {
    calls += 1;
    return { status: "member", branch: "main", tip: TIP_A };
  };

  await assert.rejects(
    collectBeltCommitEvidence(
      [
        skill("valid", "example-org/skills", "skills/valid", COMMIT_A),
        skill("short", "example-org/skills", "skills/short", "abcdef"),
      ],
      check,
    ),
    TypeError,
  );
  await assert.rejects(
    collectBeltCommitEvidence(
      [skill("bad-repo", "not a repo", "skills/bad", COMMIT_A)],
      check,
    ),
    TypeError,
  );
  await assert.rejects(collectBeltCommitEvidence("invalid", check), TypeError);
  await assert.rejects(collectBeltCommitEvidence([], null), TypeError);
  assert.equal(calls, 0);
});

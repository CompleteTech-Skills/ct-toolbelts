import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { isTrustedCommit } from "../packages/core/src/commit-membership.ts";

const REPOSITORY = "example-org/skills";
const FORK = "contributor/skills";
const OTHER_REPOSITORY = "another-org/skills";
const UNAVAILABLE_REPOSITORY = "offline-org/skills";
const SHORT_COMMIT = "a".repeat(40);
const LONG_COMMIT = `${SHORT_COMMIT}${"b".repeat(24)}`;
const TIPS = {
  original: "1".repeat(40),
  fork: "2".repeat(40),
  other: "3".repeat(40),
};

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

function makeItems(reversed) {
  const items = [
    skill(
      "short-first",
      `github.com/${REPOSITORY}`,
      "skills/first",
      SHORT_COMMIT,
    ),
    tool("between-short-folders"),
    skill("fork-only", FORK, "skills/fork-only", LONG_COMMIT),
    skill(
      "short-second",
      REPOSITORY,
      "skills/second",
      SHORT_COMMIT.toUpperCase(),
    ),
    tool("before-other-repository"),
    skill(
      "unavailable",
      UNAVAILABLE_REPOSITORY,
      "skills/unavailable",
      LONG_COMMIT,
    ),
    skill(
      "long-other-repository",
      OTHER_REPOSITORY,
      "skills/long",
      LONG_COMMIT,
    ),
  ];
  return reversed ? items.reverse() : items;
}

function expectedMembership(repository, commit, swapped) {
  if (repository === UNAVAILABLE_REPOSITORY) {
    return { status: "unknown", reason: "offline" };
  }
  if (repository === REPOSITORY && commit === SHORT_COMMIT) {
    return swapped
      ? { status: "not-member", branch: "main", tip: TIPS.original }
      : { status: "member", branch: "main", tip: TIPS.original };
  }
  if (repository === FORK && commit === LONG_COMMIT) {
    return swapped
      ? { status: "member", branch: "main", tip: TIPS.fork }
      : { status: "not-member", branch: "main", tip: TIPS.fork };
  }
  assert.equal(repository, OTHER_REPOSITORY);
  assert.equal(commit, LONG_COMMIT);
  return { status: "member", branch: "trunk", tip: TIPS.other };
}

async function checkScenario({ reversed, swapped }) {
  const items = makeItems(reversed);
  const calls = [];
  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      calls.push({ repository, commit });
      return expectedMembership(repository, commit, swapped);
    },
  );

  const skillItems = items.flatMap((item, index) =>
    item.kind === "skill" ? [{ item, index }] : [],
  );
  const expectedGroups = new Map();
  for (const { item } of skillItems) {
    const repository = item.repo.replace(/^github\.com\//i, "").toLowerCase();
    const commit = item.commit.toLowerCase();
    const key = `${repository}@${commit}`;
    const group = expectedGroups.get(key) ?? {
      repository,
      commit,
      membership: expectedMembership(repository, commit, swapped),
      skillCount: 0,
    };
    group.skillCount += 1;
    expectedGroups.set(key, group);
  }

  assert.deepEqual(
    calls,
    [...expectedGroups.values()].map(({ repository, commit }) => ({
      repository,
      commit,
    })),
  );
  assert.equal(calls.length, 4);
  assert.equal(evidence.checkedGroups, 4);
  assert.deepEqual(evidence.groups, [...expectedGroups.values()]);
  assert.deepEqual(
    evidence.skills,
    skillItems.map(({ item, index }) => {
      const repository = item.repo.replace(/^github\.com\//i, "").toLowerCase();
      const fullCommit = item.commit.toLowerCase();
      return {
        index,
        name: item.name,
        repo: item.repo,
        repository,
        path: item.path,
        commit: item.commit,
        fullCommit,
        membership: expectedMembership(repository, fullCommit, swapped),
      };
    }),
  );

  assert.equal(evidence.memberCount, swapped ? 2 : 3);
  assert.equal(evidence.notMemberCount, swapped ? 2 : 1);
  assert.equal(evidence.unknownCount, 1);
  assert.equal(evidence.status, "has-not-member");
  assert.equal(
    evidence.skills.filter(({ membership }) => isTrustedCommit(membership))
      .length,
    evidence.memberCount,
  );
  assert.equal(
    evidence.skills.filter(({ membership }) => membership.status === "unknown")
      .length,
    evidence.unknownCount,
  );
  assert.equal(
    evidence.skills.some(
      ({ membership }) =>
        membership.status === "unknown" && isTrustedCommit(membership),
    ),
    false,
  );

  const repeatedShortPin = evidence.groups.find(
    ({ repository, commit }) =>
      repository === REPOSITORY && commit === SHORT_COMMIT,
  );
  assert.equal(repeatedShortPin.skillCount, 2);
  return { calls, evidence };
}

test("40 and 64 character commit evidence stays distinct across repositories and input order", async (t) => {
  assert.equal(LONG_COMMIT.slice(0, 40), SHORT_COMMIT);
  await t.test("short ID first, original commit is a member", async () => {
    await checkScenario({ reversed: false, swapped: false });
  });
  await t.test("reverse order and swap original/fork outcomes", async () => {
    await checkScenario({ reversed: true, swapped: true });
  });
});

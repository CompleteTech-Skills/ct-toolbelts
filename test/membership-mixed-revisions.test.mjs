import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";

const REVISION_A = "a".repeat(40);
const REVISION_B = "b".repeat(40);
const REVISION_C = "c".repeat(40);
const TIP_MEMBER = "1".repeat(40);
const TIP_NOT_MEMBER = "2".repeat(40);
const REPOSITORY = "example-org/shared-skills";

function skill(name, path, commit) {
  return { kind: "skill", name, repo: REPOSITORY, path, commit };
}

function tool(server) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
  };
}

const fixtures = new Map([
  [REVISION_A, { status: "member", branch: "main", tip: TIP_MEMBER }],
  [REVISION_B, { status: "not-member", branch: "main", tip: TIP_NOT_MEMBER }],
  [REVISION_C, { status: "unknown", reason: "offline" }],
]);

const cases = [
  {
    name: "A, B, C first appear in that order; C has the longest fixture delay",
    items: [
      skill("a-one", "skills/a/one", REVISION_A),
      tool("between-a-and-b"),
      skill("b-one", "skills/b/one", REVISION_B),
      skill("c-one", "skills/c/one", REVISION_C),
      tool("between-copies"),
      skill("a-two", "skills/a/two", REVISION_A),
      skill("b-two", "skills/b/two", REVISION_B),
      skill("c-two", "skills/c/two", REVISION_C),
    ],
    delays: new Map([
      [REVISION_A, 3],
      [REVISION_B, 2],
      [REVISION_C, 1],
    ]),
  },
  {
    name: "C, A, B first appear in that order; A has the longest fixture delay",
    items: [
      skill("c-one", "skills/c/one", REVISION_C),
      tool("before-a"),
      skill("a-one", "skills/a/one", REVISION_A),
      skill("b-one", "skills/b/one", REVISION_B),
      skill("c-two", "skills/c/two", REVISION_C),
      tool("before-last-a"),
      skill("a-two", "skills/a/two", REVISION_A),
      skill("b-two", "skills/b/two", REVISION_B),
    ],
    delays: new Map([
      [REVISION_A, 1],
      [REVISION_B, 3],
      [REVISION_C, 2],
    ]),
  },
];

test("mixed revisions keep membership, source positions, and skill totals distinct", async (t) => {
  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const calls = [];
      const completions = [];
      const evidence = await collectBeltCommitEvidence(
        scenario.items,
        async (repository, commit) => {
          calls.push({ repository, commit });
          await new Promise((resolve) =>
            setTimeout(resolve, scenario.delays.get(commit)),
          );
          completions.push(commit);
          return fixtures.get(commit);
        },
      );

      const firstOccurrenceOrder = scenario.items
        .flatMap((item) => (item.kind === "skill" ? [item.commit] : []))
        .filter((commit, index, commits) => commits.indexOf(commit) === index);
      assert.deepEqual(
        calls,
        firstOccurrenceOrder.map((commit) => ({
          repository: REPOSITORY,
          commit,
        })),
      );
      assert.deepEqual(completions, firstOccurrenceOrder);
      assert.equal(
        new Set(
          calls.map(({ repository, commit }) => `${repository}@${commit}`),
        ).size,
        3,
      );

      const expectedByCommit = new Map([
        [REVISION_A, fixtures.get(REVISION_A)],
        [REVISION_B, fixtures.get(REVISION_B)],
        [REVISION_C, fixtures.get(REVISION_C)],
      ]);
      assert.deepEqual(
        evidence.skills.map(
          ({ index, name, path, fullCommit, membership }) => ({
            index,
            name,
            path,
            fullCommit,
            membership,
          }),
        ),
        scenario.items.flatMap((item, index) =>
          item.kind === "skill"
            ? [
                {
                  index,
                  name: item.name,
                  path: item.path,
                  fullCommit: item.commit,
                  membership: expectedByCommit.get(item.commit),
                },
              ]
            : [],
        ),
      );
      assert.deepEqual(
        evidence.groups.map(
          ({ repository, commit, membership, skillCount }) => ({
            repository,
            commit,
            membership,
            skillCount,
          }),
        ),
        firstOccurrenceOrder.map((commit) => ({
          repository: REPOSITORY,
          commit,
          membership: expectedByCommit.get(commit),
          skillCount: 2,
        })),
      );

      assert.equal(evidence.checkedGroups, 3);
      assert.equal(evidence.memberCount, 2);
      assert.equal(evidence.notMemberCount, 2);
      assert.equal(evidence.unknownCount, 2);
      assert.equal(evidence.skills.length, 6);
      assert.equal(evidence.status, "has-not-member");
    });
  }
});

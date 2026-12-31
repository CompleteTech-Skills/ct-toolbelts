import assert from "node:assert/strict";
import test from "node:test";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { compareCommitReviewRevisions } from "../packages/core/src/commit-review-revision-diff.ts";

const repository = "sample-org/skills";
const first = "a".repeat(40);
const next = "b".repeat(40);
const member = { status: "member", branch: "main", tip: "c".repeat(40) };
const negative = { ...member, status: "not-member" };
const offline = { status: "unknown", reason: "offline" };
const limited = { status: "unknown", reason: "rate-limited", retryAt: 5000 };

function skill(name, commit = first) {
  return {
    kind: "skill",
    name,
    repo: `github.com/${repository}`,
    path: `skills/${name}`,
    commit,
  };
}

function review(items, answer = member) {
  return collectBeltCommitEvidence(items, async () => answer);
}

test("reordering and renaming preserve matches and original item positions", async () => {
  const alpha = skill("alpha");
  const beta = skill("beta", next);
  const tool = { kind: "tool", server: "sample", tools: [{ name: "list" }] };
  const before = await review([beta, tool, alpha]);
  const after = await review([
    {
      ...alpha,
      name: "renamed",
      repo: "Sample-Org/Skills",
      commit: first.toUpperCase(),
    },
    beta,
  ]);

  assert.deepEqual(compareCommitReviewRevisions(before, after), [
    {
      repository,
      path: beta.path,
      kind: "unchanged",
      before: before.skills[0],
      after: after.skills[1],
    },
    {
      repository,
      path: alpha.path,
      kind: "unchanged",
      before: before.skills[1],
      after: after.skills[0],
    },
  ]);
});

test("two folders advancing together each show a pin change even when the answer changes", async () => {
  const before = await review([skill("alpha"), skill("beta")]);
  const after = await review(
    [skill("beta", next), skill("alpha", next)],
    negative,
  );
  assert.equal(before.checkedGroups, 1);
  assert.equal(after.checkedGroups, 1);
  assert.deepEqual(compareCommitReviewRevisions(before, after), [
    {
      repository,
      path: "skills/alpha",
      kind: "pin-changed",
      before: before.skills[0],
      after: after.skills[1],
    },
    {
      repository,
      path: "skills/beta",
      kind: "pin-changed",
      before: before.skills[1],
      after: after.skills[0],
    },
  ]);
});

test("a replacement repository and a case change in a folder each remove and add a skill", async () => {
  const alpha = skill("alpha");
  const beta = skill("beta");
  const before = await review([alpha, beta], offline);
  const after = await review([
    { ...alpha, repo: "github.com/other-org/skills" },
    { ...beta, path: "skills/Beta" },
  ]);
  assert.deepEqual(compareCommitReviewRevisions(before, after), [
    {
      repository,
      path: alpha.path,
      kind: "removed",
      before: before.skills[0],
      after: null,
    },
    {
      repository,
      path: beta.path,
      kind: "removed",
      before: before.skills[1],
      after: null,
    },
    {
      repository: "other-org/skills",
      path: alpha.path,
      kind: "added",
      before: null,
      after: after.skills[0],
    },
    {
      repository,
      path: "skills/Beta",
      kind: "added",
      before: null,
      after: after.skills[1],
    },
  ]);
});

test("only the group that recovers changes membership on the same pin", async () => {
  const items = [skill("alpha"), skill("other", next), skill("beta")];
  const before = await review(items, limited);
  const after = await collectBeltCommitEvidence(items, async (_, commit) =>
    commit === first ? member : limited,
  );
  assert.equal(before.status, "unknown");
  assert.equal(after.status, "unknown");
  const rows = compareCommitReviewRevisions(before, after);
  assert.deepEqual(
    rows.map(({ kind, before, after }) => [
      before.path,
      kind,
      before.membership,
      after.membership,
    ]),
    [
      ["skills/alpha", "membership-changed", limited, member],
      ["skills/other", "unchanged", limited, limited],
      ["skills/beta", "membership-changed", limited, member],
    ],
  );
});

test("same-pin status changes stay distinct from changes in supporting evidence", async () => {
  const items = [skill("alpha")];
  for (const [from, to, kind] of [
    [member, negative, "membership-changed"],
    [negative, offline, "membership-changed"],
    [offline, limited, "evidence-changed"],
    [limited, { ...limited, retryAt: 6000 }, "evidence-changed"],
    [member, { ...member, tip: next }, "evidence-changed"],
    [member, { ...member, branch: "release" }, "evidence-changed"],
  ]) {
    const before = await review(items, from);
    const after = await review(items, to);
    assert.deepEqual(compareCommitReviewRevisions(before, after), [
      {
        repository,
        path: items[0].path,
        kind,
        before: before.skills[0],
        after: after.skills[0],
      },
    ]);
  }
});

test("duplicate folders on either side retain all candidates without guessing by name or commit", async () => {
  const alpha = skill("alpha");
  const multiple = await collectBeltCommitEvidence(
    [alpha, { ...alpha, name: "alias", commit: next }],
    async (_, commit) => (commit === first ? offline : negative),
  );
  const single = await review([alpha]);
  for (const [before, after] of [
    [multiple, single],
    [single, multiple],
    [multiple, multiple],
  ]) {
    assert.deepEqual(compareCommitReviewRevisions(before, after), [
      {
        repository,
        path: alpha.path,
        kind: "ambiguous",
        before: before.skills,
        after: after.skills,
      },
    ]);
  }
});

test("empty reviews produce no rows and comparisons leave both inputs independent", async () => {
  const empty = await review([]);
  assert.deepEqual(compareCommitReviewRevisions(empty, empty), []);

  const before = await review([skill("root")], limited);
  const after = await review([skill("root", first.padEnd(64, "0"))], limited);
  const original = structuredClone([before, after]);
  const [row] = compareCommitReviewRevisions(before, after);
  assert.equal(row.kind, "pin-changed");
  row.before.name = "edited";
  row.after.membership.reason = "moved";
  assert.deepEqual([before, after], original);
});

import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltHealth } from "../packages/core/src/broken-belts.ts";
import {
  buildBrokenBeltRepairScope,
  findOtherBrokenBeltsForPin,
} from "../packages/core/src/broken-belt-repair-scope.ts";

const UPSTREAM = "github.com/example-org/skills";
const FORK = "github.com/fork-org/skills";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIP = "f".repeat(40);

function makeBelt(name, ...items) {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    items,
  };
}

function makeSkill(name, path, commit = COMMIT_A, repo = UPSTREAM) {
  return { kind: "skill", name, path, repo, commit };
}

test("groups a shared revision across three belts and supports excluding the reported belt", async () => {
  const belts = [
    makeBelt("alpha", makeSkill("lint-a", "skills/lint", COMMIT_A, UPSTREAM)),
    makeBelt("beta", makeSkill("lint-b", "skills/lint", COMMIT_A, UPSTREAM)),
    makeBelt(
      "gamma",
      makeSkill("format-g", "skills/format", COMMIT_A, UPSTREAM),
    ),
  ];

  const health = await Promise.all(
    belts.map((belt) =>
      checkBeltHealth(belt, async () => ({
        status: "not-member",
        branch: "main",
        tip: TIP,
      })),
    ),
  );

  const scope = buildBrokenBeltRepairScope(health);
  assert.equal(scope.groups.length, 1);
  assert.equal(scope.totalUnchecked, 0);
  assert.deepEqual(scope.unchecked, []);

  const group = scope.groups[0];
  assert.equal(group.repo, UPSTREAM);
  assert.equal(group.commit, COMMIT_A);
  assert.equal(group.scope, "multiple-folders");
  assert.equal(group.sharedAcrossBelts, true);
  assert.deepEqual(group.belts, ["alpha", "beta", "gamma"]);
  assert.deepEqual(group.paths, ["skills/format", "skills/lint"]);
  assert.deepEqual(group.reasons, ["not-member"]);
  assert.deepEqual(group.references, [
    {
      belt: "alpha",
      path: "skills/lint",
      name: "lint-a",
      reason: "not-member",
    },
    {
      belt: "beta",
      path: "skills/lint",
      name: "lint-b",
      reason: "not-member",
    },
    {
      belt: "gamma",
      path: "skills/format",
      name: "format-g",
      reason: "not-member",
    },
  ]);

  const others = findOtherBrokenBeltsForPin(scope, {
    repo: UPSTREAM,
    commit: COMMIT_A,
    excludeBelt: "alpha",
  });
  assert.ok(others);
  assert.deepEqual(others.belts, ["beta", "gamma"]);
  assert.deepEqual(others.paths, ["skills/format", "skills/lint"]);
  assert.equal(others.scope, "multiple-folders");
  assert.equal(others.sharedAcrossBelts, true);
  assert.equal(others.references.length, 2);

  // Original scope is not mutated by lookup.
  assert.deepEqual(scope.groups[0].belts, ["alpha", "beta", "gamma"]);
});

test("distinguishes a single folder used repeatedly from multiple folders sharing one commit", async () => {
  const repeatedFolderBelts = [
    makeBelt("one", makeSkill("alpha", "skills/shared", COMMIT_A, UPSTREAM)),
    makeBelt("two", makeSkill("beta", "skills/shared", COMMIT_A, UPSTREAM)),
    makeBelt("three", makeSkill("gamma", "skills/shared", COMMIT_A, UPSTREAM)),
  ];

  const repeatedHealth = await Promise.all(
    repeatedFolderBelts.map((belt) =>
      checkBeltHealth(belt, async () => ({
        status: "unknown",
        reason: "not-found",
      })),
    ),
  );

  const repeatedScope = buildBrokenBeltRepairScope(repeatedHealth);
  assert.equal(repeatedScope.groups.length, 1);
  assert.equal(repeatedScope.groups[0].scope, "single-folder");
  assert.deepEqual(repeatedScope.groups[0].paths, ["skills/shared"]);
  assert.equal(repeatedScope.groups[0].sharedAcrossBelts, true);
  assert.deepEqual(repeatedScope.groups[0].reasons, ["not-found"]);

  const multiFolderBelts = [
    makeBelt(
      "bundle",
      makeSkill("alpha", "skills/one", COMMIT_B, UPSTREAM),
      makeSkill("beta", "skills/two", COMMIT_B, UPSTREAM),
    ),
  ];

  const multiFolderHealth = await Promise.all(
    multiFolderBelts.map((belt) =>
      checkBeltHealth(belt, async () => ({
        status: "unknown",
        reason: "moved",
      })),
    ),
  );

  const multiScope = buildBrokenBeltRepairScope(multiFolderHealth);
  assert.equal(multiScope.groups.length, 1);
  assert.equal(multiScope.groups[0].scope, "multiple-folders");
  assert.deepEqual(multiScope.groups[0].paths, ["skills/one", "skills/two"]);
  assert.equal(multiScope.groups[0].sharedAcrossBelts, false);
  assert.deepEqual(multiScope.groups[0].reasons, ["moved"]);
});

test("keeps a fork with the same commit in a separate group", async () => {
  const belts = [
    makeBelt(
      "upstream-belt",
      makeSkill("doc", "skills/doc", COMMIT_A, UPSTREAM),
    ),
    makeBelt("fork-belt", makeSkill("doc", "skills/doc", COMMIT_A, FORK)),
  ];

  const health = await Promise.all(
    belts.map((belt) =>
      checkBeltHealth(belt, async (repo) => {
        if (repo === FORK) {
          return { status: "unknown", reason: "moved" };
        }
        return { status: "unknown", reason: "not-found" };
      }),
    ),
  );

  const scope = buildBrokenBeltRepairScope(health);
  assert.equal(scope.groups.length, 2);
  assert.deepEqual(
    scope.groups.map((group) => ({
      repo: group.repo,
      commit: group.commit,
      belts: group.belts,
      reasons: group.reasons,
    })),
    [
      {
        repo: UPSTREAM,
        commit: COMMIT_A,
        belts: ["upstream-belt"],
        reasons: ["not-found"],
      },
      {
        repo: FORK,
        commit: COMMIT_A,
        belts: ["fork-belt"],
        reasons: ["moved"],
      },
    ],
  );

  const upstreamOthers = findOtherBrokenBeltsForPin(scope, {
    repo: UPSTREAM,
    commit: COMMIT_A,
    excludeBelt: "upstream-belt",
  });
  assert.equal(upstreamOthers, null);

  const forkLookup = findOtherBrokenBeltsForPin(scope, {
    repo: FORK,
    commit: COMMIT_A,
  });
  assert.ok(forkLookup);
  assert.deepEqual(forkLookup.belts, ["fork-belt"]);
});

test("separates multiple revisions in the same repository", async () => {
  const belts = [
    makeBelt(
      "mixed",
      makeSkill("old-skill", "skills/a", COMMIT_A, UPSTREAM),
      makeSkill("new-skill", "skills/b", COMMIT_B, UPSTREAM),
    ),
    makeBelt("only-b", makeSkill("other-b", "skills/b", COMMIT_B, UPSTREAM)),
  ];

  const health = await Promise.all(
    belts.map((belt) =>
      checkBeltHealth(belt, async (_repo, commit) => {
        if (commit === COMMIT_A) {
          return { status: "not-member", branch: "main", tip: TIP };
        }
        return { status: "unknown", reason: "not-found" };
      }),
    ),
  );

  const scope = buildBrokenBeltRepairScope(health);
  assert.equal(scope.groups.length, 2);
  assert.equal(scope.groups[0].commit, COMMIT_A);
  assert.deepEqual(scope.groups[0].belts, ["mixed"]);
  assert.deepEqual(scope.groups[0].reasons, ["not-member"]);

  assert.equal(scope.groups[1].commit, COMMIT_B);
  assert.deepEqual(scope.groups[1].belts, ["mixed", "only-b"]);
  assert.deepEqual(scope.groups[1].reasons, ["not-found"]);
  assert.equal(scope.groups[1].scope, "single-folder");
});

test("keeps unchecked totals visible without attributing unknowns to any pin", async () => {
  const belts = [
    makeBelt(
      "partial",
      makeSkill("broken-one", "skills/a", COMMIT_A, UPSTREAM),
      makeSkill("unknown-one", "skills/b", COMMIT_B, UPSTREAM),
    ),
    makeBelt(
      "all-unknown",
      makeSkill("offline-one", "skills/c", COMMIT_A, UPSTREAM),
    ),
    makeBelt("healthy", makeSkill("ok-one", "skills/d", COMMIT_A, UPSTREAM)),
  ];

  const health = await Promise.all(
    belts.map((belt) =>
      checkBeltHealth(belt, async (_repo, commit) => {
        if (belt.name === "healthy") {
          return { status: "member", branch: "main", tip: TIP };
        }
        if (belt.name === "all-unknown") {
          return { status: "unknown", reason: "rate-limited" };
        }
        if (commit === COMMIT_B) {
          return { status: "unknown", reason: "offline" };
        }
        return { status: "not-member", branch: "main", tip: TIP };
      }),
    ),
  );

  const scope = buildBrokenBeltRepairScope(health);
  assert.equal(scope.groups.length, 1);
  assert.equal(scope.groups[0].repo, UPSTREAM);
  assert.equal(scope.groups[0].commit, COMMIT_A);
  assert.deepEqual(scope.groups[0].belts, ["partial"]);
  assert.equal(scope.totalUnchecked, 2);
  assert.deepEqual(scope.unchecked, [
    { belt: "all-unknown", unchecked: 1 },
    { belt: "partial", unchecked: 1 },
  ]);

  assert.equal(
    findOtherBrokenBeltsForPin(scope, { repo: UPSTREAM, commit: COMMIT_B }),
    null,
  );
});

test("partial recovery removes only affected rows while keeping remaining failures", async () => {
  const belts = [
    makeBelt("alpha", makeSkill("lint-a", "skills/lint", COMMIT_A, UPSTREAM)),
    makeBelt("beta", makeSkill("lint-b", "skills/lint", COMMIT_A, UPSTREAM)),
    makeBelt("gamma", makeSkill("other-g", "skills/other", COMMIT_B, UPSTREAM)),
  ];

  const beforeHealth = await Promise.all(
    belts.map((belt) =>
      checkBeltHealth(belt, async () => ({
        status: "not-member",
        branch: "main",
        tip: TIP,
      })),
    ),
  );
  const before = buildBrokenBeltRepairScope(beforeHealth);
  assert.equal(before.groups.length, 2);
  assert.deepEqual(before.groups[0].belts, ["alpha", "beta"]);
  assert.deepEqual(before.groups[1].belts, ["gamma"]);

  // Alpha recovers on COMMIT_A; beta stays broken on COMMIT_A; gamma stays broken on COMMIT_B.
  const afterHealth = await Promise.all(
    belts.map((belt) =>
      checkBeltHealth(belt, async (_repo, commit) => {
        if (belt.name === "alpha" && commit === COMMIT_A) {
          return { status: "member", branch: "main", tip: TIP };
        }
        return { status: "not-member", branch: "main", tip: TIP };
      }),
    ),
  );
  const after = buildBrokenBeltRepairScope(afterHealth);
  assert.equal(after.groups.length, 2);
  assert.deepEqual(after.groups[0].commit, COMMIT_A);
  assert.deepEqual(after.groups[0].belts, ["beta"]);
  assert.deepEqual(after.groups[0].references, [
    {
      belt: "beta",
      path: "skills/lint",
      name: "lint-b",
      reason: "not-member",
    },
  ]);
  assert.equal(after.groups[0].sharedAcrossBelts, false);
  assert.deepEqual(after.groups[1].commit, COMMIT_B);
  assert.deepEqual(after.groups[1].belts, ["gamma"]);
});

test("deduplicates exact duplicate rows and validates invalid inputs", () => {
  assert.throws(
    () => buildBrokenBeltRepairScope([{ belt: "", broken: [], unchecked: 0 }]),
    RangeError,
  );
  assert.throws(
    () =>
      buildBrokenBeltRepairScope([{ belt: "bad", broken: [], unchecked: -1 }]),
    RangeError,
  );
  assert.throws(
    () =>
      buildBrokenBeltRepairScope([
        {
          belt: "bad",
          broken: [
            {
              name: "skill",
              repo: UPSTREAM,
              path: "skills/a",
              commit: COMMIT_A,
              reason: "offline",
            },
          ],
          unchecked: 0,
        },
      ]),
    RangeError,
  );

  const dup = {
    name: "lint",
    repo: UPSTREAM,
    path: "skills/lint",
    commit: COMMIT_A,
    reason: "not-member",
  };
  const scope = buildBrokenBeltRepairScope([
    { belt: "alpha", broken: [dup, dup], unchecked: 1 },
    { belt: "alpha", broken: [dup], unchecked: 2 },
  ]);
  assert.equal(scope.groups.length, 1);
  assert.equal(scope.groups[0].references.length, 1);
  assert.equal(scope.totalUnchecked, 3);
  assert.deepEqual(scope.unchecked, [{ belt: "alpha", unchecked: 3 }]);
});

test("returns a detached clone from findOtherBrokenBeltsForPin", () => {
  const scope = buildBrokenBeltRepairScope([
    {
      belt: "alpha",
      broken: [
        {
          name: "lint",
          repo: UPSTREAM,
          path: "skills/lint",
          commit: COMMIT_A,
          reason: "not-member",
        },
      ],
      unchecked: 0,
    },
    {
      belt: "beta",
      broken: [
        {
          name: "lint-2",
          repo: UPSTREAM,
          path: "skills/lint",
          commit: COMMIT_A,
          reason: "moved",
        },
      ],
      unchecked: 0,
    },
  ]);

  const found = findOtherBrokenBeltsForPin(scope, {
    repo: UPSTREAM,
    commit: COMMIT_A,
  });
  assert.ok(found);
  found.belts.push("mutated");
  found.references[0].name = "mutated";

  assert.deepEqual(scope.groups[0].belts, ["alpha", "beta"]);
  assert.equal(scope.groups[0].references[0].name, "lint");
});

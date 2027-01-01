import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltHealthBatch } from "../packages/core/src/broken-belt-health-batch.ts";
import { planBrokenBeltReports } from "../packages/core/src/broken-belts.ts";

const repoA = "github.com/example/alpha";
const repoB = "github.com/example/beta";
const commit1 = "1".repeat(40);
const commit2 = "2".repeat(40);
const commit3 = "3".repeat(40);
const commit4 = "4".repeat(40);
const commit5 = "5".repeat(40);
const commit6 = "6".repeat(40);
const tip = "f".repeat(40);

function belt(name, ...items) {
  return { format_version: 1, name, version: "1.0.0", items };
}

function skill(name, path, commit, repo = repoA) {
  return { kind: "skill", name, path, repo, commit };
}

function setResult(target, next) {
  for (const key of Object.keys(target)) {
    delete target[key];
  }
  Object.assign(target, next);
  return target;
}

test("captures each settled lookup from a reused mutable result across interleaved pins, paths, and belts", async () => {
  const shared = {};
  const calls = [];
  const outcomes = new Map([
    [
      JSON.stringify([repoA, commit1]),
      () => setResult(shared, { status: "member", branch: "main", tip }),
    ],
    [
      JSON.stringify([repoA, commit2]),
      () => setResult(shared, { status: "not-member", branch: "main", tip }),
    ],
    [
      JSON.stringify([repoB, commit3]),
      () => setResult(shared, { status: "unknown", reason: "not-found" }),
    ],
    [
      JSON.stringify([repoB, commit4]),
      () => setResult(shared, { status: "unknown", reason: "moved" }),
    ],
    [
      JSON.stringify([repoA, commit5]),
      () => setResult(shared, { status: "unknown", reason: "rate-limited" }),
    ],
    [
      JSON.stringify([repoB, commit6]),
      () => {
        throw new Error("network unavailable");
      },
    ],
  ]);

  const check = async (repo, commit) => {
    calls.push([repo, commit]);
    const outcome = outcomes.get(JSON.stringify([repo, commit]));
    assert.ok(outcome, `unexpected pin ${repo}@${commit}`);
    return outcome();
  };

  const belts = [
    belt(
      "belt-one",
      skill("alpha-ok", "skills/alpha-ok", commit1, repoA),
      skill("alpha-ok-copy", "skills/alpha-ok-copy", commit1, repoA),
      skill("alpha-diverged", "skills/diverged", commit2, repoA),
      skill("beta-missing", "skills/missing", commit3, repoB),
      skill("alpha-limited", "skills/limited", commit5, repoA),
      skill("beta-rejected", "skills/rejected", commit6, repoB),
    ),
    belt(
      "belt-two",
      skill("alpha-ok-again", "packages/alpha", commit1, repoA),
      skill("alpha-diverged-again", "packages/diverged", commit2, repoA),
      skill("beta-moved", "packages/moved", commit4, repoB),
      skill("beta-missing-again", "packages/missing", commit3, repoB),
      skill("alpha-limited-again", "packages/limited", commit5, repoA),
      skill("beta-rejected-again", "packages/rejected", commit6, repoB),
    ),
    belt("belt-healthy", skill("still-ok", "tools/ok", commit1, repoA)),
    belt(
      "belt-unchecked-only",
      skill("still-limited", "tools/limited", commit5, repoA),
      skill("still-rejected", "tools/rejected", commit6, repoB),
    ),
  ];

  const health = await checkBeltHealthBatch(belts, check);

  assert.deepEqual(calls, [
    [repoA, commit1],
    [repoA, commit2],
    [repoB, commit3],
    [repoA, commit5],
    [repoB, commit6],
    [repoB, commit4],
  ]);

  assert.deepEqual(health, [
    {
      belt: "belt-one",
      broken: [
        {
          name: "alpha-diverged",
          repo: repoA,
          path: "skills/diverged",
          commit: commit2,
          reason: "not-member",
        },
        {
          name: "beta-missing",
          repo: repoB,
          path: "skills/missing",
          commit: commit3,
          reason: "not-found",
        },
      ],
      unchecked: 2,
    },
    {
      belt: "belt-two",
      broken: [
        {
          name: "alpha-diverged-again",
          repo: repoA,
          path: "packages/diverged",
          commit: commit2,
          reason: "not-member",
        },
        {
          name: "beta-moved",
          repo: repoB,
          path: "packages/moved",
          commit: commit4,
          reason: "moved",
        },
        {
          name: "beta-missing-again",
          repo: repoB,
          path: "packages/missing",
          commit: commit3,
          reason: "not-found",
        },
      ],
      unchecked: 2,
    },
    { belt: "belt-healthy", broken: [], unchecked: 0 },
    { belt: "belt-unchecked-only", broken: [], unchecked: 2 },
  ]);

  const plan = planBrokenBeltReports(health);
  assert.deepEqual(
    plan.reports.map((report) => report.belt),
    ["belt-one", "belt-two"],
  );
  assert.equal(plan.reports[0].unchecked, 2);
  assert.equal(plan.reports[1].unchecked, 2);
  assert.deepEqual(plan.unchecked, [
    { belt: "belt-unchecked-only", unchecked: 2 },
  ]);

  const reasonByPin = new Map();
  for (const report of plan.reports) {
    for (const item of report.broken) {
      const key = JSON.stringify([item.repo, item.commit]);
      if (reasonByPin.has(key)) {
        assert.equal(item.reason, reasonByPin.get(key));
      } else {
        reasonByPin.set(key, item.reason);
      }
    }
  }
  assert.deepEqual(
    reasonByPin,
    new Map([
      [JSON.stringify([repoA, commit2]), "not-member"],
      [JSON.stringify([repoB, commit3]), "not-found"],
      [JSON.stringify([repoB, commit4]), "moved"],
    ]),
  );
});

test("reuses first observation within a batch and observes fresh evidence in a second batch", async () => {
  const shared = {};
  const calls = [];
  let pass = 1;

  const check = async (repo, commit) => {
    calls.push([pass, repo, commit]);
    if (pass === 1) {
      if (commit === commit1) {
        return setResult(shared, { status: "member", branch: "main", tip });
      }
      if (commit === commit2) {
        return setResult(shared, { status: "unknown", reason: "moved" });
      }
      return setResult(shared, { status: "unknown", reason: "offline" });
    }
    if (commit === commit1) {
      return setResult(shared, { status: "unknown", reason: "not-found" });
    }
    if (commit === commit2) {
      return setResult(shared, { status: "member", branch: "main", tip });
    }
    return setResult(shared, { status: "not-member", branch: "main", tip });
  };

  const belts = [
    belt(
      "first-belt",
      skill("one", "skills/one", commit1, repoA),
      skill("two", "skills/two", commit2, repoA),
      skill("three", "skills/three", commit3, repoB),
    ),
    belt(
      "second-belt",
      skill("one-b", "other/one", commit1, repoA),
      skill("two-b", "other/two", commit2, repoA),
      skill("three-b", "other/three", commit3, repoB),
    ),
  ];

  const firstBatch = await checkBeltHealthBatch(belts, check);
  assert.deepEqual(firstBatch, [
    {
      belt: "first-belt",
      broken: [
        {
          name: "two",
          repo: repoA,
          path: "skills/two",
          commit: commit2,
          reason: "moved",
        },
      ],
      unchecked: 1,
    },
    {
      belt: "second-belt",
      broken: [
        {
          name: "two-b",
          repo: repoA,
          path: "other/two",
          commit: commit2,
          reason: "moved",
        },
      ],
      unchecked: 1,
    },
  ]);

  pass = 2;
  const secondBatch = await checkBeltHealthBatch(belts, check);
  assert.deepEqual(secondBatch, [
    {
      belt: "first-belt",
      broken: [
        {
          name: "one",
          repo: repoA,
          path: "skills/one",
          commit: commit1,
          reason: "not-found",
        },
        {
          name: "three",
          repo: repoB,
          path: "skills/three",
          commit: commit3,
          reason: "not-member",
        },
      ],
      unchecked: 0,
    },
    {
      belt: "second-belt",
      broken: [
        {
          name: "one-b",
          repo: repoA,
          path: "other/one",
          commit: commit1,
          reason: "not-found",
        },
        {
          name: "three-b",
          repo: repoB,
          path: "other/three",
          commit: commit3,
          reason: "not-member",
        },
      ],
      unchecked: 0,
    },
  ]);

  assert.equal(calls.filter((entry) => entry[0] === 1).length, 3);
  assert.equal(calls.filter((entry) => entry[0] === 2).length, 3);
});

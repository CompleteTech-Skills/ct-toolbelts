import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltHealthBatch } from "../packages/core/src/broken-belt-health-batch.ts";
import { planBrokenBeltReports } from "../packages/core/src/broken-belts.ts";

const repo = "github.com/example/skills";
const otherRepo = "github.com/example/archive";
const commit = "a".repeat(40);
const next = "b".repeat(40);
const tool = {
  kind: "tool",
  server: "preview",
  package: "npm:preview@1.0.0",
  tools: [{ name: "show", fingerprint: "sha256:" + "0".repeat(64) }],
};

function belt(name, ...items) {
  return { format_version: 1, name, version: "1.0.0", items };
}

function skill(name, revision = commit, repository = repo) {
  return {
    kind: "skill",
    name,
    path: `skills/${name}`,
    repo: repository,
    commit: revision,
  };
}

test("edits during a delayed check affect only the next batch", async () => {
  const docs = belt(
    "docs",
    { ...skill("write"), path: "guides/draft" },
    tool,
    skill("edit"),
    skill("preview", next),
  );
  const release = belt(
    "release",
    skill("publish"),
    skill("archive", commit, otherRepo),
    skill("verify", next),
  );
  const belts = [
    docs,
    release,
    belt("tools", tool),
    belt("pending", skill("review", next)),
  ];
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const calls = [];
  const check = async (repository, revision) => {
    calls.push([repository, revision]);
    if (repository === otherRepo) return { status: "unknown", reason: "moved" };
    if (revision === next) return { status: "unknown", reason: "offline" };
    started.resolve();
    return delayed.promise;
  };

  const pending = checkBeltHealthBatch(belts, check);
  await started.promise;
  docs.name = "manual";
  Object.assign(docs.items[0], skill("rewrite", next, otherRepo));
  docs.items.splice(1);
  release.name = "deploy";
  Object.assign(release.items[0], skill("ship", next));
  release.items = [release.items[0]];
  belts.splice(0, belts.length, release, docs, belt("added", tool));
  delayed.resolve({ status: "not-member", branch: "main", tip: next });

  const health = await pending;
  const shared = { repo, commit, reason: "not-member" };
  const affected = [
    {
      belt: "docs",
      broken: [
        { ...shared, name: "write", path: "guides/draft" },
        { ...shared, name: "edit", path: "skills/edit" },
      ],
      unchecked: 1,
    },
    {
      belt: "release",
      broken: [
        { ...shared, name: "publish", path: "skills/publish" },
        {
          name: "archive",
          path: "skills/archive",
          repo: otherRepo,
          commit,
          reason: "moved",
        },
      ],
      unchecked: 1,
    },
  ];
  assert.deepEqual(health, [
    ...affected,
    { belt: "tools", broken: [], unchecked: 0 },
    { belt: "pending", broken: [], unchecked: 1 },
  ]);
  const plan = planBrokenBeltReports(health);
  assert.deepEqual(
    plan.reports.map(({ belt, broken, unchecked }) => ({
      belt,
      broken,
      unchecked,
    })),
    affected,
  );
  assert.deepEqual(plan.unchecked, [{ belt: "pending", unchecked: 1 }]);
  assert.deepEqual(calls, [
    [repo, commit],
    [repo, next],
    [otherRepo, commit],
  ]);

  calls.length = 0;
  assert.deepEqual(await checkBeltHealthBatch(belts, check), [
    { belt: "deploy", broken: [], unchecked: 1 },
    {
      belt: "manual",
      broken: [
        {
          name: "rewrite",
          path: "skills/rewrite",
          repo: otherRepo,
          commit: next,
          reason: "moved",
        },
      ],
      unchecked: 0,
    },
    { belt: "added", broken: [], unchecked: 0 },
  ]);
  assert.deepEqual(calls, [
    [repo, next],
    [otherRepo, next],
  ]);
});

test("edits inside the first check cannot change which folders share its failure", async () => {
  const later = belt("release", skill("publish"), skill("verify"));
  const belts = [belt("docs", skill("write")), later];
  const calls = [];
  const health = await checkBeltHealthBatch(
    belts,
    async (repository, revision) => {
      calls.push([repository, revision]);
      later.name = "renamed";
      later.items[0].commit = next;
      later.items.pop();
      throw new Error("unavailable");
    },
  );

  assert.deepEqual(calls, [[repo, commit]]);
  assert.deepEqual(planBrokenBeltReports(health), {
    reports: [],
    unchecked: [
      { belt: "docs", unchecked: 1 },
      { belt: "release", unchecked: 2 },
    ],
  });
});

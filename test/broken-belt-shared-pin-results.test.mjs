import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltHealthBatch } from "../packages/core/src/broken-belt-health-batch.ts";

const repo = "github.com/example/skills";
const otherRepo = "github.com/example/other";
const commit = "a".repeat(40);
const next = "b".repeat(40);
const member = { status: "member", branch: "main", tip: next };

function belt(name, ...items) {
  return { format_version: 1, name, version: "1.0.0", items };
}

function skill(name, path, revision = commit, repository = repo) {
  return { kind: "skill", name, path, repo: repository, commit: revision };
}

const docs = belt(
  "docs",
  skill("write", "skills/write"),
  skill("edit", "skills/edit"),
);
const release = belt("release", skill("draft", "skills/write"));

test("shares one observation but keeps each belt's skill names and folders in order", async () => {
  const tools = belt("tools", {
    kind: "tool",
    server: "preview",
    package: "npm:preview@1.0.0",
    tools: [{ name: "show", fingerprint: "sha256:" + "0".repeat(64) }],
  });
  const mixed = belt(
    "release",
    ...release.items,
    skill("publish", "skills/publish", next),
    skill("review", ".", commit, otherRepo),
  );
  const calls = [];
  const results = await checkBeltHealthBatch(
    [docs, tools, mixed],
    async (repository, revision) => {
      calls.push([repository, revision]);
      if (repository === otherRepo)
        return { status: "unknown", reason: "moved" };
      if (revision === next) return { status: "unknown", reason: "offline" };
      return { status: "not-member", branch: "main", tip: next };
    },
  );

  assert.deepEqual(calls, [
    [repo, commit],
    [repo, next],
    [otherRepo, commit],
  ]);
  assert.deepEqual(results, [
    {
      belt: "docs",
      broken: [
        {
          name: "write",
          path: "skills/write",
          repo,
          commit,
          reason: "not-member",
        },
        {
          name: "edit",
          path: "skills/edit",
          repo,
          commit,
          reason: "not-member",
        },
      ],
      unchecked: 0,
    },
    { belt: "tools", broken: [], unchecked: 0 },
    {
      belt: "release",
      broken: [
        {
          name: "draft",
          path: "skills/write",
          repo,
          commit,
          reason: "not-member",
        },
        { name: "review", path: ".", repo: otherRepo, commit, reason: "moved" },
      ],
      unchecked: 1,
    },
  ]);
});

for (const [label, unavailable] of [
  ["rate limit", async () => ({ status: "unknown", reason: "rate-limited" })],
  [
    "rejected promise",
    async () => {
      throw new Error("unavailable");
    },
  ],
  [
    "synchronous error",
    () => {
      throw new Error("unavailable");
    },
  ],
]) {
  test(`a shared ${label} counts every unchecked skill and is retried next pass`, async () => {
    let calls = 0;
    const check = () =>
      ++calls === 1 ? unavailable() : Promise.resolve(member);
    const belts = [docs, release];
    assert.deepEqual(await checkBeltHealthBatch(belts, check), [
      { belt: "docs", broken: [], unchecked: 2 },
      { belt: "release", broken: [], unchecked: 1 },
    ]);
    assert.equal(calls, 1);

    assert.deepEqual(await checkBeltHealthBatch(belts, check), [
      { belt: "docs", broken: [], unchecked: 0 },
      { belt: "release", broken: [], unchecked: 0 },
    ]);
    assert.equal(calls, 2);
  });
}

test("overlapping passes observe the same revision independently", async () => {
  let calls = 0;
  const check = async () =>
    ++calls === 1 ? member : { status: "unknown", reason: "not-found" };
  const [first, second] = await Promise.all([
    checkBeltHealthBatch([release], check),
    checkBeltHealthBatch([release], check),
  ]);
  assert.equal(calls, 2);
  assert.deepEqual(first, [{ belt: "release", broken: [], unchecked: 0 }]);
  assert.deepEqual(second, [
    {
      belt: "release",
      broken: [
        {
          name: "draft",
          path: "skills/write",
          repo,
          commit,
          reason: "not-found",
        },
      ],
      unchecked: 0,
    },
  ]);
});

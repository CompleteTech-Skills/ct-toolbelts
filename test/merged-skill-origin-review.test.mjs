import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const listing = (source, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}.example/skills/shared-skill`,
  ...overrides,
});

const beltSchema = JSON.parse(
  readFileSync(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const repoPattern = new RegExp(beltSchema.$defs.skill.properties.repo.pattern);

function merged(input, source) {
  const group = mergeListings(input).find((item) =>
    item.foundOn.includes(source),
  );
  assert.ok(group, `expected merged listing found on ${source}`);
  return group;
}

test("resolves a three-site group to its original repository and folder", () => {
  const input = [
    listing("alpha", { repo: "github.com/Owner/Repo", path: "skills/shared" }),
    listing("beta", { repo: "github.com/owner/repo", path: "skills/shared" }),
    listing("gamma", { repo: "github.com/OWNER/REPO", path: "skills/shared" }),
  ];
  const group = merged(input, "beta");
  const origin = resolveMergedSkillOrigin(group);

  assert.deepEqual(origin, {
    status: "resolved",
    repo: "github.com/owner/repo",
    path: "skills/shared",
    foundOn: ["alpha", "beta", "gamma"],
  });
  assert.match(origin.repo, repoPattern);
});

test("does not take a folder from repo-less content matched by hash", () => {
  const group = merged(
    [
      listing("known", {
        repo: "github.com/o/r",
        contentHash: "same-content",
      }),
      listing("repo-less", {
        path: "other/s",
        contentHash: "same-content",
      }),
    ],
    "known",
  );
  assert.deepEqual(resolveMergedSkillOrigin(group), {
    status: "unresolved",
    reason: "no-explicit-folder",
    foundOn: ["known", "repo-less"],
  });
});

test("preserves an explicitly stated repository root folder", () => {
  const group = merged(
    [
      listing("root-site", {
        repo: "github.com/example/root-skill",
        path: ".",
      }),
    ],
    "root-site",
  );
  assert.deepEqual(resolveMergedSkillOrigin(group), {
    status: "resolved",
    repo: "github.com/example/root-skill",
    path: ".",
    foundOn: ["root-site"],
  });
});

test("keeps two same-name folders distinct and resolves each stated folder", () => {
  const input = [
    listing("first", {
      repo: "github.com/example/skills",
      path: "first/shared-skill",
    }),
    listing("second", {
      repo: "github.com/example/skills",
      path: "second/shared-skill",
    }),
  ];
  const groups = mergeListings(input);
  assert.equal(groups.length, 2);
  assert.deepEqual(
    groups
      .map((group) => resolveMergedSkillOrigin(group))
      .map((origin) =>
        origin.status === "resolved" ? origin.path : origin.reason,
      ),
    ["first/shared-skill", "second/shared-skill"],
  );
});

test("does not choose a repository for content shared by two repositories", () => {
  const hash = "same-content";
  const input = [
    listing("repo-a", {
      repo: "github.com/a/skills",
      path: "shared-skill",
      contentHash: hash,
    }),
    listing("repo-b", {
      repo: "github.com/b/skills",
      path: "shared-skill",
      contentHash: hash,
    }),
    listing("hidden", { contentHash: hash }),
  ];
  const group = merged(input, "hidden");
  assert.deepEqual(resolveMergedSkillOrigin(group), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["hidden"],
  });
});

test("explains when listing URLs are the only available evidence", () => {
  const group = merged([listing("catalog")], "catalog");
  assert.equal(
    resolveMergedSkillOrigin(group).reason,
    "no-original-repository",
  );
});

test("explains when content matches without a known repository", () => {
  const group = merged(
    [
      listing("catalog-a", { contentHash: "equal" }),
      listing("catalog-b", { contentHash: "equal" }),
    ],
    "catalog-a",
  );
  assert.equal(
    resolveMergedSkillOrigin(group).reason,
    "no-original-repository",
  );
});

test("does not infer a folder from an unresolved branch path", () => {
  const group = merged(
    [
      listing("branch-site", {
        repo: "github.com/example/skills",
        refAndPath: "feature/new/shared-skill",
      }),
    ],
    "branch-site",
  );
  assert.equal(
    resolveMergedSkillOrigin(group).reason,
    "unresolved-branch-path",
  );
});

test("uses an explicit folder that mergeListings matched to a branch path", () => {
  const group = merged(
    [
      listing("explicit", {
        repo: "github.com/example/skills",
        path: "skills/shared",
      }),
      listing("branch", {
        repo: "github.com/example/skills",
        refAndPath: "feature/release/skills/shared",
      }),
    ],
    "branch",
  );
  assert.deepEqual(resolveMergedSkillOrigin(group), {
    status: "resolved",
    repo: "github.com/example/skills",
    path: "skills/shared",
    foundOn: ["branch", "explicit"],
  });
});

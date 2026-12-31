import test from "node:test";
import assert from "node:assert/strict";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const fixedNow = () => Date.UTC(2026, 11, 30, 12, 0, 0);

function assertNotPromoted(listing) {
  assert.equal(Object.hasOwn(listing, "official"), false);
  assert.equal(Object.hasOwn(listing, "path"), false);
  assert.equal(Object.hasOwn(listing, "commit"), false);
  assert.equal(Object.hasOwn(listing, "sourceVersion"), false);
}

function buildSyntheticReplay() {
  return {
    source: "skillsmp",
    kind: "search",
    exchanges: [
      {
        purpose: "filtered creator page 1",
        request: {
          method: "GET",
          url: "https://skillsmp.com/api/v1/skills/search?creator=creator-a&q=workflow&limit=10",
          auth: "none",
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: {
            success: true,
            data: {
              skills: [
                {
                  name: "shared-flow",
                  author: "Creator-A",
                  description: "Creator-A listing in Owner-One repo.",
                  githubUrl:
                    "https://github.com/Repo-Owner-One/Shared-Skills/tree/main/skills/shared-flow",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/shared-skills/skills-shared-flow",
                  stars: 42,
                },
                {
                  name: "other-owner-flow",
                  author: "creator-a",
                  description: "creator-a listing in Owner-Two repo.",
                  githubUrl:
                    "https://github.com/Repo-Owner-Two/Other-Skills/tree/main/skills/other-owner-flow",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/other-skills/skills-other-owner-flow",
                  stars: 17,
                },
                {
                  name: "shared-flow",
                  author: "other-creator",
                  description: "Conflicting creator for same repo and folder.",
                  githubUrl:
                    "https://github.com/repo-owner-one/shared-skills/tree/main/skills/shared-flow",
                  skillUrl:
                    "https://skillsmp.com/creators/other-creator/shared-skills/skills-shared-flow",
                  stars: 42,
                },
                {
                  name: "no-author-flow",
                  description: "Missing author under repo matching creator.",
                  githubUrl:
                    "https://github.com/creator-a/own-repo/tree/main/skills/no-author-flow",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/own-repo/skills-no-author-flow",
                  stars: 5,
                },
              ],
              pagination: {
                page: 1,
                limit: 10,
                total: 7,
                totalPages: 2,
                hasNext: true,
                hasPrev: false,
                totalIsExact: false,
              },
            },
          },
        },
      },
      {
        purpose: "filtered creator page 2",
        request: {
          method: "GET",
          url: "https://skillsmp.com/api/v1/skills/search?creator=creator-a&q=workflow&limit=10&page=2",
          auth: "none",
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: {
            success: true,
            data: {
              skills: [
                {
                  name: "root-flow",
                  author: "CREATOR-A",
                  description: "Skill at repository root without tree path.",
                  githubUrl: "https://github.com/Repo-Owner-One/Root-Flow",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/root-flow/root-flow",
                  stars: 9,
                },
                {
                  name: "folder-alpha",
                  author: "creator-a",
                  description: "First folder in a multi-skill repository.",
                  githubUrl:
                    "https://github.com/Repo-Owner-One/Multi-Repo/tree/main/skills/alpha",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/multi-repo/skills-alpha",
                  stars: 11,
                },
                {
                  name: "folder-beta",
                  author: "Creator-A",
                  description: "Second folder in the same repository.",
                  githubUrl:
                    "https://github.com/repo-owner-one/multi-repo/tree/main/skills/beta",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/multi-repo/skills-beta",
                  stars: 13,
                },
              ],
              pagination: {
                page: 2,
                limit: 10,
                total: 7,
                totalPages: 2,
                hasNext: false,
                hasPrev: true,
                totalIsExact: false,
              },
            },
          },
        },
      },
      {
        purpose: "unfiltered search with conflicting claims and absent author",
        request: {
          method: "GET",
          url: "https://skillsmp.com/api/v1/skills/search?q=workflow&limit=10",
          auth: "none",
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: {
            success: true,
            data: {
              skills: [
                {
                  name: "shared-flow",
                  author: "Creator-A",
                  description: "First creator claim for shared repo.",
                  githubUrl:
                    "https://github.com/Repo-Owner-One/Shared-Skills/tree/main/skills/shared-flow",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/shared-skills/skills-shared-flow",
                  stars: 42,
                },
                {
                  name: "shared-flow",
                  author: "Other-Creator",
                  description: "Second creator claim for exact same repo.",
                  githubUrl:
                    "https://github.com/repo-owner-one/shared-skills/tree/main/skills/shared-flow",
                  skillUrl:
                    "https://skillsmp.com/creators/other-creator/shared-skills/skills-shared-flow",
                  stars: 42,
                },
                {
                  name: "no-author-flow",
                  description: "Absent author kept in unfiltered search.",
                  githubUrl:
                    "https://github.com/Repo-Owner-One/No-Author/tree/main",
                  skillUrl:
                    "https://skillsmp.com/creators/unknown/no-author/no-author-flow",
                  stars: 3,
                },
                {
                  name: "folder-alpha",
                  author: "creator-a",
                  description: "Folder alpha in multi-skill repo.",
                  githubUrl:
                    "https://github.com/Repo-Owner-One/Multi-Repo/tree/main/skills/alpha",
                  skillUrl:
                    "https://skillsmp.com/creators/creator-a/multi-repo/skills-alpha",
                  stars: 11,
                },
                {
                  name: "folder-beta",
                  author: "other-creator",
                  description: "Folder beta claimed by another creator.",
                  githubUrl:
                    "https://github.com/repo-owner-one/multi-repo/tree/main/skills/beta",
                  skillUrl:
                    "https://skillsmp.com/creators/other-creator/multi-repo/skills-beta",
                  stars: 13,
                },
                {
                  name: "root-flow",
                  author: "other-creator",
                  description: "Repository root skill with another creator.",
                  githubUrl: "https://github.com/repo-owner-one/root-flow",
                  skillUrl:
                    "https://skillsmp.com/creators/other-creator/root-flow/root-flow",
                  stars: 9,
                },
              ],
              pagination: {
                page: 1,
                limit: 10,
                total: 6,
                totalPages: 1,
                hasNext: false,
                hasPrev: false,
                totalIsExact: true,
              },
            },
          },
        },
      },
    ],
  };
}

test("creator filter keeps actual creator and repo evidence across multiple owners, root, and folders without promoting to verified publisher", async () => {
  const fetch = createReplayFetch(buildSyntheticReplay(), {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = createSkillsmpConnector({ fetch, now: fixedNow });

  const page1 = await connector.search({
    text: "workflow",
    owner: "creator-a",
    limit: 10,
  });
  assert.equal(page1.ok, true);
  assert.equal(page1.more, true);
  assert.equal(page1.dropped, 2);

  const page2 = await connector.search({
    text: "workflow",
    owner: "creator-a",
    limit: 10,
    page: 2,
  });
  assert.equal(page2.ok, true);
  assert.equal(page2.more, false);
  assert.equal(page2.dropped, 0);

  const combined = [...page1.results, ...page2.results];
  assert.equal(combined.length, 5);
  for (const item of combined) {
    assert.equal(item.provider?.toLowerCase(), "creator-a");
    assertNotPromoted(item);
  }

  // Case differences in author are preserved; repo owners remain distinct and lowercased.
  const byName = new Map(combined.map((item) => [item.name, item]));
  assert.equal(byName.get("shared-flow")?.provider, "Creator-A");
  assert.equal(
    byName.get("shared-flow")?.repo,
    "github.com/repo-owner-one/shared-skills",
  );
  assert.equal(
    byName.get("shared-flow")?.refAndPath,
    "main/skills/shared-flow",
  );

  assert.equal(byName.get("other-owner-flow")?.provider, "creator-a");
  assert.equal(
    byName.get("other-owner-flow")?.repo,
    "github.com/repo-owner-two/other-skills",
  );

  assert.equal(byName.get("root-flow")?.provider, "CREATOR-A");
  assert.equal(
    byName.get("root-flow")?.repo,
    "github.com/repo-owner-one/root-flow",
  );
  assert.equal(Object.hasOwn(byName.get("root-flow"), "refAndPath"), false);

  assert.equal(
    byName.get("folder-alpha")?.repo,
    "github.com/repo-owner-one/multi-repo",
  );
  assert.equal(byName.get("folder-alpha")?.refAndPath, "main/skills/alpha");
  assert.equal(
    byName.get("folder-beta")?.repo,
    "github.com/repo-owner-one/multi-repo",
  );
  assert.equal(byName.get("folder-beta")?.refAndPath, "main/skills/beta");

  // Absent author and conflicting creator were dropped by the filter.
  assert.equal(byName.has("no-author-flow"), false);

  // Merge filtered results and verify evidence is retained without official promotion.
  const merged = mergeListings(combined);
  assert.equal(merged.length, 5);
  for (const group of merged) {
    assert.deepEqual(group.foundOn, ["skillsmp"]);
    assert.equal(group.listings.length, 1);
    assert.equal(Object.hasOwn(group, "official"), false);
    assert.equal(group.origin?.path, undefined);
    assertNotPromoted(group.listings[0]);
  }
});

test("merged listings preserve SkillsMP creator evidence alongside a path-bearing witness without promoting creator", async () => {
  const fetch = createReplayFetch(buildSyntheticReplay(), {
    mode: "sequential",
  });
  const connector = createSkillsmpConnector({ fetch, now: fixedNow });

  const page1 = await connector.search({
    text: "workflow",
    owner: "creator-a",
    limit: 10,
  });
  const page2 = await connector.search({
    text: "workflow",
    owner: "creator-a",
    limit: 10,
    page: 2,
  });
  assert.equal(page1.ok, true);
  assert.equal(page2.ok, true);

  const witnessShared = {
    source: "other-site",
    name: "shared-flow",
    listingUrl: "https://other.example/skills/shared-flow",
    repo: "github.com/REPO-OWNER-ONE/shared-skills",
    path: "skills/shared-flow",
  };
  const witnessRoot = {
    source: "other-site",
    name: "root-flow",
    listingUrl: "https://other.example/skills/root-flow",
    repo: "github.com/repo-owner-one/root-flow",
    path: ".",
  };
  const witnessAlpha = {
    source: "other-site",
    name: "folder-alpha",
    listingUrl: "https://other.example/skills/folder-alpha",
    repo: "github.com/repo-owner-one/multi-repo",
    path: "skills/alpha",
  };

  const merged = mergeListings([
    ...page1.results,
    ...page2.results,
    witnessShared,
    witnessRoot,
    witnessAlpha,
  ]);
  const byName = new Map(merged.map((group) => [group.name, group]));
  assert.equal(merged.length, 5);

  // Shared repo skill joins path-bearing witness while preserving creator claim.
  const shared = byName.get("shared-flow");
  assert.deepEqual(shared.foundOn, ["other-site", "skillsmp"]);
  assert.deepEqual(shared.origin, {
    repo: "github.com/repo-owner-one/shared-skills",
    path: "skills/shared-flow",
  });
  const sharedSkillsmp = shared.listings.find((l) => l.source === "skillsmp");
  assert.equal(sharedSkillsmp.provider, "Creator-A");
  assert.equal(sharedSkillsmp.repo, "github.com/repo-owner-one/shared-skills");
  assertNotPromoted(sharedSkillsmp);

  // Root skill joins path: "." witness when uniquely named.
  const root = byName.get("root-flow");
  assert.deepEqual(root.foundOn, ["other-site", "skillsmp"]);
  assert.deepEqual(root.origin, {
    repo: "github.com/repo-owner-one/root-flow",
    path: ".",
  });
  const rootSkillsmp = root.listings.find((l) => l.source === "skillsmp");
  assert.equal(rootSkillsmp.provider, "CREATOR-A");
  assertNotPromoted(rootSkillsmp);

  // Multi-folder repo keeps folder-alpha joined with witness and folder-beta separate.
  const alpha = byName.get("folder-alpha");
  assert.deepEqual(alpha.origin, {
    repo: "github.com/repo-owner-one/multi-repo",
    path: "skills/alpha",
  });
  const beta = byName.get("folder-beta");
  assert.deepEqual(beta.foundOn, ["skillsmp"]);
  assert.deepEqual(beta.origin, {
    repo: "github.com/repo-owner-one/multi-repo",
  });
});

test("unfiltered search retains conflicting creator claims, absent authors, repository roots, and multiple folders through merge", async () => {
  const fetch = createReplayFetch(buildSyntheticReplay());
  const connector = createSkillsmpConnector({ fetch, now: fixedNow });

  const result = await connector.search({ text: "workflow", limit: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.results.length, 6);

  for (const item of result.results) {
    assertNotPromoted(item);
  }

  const merged = mergeListings(result.results);
  const byName = new Map(merged.map((group) => [group.name, group]));
  assert.equal(merged.length, 5);

  // Both conflicting creator claims for the exact same repo and refAndPath are retained.
  const shared = byName.get("shared-flow");
  assert.equal(shared.listings.length, 2);
  assert.deepEqual(shared.listings.map((item) => item.provider).sort(), [
    "Creator-A",
    "Other-Creator",
  ]);
  assert.deepEqual(shared.origin, {
    repo: "github.com/repo-owner-one/shared-skills",
  });

  // Absent author is preserved with no provider field and its repo/ref evidence intact.
  const noAuthor = byName.get("no-author-flow");
  assert.equal(noAuthor.listings.length, 1);
  assert.equal(Object.hasOwn(noAuthor.listings[0], "provider"), false);
  assert.equal(
    noAuthor.listings[0].repo,
    "github.com/repo-owner-one/no-author",
  );
  assert.equal(noAuthor.listings[0].refAndPath, "main");
  assert.deepEqual(noAuthor.origin, {
    repo: "github.com/repo-owner-one/no-author",
  });

  // Multiple folders in the same repo stay distinct with their respective creators.
  const alpha = byName.get("folder-alpha");
  const beta = byName.get("folder-beta");
  assert.equal(alpha.listings[0].provider, "creator-a");
  assert.equal(beta.listings[0].provider, "other-creator");
  assert.equal(alpha.origin.repo, beta.origin.repo);
  assert.notEqual(alpha.id, beta.id);

  // Root skill keeps its conflicting creator claim and has no refAndPath.
  const root = byName.get("root-flow");
  assert.equal(root.listings[0].provider, "other-creator");
  assert.equal(Object.hasOwn(root.listings[0], "refAndPath"), false);
  assert.deepEqual(root.origin, {
    repo: "github.com/repo-owner-one/root-flow",
  });
});

test("case-insensitive owner filter still rejects absent authors and never rewrites mismatched repo owner", async () => {
  const replay = {
    exchanges: [
      {
        request: {
          method: "GET",
          url: "https://skillsmp.com/api/v1/skills/search?creator=Mixed-Case-User&q=audit&limit=10",
          auth: "none",
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: {
            success: true,
            data: {
              skills: [
                {
                  name: "audit-skill",
                  author: "mixed-case-user",
                  githubUrl:
                    "https://github.com/Actual-Owner/Audit-Repo/tree/release/v1/skills/audit",
                  skillUrl:
                    "https://skillsmp.com/creators/mixed-case-user/audit-repo/audit-skill",
                  stars: 8,
                },
                {
                  name: "authorless-audit",
                  githubUrl:
                    "https://github.com/Mixed-Case-User/Audit-Repo/tree/main/skills/authorless",
                  skillUrl:
                    "https://skillsmp.com/creators/mixed-case-user/audit-repo/authorless",
                  stars: 2,
                },
              ],
              pagination: { hasNext: false, total: 2, totalIsExact: true },
            },
          },
        },
      },
    ],
  };

  const fetch = createReplayFetch(replay, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = createSkillsmpConnector({ fetch, now: fixedNow });
  const result = await connector.search({
    text: "audit",
    owner: "Mixed-Case-User",
  });
  fetch.assertComplete();

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 1);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].provider, "mixed-case-user");
  assert.equal(result.results[0].repo, "github.com/actual-owner/audit-repo");
  assert.equal(result.results[0].refAndPath, "release/v1/skills/audit");
  assertNotPromoted(result.results[0]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { compareSourceContributionRemoval } from "../packages/core/src/merge-source-contribution-removal.ts";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);

function hasInstallAction(value, seen = new Set()) {
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasInstallAction(item, seen));
  }
  for (const [key, item] of Object.entries(value)) {
    if (/^(install|installAction|installCommand|action|command)$/i.test(key)) {
      return true;
    }
    if (hasInstallAction(item, seen)) return true;
  }
  return false;
}

function compareBothOrders(before, after, skippedSource) {
  const beforeSnapshot = structuredClone(before);
  const afterSnapshot = structuredClone(after);
  const forward = compareSourceContributionRemoval({
    before,
    after,
    skippedSource,
  });
  const reversed = compareSourceContributionRemoval({
    before: [...before].reverse(),
    after: [...after].reverse(),
    skippedSource,
  });
  assert.deepEqual(reversed, forward);
  assert.deepEqual(before, beforeSnapshot);
  assert.deepEqual(after, afterSnapshot);
  assert.equal(hasInstallAction(forward), false);
  return forward;
}

test("retains merged origin across site removal, label renames, and site restoration in both orders", () => {
  const baseline = [
    {
      source: "site-alpha",
      name: "release-check",
      listingUrl: "https://alpha.example.test/skills/release-check",
      repo: "github.com/example-org/toolkit",
      path: "skills/release-check",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "release-check",
      listingUrl: "https://beta.example.test/skills/release-check",
      repo: "github.com/example-org/toolkit",
      path: "skills/release-check",
      contentHash: HASH_A,
    },
    {
      source: "site-gamma",
      name: "release-check",
      listingUrl: "https://gamma.example.test/skills/release-check",
      contentHash: HASH_A,
    },
  ];

  // Remove site-alpha and rename both surviving sites' display names and listing URLs,
  // while varying repository casing on site-beta.
  const removedAndRenamed = [
    {
      source: "site-beta",
      name: "release-guard-v2",
      listingUrl: "https://beta.example.test/catalog/release-guard-v2",
      repo: "GitHub.com/Example-Org/Toolkit",
      path: "skills/release-check",
      contentHash: HASH_A,
    },
    {
      source: "site-gamma",
      name: "toolkit-release-audit",
      listingUrl: "https://gamma.example.test/v2/toolkit-release-audit",
      contentHash: HASH_A,
    },
  ];

  const duringRemoval = compareBothOrders(
    baseline,
    removedAndRenamed,
    "site-alpha",
  );

  assert.deepEqual(duringRemoval.summary, {
    beforeCount: 1,
    afterCount: 1,
    unchangedCount: 0,
    survivingFewerCreditsCount: 1,
    vanishedCount: 0,
    splitCount: 0,
    mergedCount: 0,
    ambiguousCount: 0,
    recoveredCount: 0,
    appearedCount: 0,
    uncertainCount: 0,
  });
  assert.equal(duringRemoval.appeared.length, 0);

  const [removalEntry] = duringRemoval.entries;
  assert.equal(removalEntry.kind, "surviving-fewer-credits");
  assert.equal(removalEntry.surviving, true);
  assert.deepEqual(removalEntry.beforeFoundOn, [
    "site-alpha",
    "site-beta",
    "site-gamma",
  ]);
  assert.deepEqual(removalEntry.afterFoundOn, ["site-beta", "site-gamma"]);
  assert.deepEqual(removalEntry.retainedSources, ["site-beta", "site-gamma"]);
  assert.deepEqual(removalEntry.lostSources, ["site-alpha"]);
  assert.deepEqual(removalEntry.gainedSources, []);
  assert.deepEqual(removalEntry.beforeAttribution, {
    status: "resolved",
    repo: "github.com/example-org/toolkit",
    path: "skills/release-check",
  });
  assert.deepEqual(removalEntry.afterAttribution, {
    status: "resolved",
    repo: "github.com/example-org/toolkit",
    path: "skills/release-check",
  });
  assert.equal(removalEntry.attributionLost, false);
  assert.equal(removalEntry.attributionGained, false);
  assert.equal(removalEntry.uncertain, false);
  assert.deepEqual(removalEntry.uncertaintyReasons, []);

  // Restore site-alpha back into the original baseline (labels revert too).
  const afterRestore = compareBothOrders(
    removedAndRenamed,
    baseline,
    "site-alpha",
  );

  assert.deepEqual(afterRestore.summary, {
    beforeCount: 1,
    afterCount: 1,
    unchangedCount: 0,
    survivingFewerCreditsCount: 0,
    vanishedCount: 0,
    splitCount: 0,
    mergedCount: 0,
    ambiguousCount: 0,
    recoveredCount: 1,
    appearedCount: 0,
    uncertainCount: 0,
  });
  assert.equal(afterRestore.appeared.length, 0);

  const [recoveredEntry] = afterRestore.entries;
  assert.equal(recoveredEntry.kind, "recovered");
  assert.equal(recoveredEntry.surviving, true);
  assert.deepEqual(recoveredEntry.beforeFoundOn, ["site-beta", "site-gamma"]);
  assert.deepEqual(recoveredEntry.afterFoundOn, [
    "site-alpha",
    "site-beta",
    "site-gamma",
  ]);
  assert.deepEqual(recoveredEntry.retainedSources, ["site-beta", "site-gamma"]);
  assert.deepEqual(recoveredEntry.lostSources, []);
  assert.deepEqual(recoveredEntry.gainedSources, ["site-alpha"]);
  assert.deepEqual(recoveredEntry.beforeAttribution, {
    status: "resolved",
    repo: "github.com/example-org/toolkit",
    path: "skills/release-check",
  });
  assert.deepEqual(recoveredEntry.afterAttribution, {
    status: "resolved",
    repo: "github.com/example-org/toolkit",
    path: "skills/release-check",
  });
  assert.equal(recoveredEntry.attributionLost, false);
  assert.equal(recoveredEntry.attributionGained, false);
  assert.equal(recoveredEntry.uncertain, false);
  assert.deepEqual(recoveredEntry.uncertaintyReasons, []);
});

test("never infers continuity from display name alone for unrelated namesakes", () => {
  const before = [
    {
      source: "site-alpha",
      name: "deploy-helper",
      listingUrl: "https://alpha.example.test/skills/deploy-helper",
      repo: "github.com/org-one/ops",
      path: "skills/deploy-helper",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "deploy-helper",
      listingUrl: "https://beta.example.test/skills/deploy-helper",
      contentHash: HASH_B,
    },
  ];
  const after = [
    {
      source: "site-gamma",
      name: "deploy-helper",
      listingUrl: "https://gamma.example.test/skills/deploy-helper",
      repo: "github.com/org-two/ops",
      path: "skills/deploy-helper",
      contentHash: HASH_C,
    },
    {
      source: "site-delta",
      name: "deploy-helper",
      listingUrl: "https://delta.example.test/skills/deploy-helper",
    },
  ];

  const result = compareBothOrders(before, after, "site-alpha");

  assert.equal(result.summary.beforeCount, 2);
  assert.equal(result.summary.afterCount, 2);
  assert.equal(result.summary.vanishedCount, 2);
  assert.equal(result.summary.appearedCount, 2);
  assert.equal(result.summary.survivingFewerCreditsCount, 0);
  assert.equal(result.summary.unchangedCount, 0);
});

test("treats folder case differences as distinct origins", () => {
  const before = [
    {
      source: "site-alpha",
      name: "audit",
      listingUrl: "https://alpha.example.test/skills/audit",
      repo: "github.com/example-org/toolkit",
      path: "skills/audit",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "audit",
      listingUrl: "https://beta.example.test/skills/audit",
      repo: "github.com/example-org/toolkit",
      path: "skills/audit",
      contentHash: HASH_A,
    },
  ];
  const after = [
    {
      source: "site-beta",
      name: "audit-renamed",
      listingUrl: "https://beta.example.test/v2/audit",
      repo: "github.com/example-org/toolkit",
      path: "skills/Audit",
      contentHash: HASH_A,
    },
  ];

  const result = compareBothOrders(before, after, "site-alpha");

  assert.equal(result.summary.beforeCount, 1);
  assert.equal(result.summary.afterCount, 1);
  assert.equal(result.summary.vanishedCount, 1);
  assert.equal(result.summary.appearedCount, 1);
  assert.equal(result.summary.survivingFewerCreditsCount, 0);
});

test("keeps root folder '.' separate from missing path", () => {
  const before = [
    {
      source: "site-alpha",
      name: "root-skill",
      listingUrl: "https://alpha.example.test/root-skill",
      repo: "github.com/example-org/single",
      path: ".",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "root-skill",
      listingUrl: "https://beta.example.test/root-skill",
      repo: "github.com/example-org/single",
      path: ".",
      contentHash: HASH_A,
    },
  ];
  const after = [
    {
      source: "site-beta",
      name: "root-skill-v2",
      listingUrl: "https://beta.example.test/v2/root-skill",
      repo: "github.com/example-org/single",
      contentHash: HASH_A,
    },
  ];

  const result = compareBothOrders(before, after, "site-alpha");

  assert.equal(result.summary.beforeCount, 1);
  assert.equal(result.summary.afterCount, 1);
  assert.equal(result.summary.vanishedCount, 1);
  assert.equal(result.summary.appearedCount, 1);
  assert.equal(result.summary.survivingFewerCreditsCount, 0);

  const [vanished] = result.entries;
  assert.deepEqual(vanished.beforeAttribution, {
    status: "resolved",
    repo: "github.com/example-org/single",
    path: ".",
  });
  const [appeared] = result.appeared;
  assert.deepEqual(appeared.attribution, {
    status: "unresolved",
    reason: "no-explicit-folder",
  });
});

test("does not reconcile groups with conflicting repository, folder, or branch-path evidence", () => {
  const before = [
    {
      source: "site-alpha",
      name: "conflict-skill",
      listingUrl: "https://alpha.example.test/conflict",
      repo: "github.com/example-org/toolkit",
      path: "skills/conflict",
      contentHash: HASH_A,
    },
  ];

  // Same contentHash and same repo with a different folder, plus a competing repo
  // and a repo-less listing: none has the before group's exact resolved origin.
  const afterConflicting = [
    {
      source: "site-beta",
      name: "conflict-skill",
      listingUrl: "https://beta.example.test/conflict",
      repo: "github.com/example-org/toolkit",
      path: "skills/conflict-fork",
      contentHash: HASH_A,
    },
    {
      source: "site-gamma",
      name: "conflict-skill",
      listingUrl: "https://gamma.example.test/conflict",
      repo: "github.com/other-org/toolkit",
      path: "skills/conflict",
      contentHash: HASH_A,
    },
    {
      source: "site-delta",
      name: "conflict-skill",
      listingUrl: "https://delta.example.test/conflict",
      contentHash: HASH_A,
    },
  ];

  const conflictResult = compareBothOrders(
    before,
    afterConflicting,
    "site-alpha",
  );
  assert.equal(conflictResult.summary.vanishedCount, 1);
  assert.equal(conflictResult.summary.survivingFewerCreditsCount, 0);
  assert.equal(conflictResult.summary.appearedCount, 3);

  // When one surviving listing uniquely matches the resolved origin, only that
  // group reconciles while competing repo and repo-less groups remain appeared.
  const afterWithCompetingAndMatch = [
    {
      source: "site-beta",
      name: "conflict-renamed",
      listingUrl: "https://beta.example.test/conflict",
      repo: "github.com/example-org/toolkit",
      path: "skills/conflict",
      contentHash: HASH_A,
    },
    {
      source: "site-gamma",
      name: "conflict-renamed",
      listingUrl: "https://gamma.example.test/conflict",
      repo: "github.com/other-org/toolkit",
      path: "skills/conflict",
      contentHash: HASH_A,
    },
    {
      source: "site-delta",
      name: "conflict-renamed",
      listingUrl: "https://delta.example.test/conflict",
      contentHash: HASH_A,
    },
  ];

  const mixedResult = compareBothOrders(
    before,
    afterWithCompetingAndMatch,
    "site-alpha",
  );
  assert.equal(mixedResult.summary.vanishedCount, 0);
  assert.equal(mixedResult.summary.survivingFewerCreditsCount, 1);
  assert.equal(mixedResult.summary.appearedCount, 2);
  assert.deepEqual(mixedResult.entries[0].retainedSources, []);
  assert.deepEqual(mixedResult.entries[0].lostSources, ["site-alpha"]);
  assert.deepEqual(mixedResult.entries[0].gainedSources, ["site-beta"]);

  // Unresolved branch/path ref without explicit path.
  const afterBranchPath = [
    {
      source: "site-beta",
      name: "conflict-renamed",
      listingUrl: "https://beta.example.test/conflict",
      repo: "github.com/example-org/toolkit",
      refAndPath: "main/skills/conflict",
      contentHash: HASH_A,
    },
  ];

  const branchPathResult = compareBothOrders(
    before,
    afterBranchPath,
    "site-alpha",
  );
  assert.equal(branchPathResult.summary.vanishedCount, 1);
  assert.equal(branchPathResult.summary.appearedCount, 1);
  assert.deepEqual(branchPathResult.appeared[0].attribution, {
    status: "unresolved",
    reason: "unresolved-branch-path",
  });
});

test("preserves existing split and collapse explanations when evidence is unchanged", () => {
  // Split case: removing a bridge source splits one group into attributed + unattributed.
  const splitBefore = [
    {
      source: "site-alpha",
      name: "doc-sync",
      listingUrl: "https://alpha.example.test/skills/doc-sync",
      repo: "github.com/example-org/docs",
      path: "skills/doc-sync",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "doc-sync",
      listingUrl: "https://beta.example.test/skills/doc-sync",
      repo: "github.com/example-org/docs",
      path: "skills/doc-sync",
      contentHash: HASH_B,
    },
    {
      source: "site-gamma",
      name: "doc-sync",
      listingUrl: "https://gamma.example.test/skills/doc-sync",
      contentHash: HASH_A,
    },
    {
      source: "site-delta",
      name: "doc-sync",
      listingUrl: "https://delta.example.test/skills/doc-sync",
      contentHash: HASH_B,
    },
  ];
  const splitResult = compareBothOrders(
    splitBefore,
    splitBefore.filter((item) => item.source !== "site-alpha"),
    "site-alpha",
  );
  assert.equal(splitResult.summary.splitCount, 1);
  assert.equal(splitResult.summary.uncertainCount, 1);
  assert.deepEqual(splitResult.entries[0].uncertaintyReasons, [
    "no-original-repository",
    "split-after-source-removal",
  ]);

  // Collapse case: removing one of two competing repos collapses the remaining groups.
  const collapseBefore = [
    {
      source: "site-alpha",
      name: "shared-hash-skill",
      listingUrl: "https://alpha.example.test/skills/shared",
      repo: "github.com/org-one/repo",
      path: "skills/shared",
      contentHash: HASH_C,
    },
    {
      source: "site-beta",
      name: "shared-hash-skill",
      listingUrl: "https://beta.example.test/skills/shared",
      repo: "github.com/org-two/repo",
      path: "skills/shared",
      contentHash: HASH_C,
    },
    {
      source: "site-gamma",
      name: "shared-hash-skill",
      listingUrl: "https://gamma.example.test/skills/shared",
      contentHash: HASH_C,
    },
  ];
  const collapseResult = compareBothOrders(
    collapseBefore,
    collapseBefore.filter((item) => item.source !== "site-alpha"),
    "site-alpha",
  );
  assert.equal(collapseResult.summary.vanishedCount, 1);
  assert.equal(collapseResult.summary.mergedCount, 2);
  assert.equal(collapseResult.summary.uncertainCount, 2);
  for (const entry of collapseResult.entries.filter(
    (item) => item.kind === "merged",
  )) {
    assert.deepEqual(entry.uncertaintyReasons, [
      "collapsed-after-source-removal",
    ]);
  }
});

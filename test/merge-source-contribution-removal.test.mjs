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

test("three sites sharing a skill survive with fewer credits when one site is skipped", () => {
  const before = [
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
  const after = before.filter((item) => item.source !== "site-alpha");

  const result = compareSourceContributionRemoval({
    before,
    after,
    skippedSource: "site-alpha",
  });

  assert.equal(result.skippedSource, "site-alpha");
  assert.equal(result.summary.beforeCount, 1);
  assert.equal(result.summary.afterCount, 1);
  assert.equal(result.summary.survivingFewerCreditsCount, 1);
  assert.equal(result.summary.vanishedCount, 0);
  assert.equal(result.summary.ambiguousCount, 0);
  assert.equal(result.summary.uncertainCount, 0);
  assert.equal(result.appeared.length, 0);

  const [entry] = result.entries;
  assert.equal(entry.kind, "surviving-fewer-credits");
  assert.equal(entry.surviving, true);
  assert.deepEqual(entry.beforeFoundOn, [
    "site-alpha",
    "site-beta",
    "site-gamma",
  ]);
  assert.deepEqual(entry.afterFoundOn, ["site-beta", "site-gamma"]);
  assert.deepEqual(entry.retainedSources, ["site-beta", "site-gamma"]);
  assert.deepEqual(entry.lostSources, ["site-alpha"]);
  assert.deepEqual(entry.gainedSources, []);
  assert.deepEqual(entry.beforeAttribution, {
    status: "resolved",
    repo: "github.com/example-org/toolkit",
    path: "skills/release-check",
  });
  assert.deepEqual(entry.afterAttribution, {
    status: "resolved",
    repo: "github.com/example-org/toolkit",
    path: "skills/release-check",
  });
  assert.equal(entry.attributionLost, false);
  assert.equal(entry.uncertain, false);
  assert.deepEqual(entry.uncertaintyReasons, []);
  assert.equal(hasInstallAction(result), false);
});

test("identical names in separate folders stay separate and report vanished vs surviving", () => {
  const before = [
    {
      source: "site-alpha",
      name: "deploy",
      listingUrl: "https://alpha.example.test/skills/deploy-a",
      repo: "github.com/example-org/ops",
      path: "skills/deploy-a",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "deploy",
      listingUrl: "https://beta.example.test/skills/deploy-a",
      repo: "github.com/example-org/ops",
      path: "skills/deploy-a",
      contentHash: HASH_A,
    },
    {
      source: "site-gamma",
      name: "deploy",
      listingUrl: "https://gamma.example.test/skills/deploy-b",
      repo: "github.com/example-org/ops",
      path: "skills/deploy-b",
      contentHash: HASH_B,
    },
  ];
  const after = before.filter((item) => item.source !== "site-gamma");

  const result = compareSourceContributionRemoval({
    before,
    after,
    skippedSource: "site-gamma",
  });

  assert.equal(result.summary.beforeCount, 2);
  assert.equal(result.summary.afterCount, 1);
  assert.equal(result.summary.unchangedCount, 1);
  assert.equal(result.summary.vanishedCount, 1);
  assert.equal(result.summary.uncertainCount, 0);

  const unchanged = result.entries.find((entry) => entry.kind === "unchanged");
  const vanished = result.entries.find((entry) => entry.kind === "vanished");

  assert.ok(unchanged);
  assert.deepEqual(unchanged.beforeAttribution, {
    status: "resolved",
    repo: "github.com/example-org/ops",
    path: "skills/deploy-a",
  });
  assert.deepEqual(unchanged.afterAttribution, {
    status: "resolved",
    repo: "github.com/example-org/ops",
    path: "skills/deploy-a",
  });
  assert.deepEqual(unchanged.retainedSources, ["site-alpha", "site-beta"]);

  assert.ok(vanished);
  assert.equal(vanished.surviving, false);
  assert.deepEqual(vanished.beforeFoundOn, ["site-gamma"]);
  assert.deepEqual(vanished.afterFoundOn, []);
  assert.deepEqual(vanished.lostSources, ["site-gamma"]);
  assert.equal(vanished.afterAttribution, null);
  assert.deepEqual(vanished.beforeAttribution, {
    status: "resolved",
    repo: "github.com/example-org/ops",
    path: "skills/deploy-b",
  });
  assert.equal(hasInstallAction(result), false);
});

test("removing the only repository-providing source reports uncertainty and invents no attribution", () => {
  const before = [
    {
      source: "site-alpha",
      name: "lint-plan",
      listingUrl: "https://alpha.example.test/skills/lint-plan",
      repo: "github.com/example-org/linters",
      path: "skills/lint-plan",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "lint-plan",
      listingUrl: "https://beta.example.test/skills/lint-plan",
      contentHash: HASH_A,
    },
    {
      source: "site-gamma",
      name: "lint-plan",
      listingUrl: "https://gamma.example.test/skills/lint-plan",
      contentHash: HASH_A,
    },
  ];
  const after = before.filter((item) => item.source !== "site-alpha");

  const result = compareSourceContributionRemoval({
    before,
    after,
    skippedSource: "site-alpha",
  });

  assert.equal(result.summary.beforeCount, 1);
  assert.equal(result.summary.afterCount, 1);
  assert.equal(result.summary.ambiguousCount, 1);
  assert.equal(result.summary.uncertainCount, 1);

  const [entry] = result.entries;
  assert.equal(entry.kind, "ambiguous");
  assert.equal(entry.surviving, true);
  assert.equal(entry.attributionLost, true);
  assert.equal(entry.uncertain, true);
  assert.deepEqual(entry.lostSources, ["site-alpha"]);
  assert.deepEqual(entry.retainedSources, ["site-beta", "site-gamma"]);
  assert.deepEqual(entry.beforeAttribution, {
    status: "resolved",
    repo: "github.com/example-org/linters",
    path: "skills/lint-plan",
  });
  assert.deepEqual(entry.afterAttribution, {
    status: "unresolved",
    reason: "no-original-repository",
  });
  assert.deepEqual(entry.uncertaintyReasons, ["no-original-repository"]);
  assert.equal(result.after[0].origin, null);
  assert.equal(hasInstallAction(result), false);
});

test("removing a bridge source exposes a split with an unattributed fragment", () => {
  const before = [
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
  const after = before.filter((item) => item.source !== "site-alpha");

  const result = compareSourceContributionRemoval({
    before,
    after,
    skippedSource: "site-alpha",
  });

  assert.equal(result.summary.beforeCount, 1);
  assert.equal(result.summary.afterCount, 2);
  assert.equal(result.summary.splitCount, 1);
  assert.equal(result.summary.uncertainCount, 1);

  const [entry] = result.entries;
  assert.equal(entry.kind, "split");
  assert.equal(entry.surviving, true);
  assert.equal(entry.uncertain, true);
  assert.equal(entry.attributionLost, true);
  assert.deepEqual(entry.lostSources, ["site-alpha"]);
  assert.deepEqual(entry.uncertaintyReasons, [
    "no-original-repository",
    "split-after-source-removal",
  ]);
  assert.equal(entry.afterGroups.length, 2);

  const attributed = entry.afterGroups.find(
    (group) => group.attribution.status === "resolved",
  );
  const unattributed = entry.afterGroups.find(
    (group) => group.attribution.status === "unresolved",
  );
  assert.ok(attributed);
  assert.deepEqual(attributed.attribution, {
    status: "resolved",
    repo: "github.com/example-org/docs",
    path: "skills/doc-sync",
  });
  assert.deepEqual(attributed.foundOn, ["site-beta", "site-delta"]);

  assert.ok(unattributed);
  assert.deepEqual(unattributed.attribution, {
    status: "unresolved",
    reason: "no-original-repository",
  });
  assert.deepEqual(unattributed.foundOn, ["site-gamma"]);
});

test("removing one of two competing repos flags previously hidden collapse ambiguity", () => {
  const before = [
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
  const after = before.filter((item) => item.source !== "site-alpha");

  const result = compareSourceContributionRemoval({
    before,
    after,
    skippedSource: "site-alpha",
  });

  assert.equal(result.summary.beforeCount, 3);
  assert.equal(result.summary.afterCount, 1);
  assert.equal(result.summary.vanishedCount, 1);
  assert.equal(result.summary.mergedCount, 2);
  assert.equal(result.summary.uncertainCount, 2);

  for (const entry of result.entries.filter((e) => e.kind === "merged")) {
    assert.equal(entry.uncertain, true);
    assert.deepEqual(entry.uncertaintyReasons, [
      "collapsed-after-source-removal",
    ]);
    assert.deepEqual(entry.afterAttribution, {
      status: "resolved",
      repo: "github.com/org-two/repo",
      path: "skills/shared",
    });
  }
});

test("removal followed by recovery restores credits, attribution, and vanished skills", () => {
  const baseline = [
    {
      source: "site-alpha",
      name: "lint-plan",
      listingUrl: "https://alpha.example.test/skills/lint-plan",
      repo: "github.com/example-org/linters",
      path: "skills/lint-plan",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "lint-plan",
      listingUrl: "https://beta.example.test/skills/lint-plan",
      contentHash: HASH_A,
    },
    {
      source: "site-alpha",
      name: "solo-skill",
      listingUrl: "https://alpha.example.test/skills/solo-skill",
      repo: "github.com/example-org/solo",
      path: "skills/solo-skill",
      contentHash: HASH_B,
    },
  ];
  const removed = baseline.filter((item) => item.source !== "site-alpha");

  const duringRemoval = compareSourceContributionRemoval({
    before: baseline,
    after: removed,
    skippedSource: "site-alpha",
  });
  assert.equal(duringRemoval.summary.ambiguousCount, 1);
  assert.equal(duringRemoval.summary.vanishedCount, 1);
  assert.equal(duringRemoval.summary.uncertainCount, 1);

  const afterRecovery = compareSourceContributionRemoval({
    before: removed,
    after: baseline,
    skippedSource: "site-alpha",
  });
  assert.equal(afterRecovery.summary.beforeCount, 1);
  assert.equal(afterRecovery.summary.afterCount, 2);
  assert.equal(afterRecovery.summary.recoveredCount, 1);
  assert.equal(afterRecovery.summary.appearedCount, 1);
  assert.equal(afterRecovery.summary.uncertainCount, 0);

  const [recovered] = afterRecovery.entries;
  assert.equal(recovered.kind, "recovered");
  assert.equal(recovered.attributionGained, true);
  assert.equal(recovered.uncertain, false);
  assert.deepEqual(recovered.gainedSources, ["site-alpha"]);
  assert.deepEqual(recovered.beforeAttribution, {
    status: "unresolved",
    reason: "no-original-repository",
  });
  assert.deepEqual(recovered.afterAttribution, {
    status: "resolved",
    repo: "github.com/example-org/linters",
    path: "skills/lint-plan",
  });

  const [appeared] = afterRecovery.appeared;
  assert.equal(appeared.name, "solo-skill");
  assert.deepEqual(appeared.foundOn, ["site-alpha"]);
  assert.deepEqual(appeared.attribution, {
    status: "resolved",
    repo: "github.com/example-org/solo",
    path: "skills/solo-skill",
  });
});

test("comparison is deterministic across input order and does not mutate inputs", () => {
  const before = [
    {
      source: "site-gamma",
      name: "audit",
      listingUrl: "https://gamma.example.test/skills/audit",
      contentHash: HASH_A,
    },
    {
      source: "site-alpha",
      name: "audit",
      listingUrl: "https://alpha.example.test/skills/audit",
      repo: "github.com/example-org/audit",
      path: "skills/audit",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "audit",
      listingUrl: "https://beta.example.test/skills/audit",
      repo: "github.com/example-org/audit",
      path: "skills/audit",
      contentHash: HASH_A,
    },
    {
      source: "site-delta",
      name: "audit",
      listingUrl: "https://delta.example.test/skills/audit",
      repo: "github.com/other-org/audit",
      path: "skills/audit-other",
      contentHash: HASH_B,
    },
  ];
  const after = before.filter((item) => item.source !== "site-alpha");
  const beforeSnapshot = structuredClone(before);
  const afterSnapshot = structuredClone(after);

  const forward = compareSourceContributionRemoval({
    before,
    after,
    skippedSource: "site-alpha",
  });
  const reversed = compareSourceContributionRemoval({
    before: [...before].reverse(),
    after: [...after].reverse(),
    skippedSource: "site-alpha",
  });

  assert.deepEqual(reversed, forward);
  assert.deepEqual(before, beforeSnapshot);
  assert.deepEqual(after, afterSnapshot);
});

test("keeps original repository and folder paired without mixing metadata", () => {
  const before = [
    {
      source: "site-alpha",
      name: "mixed-origin",
      listingUrl: "https://alpha.example.test/skills/mixed",
      repo: "github.com/org-a/repo",
      path: "skills/a",
      contentHash: HASH_A,
    },
    {
      source: "site-beta",
      name: "mixed-origin",
      listingUrl: "https://beta.example.test/skills/mixed",
      repo: "github.com/org-a/repo",
      path: "skills/a",
      contentHash: HASH_A,
    },
    {
      source: "site-gamma",
      name: "mixed-origin",
      listingUrl: "https://gamma.example.test/skills/mixed",
      repo: "github.com/org-b/repo",
      path: "skills/b",
      contentHash: HASH_B,
    },
  ];
  const after = before.filter((item) => item.source !== "site-alpha");

  const result = compareSourceContributionRemoval({
    before,
    after,
    skippedSource: "site-alpha",
  });

  assert.equal(result.summary.beforeCount, 2);
  assert.equal(result.summary.afterCount, 2);
  assert.equal(result.summary.survivingFewerCreditsCount, 1);
  assert.equal(result.summary.unchangedCount, 1);

  const survivor = result.entries.find(
    (entry) => entry.kind === "surviving-fewer-credits",
  );
  assert.deepEqual(survivor.afterAttribution, {
    status: "resolved",
    repo: "github.com/org-a/repo",
    path: "skills/a",
  });
  const other = result.entries.find((entry) => entry.kind === "unchanged");
  assert.deepEqual(other.afterAttribution, {
    status: "resolved",
    repo: "github.com/org-b/repo",
    path: "skills/b",
  });
});

test("handles empty batches cleanly", () => {
  const result = compareSourceContributionRemoval({
    before: [],
    after: [],
    skippedSource: "site-alpha",
  });

  assert.deepEqual(result.before, []);
  assert.deepEqual(result.after, []);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.appeared, []);
  assert.equal(result.summary.beforeCount, 0);
  assert.equal(result.summary.afterCount, 0);
  assert.equal(result.summary.uncertainCount, 0);
});

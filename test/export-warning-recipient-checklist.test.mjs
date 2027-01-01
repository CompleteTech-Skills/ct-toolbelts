import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  buildExportWarningRecipientChecklist,
  renderExportWarningRecipientChecklist,
} from "../packages/picker/src/export-warning-recipient-checklist.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "1111111122222222333333334444444455555555";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FP_C = `sha256:${"c".repeat(64)}`;

function makeEntry(items, overrides = {}) {
  const name = overrides.name ?? "recipient-checklist-belt";
  const version = overrides.version ?? "1.0.0";
  return {
    id: overrides.id ?? "a".repeat(64),
    origin: overrides.origin ?? "saved",
    name,
    version,
    storedAt: overrides.storedAt ?? "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name,
      version,
      items,
    },
  };
}

function assertReadOnlyFlags(checklist) {
  assert.equal(checklist.readOnly, true);
  assert.equal(checklist.exported, false);
  assert.equal(checklist.shared, false);
  assert.equal(checklist.serialized, false);
  assert.equal(checklist.handledCredentials, false);
  assert.equal(checklist.contactedNetwork, false);
  assert.equal(checklist.publicLoadPrediction, "not_predicted");
  assert.match(checklist.disclaimer, /does not predict.*public items.*load/i);
}

test("groups mixed private, unknown, missing, and conflicting warnings while counting items and origins separately", () => {
  const entry = makeEntry([
    {
      kind: "skill",
      name: "public-helper",
      repo: "github.com/example-org/public-skills",
      path: "skills/public-helper",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "private-one",
      repo: "github.com/Example-Org/Private-Skills",
      path: "skills/one",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "private-two",
      repo: "github.com/example-org/private-skills",
      path: "skills/two",
      commit: COMMIT_B,
    },
    {
      kind: "skill",
      name: "unknown-one",
      repo: "github.com/example-org/unknown-skills",
      path: "skills/mystery",
      commit: COMMIT_C,
    },
    {
      kind: "tool",
      server: "local-alpha",
      tools: [
        { name: "read_local", fingerprint: FP_A },
        { name: "write_local", fingerprint: FP_B },
      ],
    },
    {
      kind: "tool",
      server: "conflict-beta",
      package: "npm:@example-org/beta@1.2.3",
      url: "https://secret-user:secret-pass@beta.example.test/mcp?token=abc",
      tools: [{ name: "run_beta", fingerprint: FP_C }],
    },
    {
      kind: "tool",
      server: "portable-gamma",
      package: "npm:@example-org/gamma@2.0.0",
      tools: [{ name: "safe_tool", fingerprint: FP_A }],
    },
  ]);

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
      "github.com/example-org/private-skills": "private",
    },
  });

  const checklist = buildExportWarningRecipientChecklist(review, { entry });

  assert.equal(checklist.status, "warnings");
  assertReadOnlyFlags(checklist);
  assert.deepEqual(checklist.counts, {
    affectedSkillItems: 3,
    repositoriesToCheck: 2,
    privateRepositoriesToCheck: 1,
    unknownVisibilityRepositoriesToCheck: 1,
    privateSkillItems: 2,
    unknownVisibilitySkillItems: 1,
    affectedToolItems: 3,
    serversToCheck: 2,
    missingOriginServersToCheck: 1,
    conflictingOriginServersToCheck: 1,
    totalAffectedItems: 6,
    totalOriginsToCheck: 4,
  });

  assert.equal(checklist.repositories.length, 2);
  const privateGroup = checklist.repositories.find(
    (group) => group.repo === "github.com/example-org/private-skills",
  );
  const unknownGroup = checklist.repositories.find(
    (group) => group.repo === "github.com/example-org/unknown-skills",
  );
  assert.ok(privateGroup);
  assert.ok(unknownGroup);
  assert.equal(privateGroup.visibility, "private");
  assert.equal(privateGroup.itemCount, 2);
  assert.deepEqual(
    privateGroup.items.map((item) => [
      item.name,
      item.path,
      item.commit,
      item.visibility,
    ]),
    [
      ["private-one", "skills/one", COMMIT_A, "private"],
      ["private-two", "skills/two", COMMIT_B, "private"],
    ],
  );
  assert.match(privateGroup.guidance, /private repository/i);
  assert.doesNotMatch(privateGroup.guidance, /unknown visibility/i);

  assert.equal(unknownGroup.visibility, "unknown");
  assert.equal(unknownGroup.itemCount, 1);
  assert.deepEqual(
    unknownGroup.items.map((item) => [
      item.name,
      item.path,
      item.commit,
      item.visibility,
    ]),
    [["unknown-one", "skills/mystery", COMMIT_C, "unknown"]],
  );
  assert.match(unknownGroup.guidance, /unknown visibility/i);
  assert.match(unknownGroup.guidance, /confirm whether.*public or private/i);

  assert.equal(checklist.servers.length, 2);
  const missingServer = checklist.servers.find(
    (group) => group.server === "local-alpha",
  );
  const conflictingServer = checklist.servers.find(
    (group) => group.server === "conflict-beta",
  );
  assert.ok(missingServer);
  assert.ok(conflictingServer);
  assert.equal(missingServer.originKind, "missing");
  assert.equal(missingServer.toolCount, 2);
  assert.deepEqual(missingServer.tools, [
    { name: "read_local", revision: FP_A },
    { name: "write_local", revision: FP_B },
  ]);
  assert.equal(conflictingServer.originKind, "conflicting");
  assert.equal(conflictingServer.toolCount, 1);
  assert.deepEqual(conflictingServer.tools, [
    { name: "run_beta", revision: FP_C },
  ]);

  const page = renderPage(renderExportWarningRecipientChecklist(checklist));
  assert.match(page, /6 affected items across 4 origins to check/i);
  assert.match(page, /3 affected skills across 2 repositories/i);
  assert.match(page, /3 affected tools across 2 servers/i);
  assert.match(page, /private repository/i);
  assert.match(page, /unknown visibility/i);
  assert.match(page, /does not predict.*public items.*load/i);
  assert.match(page, new RegExp(COMMIT_A));
  assert.match(page, new RegExp(COMMIT_B));
  assert.match(page, new RegExp(COMMIT_C));
  assert.match(page, new RegExp(FP_A));
  assert.match(page, new RegExp(FP_B));
  assert.match(page, new RegExp(FP_C));
  assert.doesNotMatch(page, /public-helper/);
  assert.doesNotMatch(page, /portable-gamma/);
  assert.doesNotMatch(
    page,
    /secret-user|secret-pass|beta\.example\.test|token=abc/,
  );

  assert.equal(Object.isFrozen(checklist), true);
  assert.equal(Object.isFrozen(checklist.repositories), true);
  assert.equal(Object.isFrozen(checklist.servers), true);
  assert.equal(Object.isFrozen(checklist.counts), true);
});

test("deduplicates repeated skill revisions in one repository while preserving distinct commits", () => {
  const entry = makeEntry([
    {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/example-org/multi-commit",
      path: "skills/shared",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/EXAMPLE-ORG/multi-commit",
      path: "skills/shared",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/example-org/multi-commit",
      path: "skills/shared",
      commit: COMMIT_B,
    },
    {
      kind: "skill",
      name: "second-skill",
      repo: "github.com/example-org/multi-commit",
      path: "skills/second",
      commit: COMMIT_C,
    },
  ]);

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/multi-commit": "private",
    },
  });

  const checklist = buildExportWarningRecipientChecklist(review);
  assert.equal(checklist.repositories.length, 1);
  assert.equal(checklist.counts.repositoriesToCheck, 1);
  assert.equal(checklist.counts.affectedSkillItems, 3);
  assert.equal(checklist.repositories[0].items.length, 3);

  const page = renderPage(renderExportWarningRecipientChecklist(checklist));
  const commitAOccurrences = page.match(new RegExp(COMMIT_A, "g")) ?? [];
  assert.equal(commitAOccurrences.length, 1);
  assert.match(page, new RegExp(COMMIT_B));
  assert.match(page, new RegExp(COMMIT_C));
});

test("groups multiple tools per addressless server and works without an entry", () => {
  const entry = makeEntry([
    {
      kind: "tool",
      server: "local-suite",
      tools: [
        { name: "alpha", fingerprint: FP_A },
        { name: "alpha", fingerprint: FP_A },
        { name: "beta", fingerprint: FP_B },
      ],
    },
    {
      kind: "tool",
      server: "local-suite",
      tools: [{ name: "gamma", fingerprint: FP_C }],
    },
  ]);

  const review = reviewExportPortability({ entry });
  const withoutEntry = buildExportWarningRecipientChecklist(review);
  assert.equal(withoutEntry.status, "warnings");
  assert.equal(withoutEntry.counts.serversToCheck, 1);
  assert.equal(withoutEntry.counts.affectedToolItems, 3);
  assert.deepEqual(withoutEntry.servers[0].tools, [
    { name: "alpha", revision: null },
    { name: "beta", revision: null },
    { name: "gamma", revision: null },
  ]);

  const pageWithoutEntry = renderPage(
    renderExportWarningRecipientChecklist(withoutEntry),
  );
  assert.match(pageWithoutEntry, /alpha/);
  assert.match(pageWithoutEntry, /beta/);
  assert.match(pageWithoutEntry, /gamma/);
  assert.match(pageWithoutEntry, /revision not included in preflight/i);

  const withEntry = buildExportWarningRecipientChecklist(review, { entry });
  assert.equal(withEntry.counts.serversToCheck, 1);
  assert.equal(withEntry.counts.affectedToolItems, 3);
  assert.deepEqual(withEntry.servers[0].tools, [
    { name: "alpha", revision: FP_A },
    { name: "beta", revision: FP_B },
    { name: "gamma", revision: FP_C },
  ]);
});

test("renders a clear checklist with zero counts and no public-load prediction when there are no warnings", () => {
  const entry = makeEntry([
    {
      kind: "skill",
      name: "public-check",
      repo: "github.com/example-org/public-skills",
      path: "skills/check",
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: "portable-tools",
      package: "npm:@example-org/tools@1.0.0",
      tools: [{ name: "check", fingerprint: FP_A }],
    },
  ]);

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });

  const checklist = buildExportWarningRecipientChecklist(review, { entry });
  assert.equal(checklist.status, "clear");
  assertReadOnlyFlags(checklist);
  assert.equal(checklist.counts.totalAffectedItems, 0);
  assert.equal(checklist.counts.totalOriginsToCheck, 0);
  assert.deepEqual(checklist.repositories, []);
  assert.deepEqual(checklist.servers, []);

  const page = renderPage(renderExportWarningRecipientChecklist(checklist));
  assert.match(page, /No portability warnings/i);
  assert.match(page, /does not predict.*public items.*load/i);
  assert.doesNotMatch(page, /guaranteed to load|ready to load/i);
});

test("replaces the original checklist completely when given a corrected preflight", () => {
  const originalEntry = makeEntry([
    {
      kind: "skill",
      name: "needs-access",
      repo: "github.com/example-org/old-private",
      path: "skills/old",
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: "old-local",
      tools: [{ name: "old_tool", fingerprint: FP_A }],
    },
  ]);

  const originalReview = reviewExportPortability({
    entry: originalEntry,
    repositoryVisibility: {
      "github.com/example-org/old-private": "private",
    },
  });
  const originalChecklist = buildExportWarningRecipientChecklist(
    originalReview,
    { entry: originalEntry },
  );
  assert.equal(originalChecklist.counts.totalAffectedItems, 2);
  assert.equal(originalChecklist.counts.totalOriginsToCheck, 2);

  const correctedEntry = makeEntry([
    {
      kind: "skill",
      name: "now-public",
      repo: "github.com/example-org/old-private",
      path: "skills/old",
      commit: COMMIT_B,
    },
    {
      kind: "skill",
      name: "still-unknown",
      repo: "github.com/example-org/new-unknown",
      path: "skills/check",
      commit: COMMIT_C,
    },
    {
      kind: "tool",
      server: "old-local",
      package: "npm:@example-org/old-local@3.0.0",
      tools: [{ name: "old_tool", fingerprint: FP_B }],
    },
  ]);

  const correctedReview = reviewExportPortability({
    entry: correctedEntry,
    repositoryVisibility: {
      "github.com/example-org/old-private": "public",
    },
  });
  const correctedChecklist = buildExportWarningRecipientChecklist(
    correctedReview,
    { entry: correctedEntry },
  );

  assert.notEqual(
    correctedChecklist.entryRevision,
    originalChecklist.entryRevision,
  );
  assert.equal(correctedChecklist.counts.affectedSkillItems, 1);
  assert.equal(correctedChecklist.counts.repositoriesToCheck, 1);
  assert.equal(correctedChecklist.counts.privateRepositoriesToCheck, 0);
  assert.equal(
    correctedChecklist.counts.unknownVisibilityRepositoriesToCheck,
    1,
  );
  assert.equal(correctedChecklist.counts.affectedToolItems, 0);
  assert.equal(correctedChecklist.counts.serversToCheck, 0);
  assert.equal(
    correctedChecklist.repositories[0].repo,
    "github.com/example-org/new-unknown",
  );
  assert.equal(correctedChecklist.repositories[0].items[0].commit, COMMIT_C);

  const correctedPage = renderPage(
    renderExportWarningRecipientChecklist(correctedChecklist),
  );
  assert.doesNotMatch(correctedPage, /old-private/);
  assert.doesNotMatch(correctedPage, /old-local/);
  assert.doesNotMatch(correctedPage, /old_tool/);
  assert.match(correctedPage, /new-unknown/);

  // Original checklist remains unchanged and frozen.
  assert.equal(originalChecklist.counts.totalAffectedItems, 2);
  assert.equal(
    originalChecklist.repositories[0].repo,
    "github.com/example-org/old-private",
  );
});

test("returns empty cancelled or stale checklist when preflight is cancelled or entry mismatches", () => {
  const entry = makeEntry([
    {
      kind: "skill",
      name: "private-skill",
      repo: "github.com/example-org/private-repo",
      path: "skills/p",
      commit: COMMIT_A,
    },
  ]);

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: { "github.com/example-org/private-repo": "private" },
  });

  const cancelled = buildExportWarningRecipientChecklist(
    cancelExportPortabilityReview(review),
  );
  assert.equal(cancelled.status, "cancelled");
  assertReadOnlyFlags(cancelled);
  assert.equal(cancelled.counts.totalAffectedItems, 0);
  assert.deepEqual(cancelled.repositories, []);
  assert.deepEqual(cancelled.servers, []);
  assert.match(
    renderPage(renderExportWarningRecipientChecklist(cancelled)),
    /cancelled/i,
  );

  const replacedEntry = makeEntry(entry.belt.items, { id: "b".repeat(64) });
  const stale = buildExportWarningRecipientChecklist(review, {
    entry: replacedEntry,
  });
  assert.equal(stale.status, "stale");
  assertReadOnlyFlags(stale);
  assert.equal(stale.counts.totalAffectedItems, 0);
  assert.deepEqual(stale.repositories, []);
  assert.deepEqual(stale.servers, []);
  assert.match(
    renderPage(renderExportWarningRecipientChecklist(stale)),
    /changed after this review/i,
  );
});

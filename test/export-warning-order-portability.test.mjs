import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportVisibilityCorrections } from "../packages/picker/src/export-visibility-corrections.ts";

const COMMIT_0 = "0".repeat(40);
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_UPPER = "A".repeat(40);
const FINGERPRINT = `sha256:${"d".repeat(64)}`;

function makeEntry(items, overrides = {}) {
  return {
    id: overrides.id ?? "saved-entry",
    origin: overrides.origin ?? "saved",
    name: overrides.name ?? "portable-order-belt",
    version: overrides.version ?? "1.0.0",
    storedAt: overrides.storedAt ?? "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: overrides.name ?? "portable-order-belt",
      version: overrides.version ?? "1.0.0",
      items,
    },
  };
}

function makePreflight(items, repositoryVisibility, overrides = {}) {
  return reviewExportPortability({
    entry: makeEntry(items, overrides),
    repositoryVisibility,
  });
}

function makeSkillFixture() {
  return [
    {
      kind: "skill",
      name: "zeta",
      repo: "github.com/org/alpha",
      path: "skills/a_b",
      commit: COMMIT_B,
    },
    {
      kind: "skill",
      name: "alpha",
      repo: "github.com/org/alpha",
      path: "skills/a-b",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "dot",
      repo: "github.com/org/alpha",
      path: "skills/a.b",
      commit: COMMIT_0,
    },
    {
      kind: "skill",
      name: "upper-path",
      repo: "github.com/org/alpha",
      path: "skills/A-b",
      commit: COMMIT_C,
    },
    {
      kind: "skill",
      name: "upper-repo",
      repo: "github.com/Org/alpha",
      path: "skills/one",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "dash-repo",
      repo: "github.com/org/a-repo",
      path: "skills/one",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "underscore-repo",
      repo: "github.com/org/a_repo",
      path: "skills/one",
      commit: COMMIT_B,
    },
    {
      kind: "skill",
      name: "unresolved-upper",
      repo: "github.com/Org/unresolved",
      path: "skills/B",
      commit: COMMIT_B,
    },
    {
      kind: "skill",
      name: "unresolved-lower",
      repo: "github.com/org/unresolved",
      path: "skills/a",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "unresolved-punct",
      repo: "github.com/org/unresolved",
      path: "skills/a-1",
      commit: COMMIT_0,
    },
    {
      kind: "skill",
      name: "public-upper",
      repo: "github.com/Org/now-public",
      path: "skills/item",
      commit: COMMIT_UPPER,
    },
    {
      kind: "skill",
      name: "public-lower",
      repo: "github.com/org/now-public",
      path: "skills/item",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "same-path-low",
      repo: "github.com/org/now-public",
      path: "skills/dup",
      commit: COMMIT_0,
    },
    {
      kind: "skill",
      name: "same-path-high",
      repo: "github.com/org/now-public",
      path: "skills/dup",
      commit: COMMIT_B,
    },
    {
      kind: "skill",
      name: "same-path-upper-commit",
      repo: "github.com/org/now-public",
      path: "skills/dup",
      commit: COMMIT_UPPER,
    },
    {
      kind: "tool",
      server: "local-only",
      tools: [{ name: "local_tool", fingerprint: FINGERPRINT }],
    },
  ];
}

const BEFORE_VISIBILITY = new Map([
  ["github.com/Org/alpha", "public"],
  ["github.com/org/alpha", "unknown"],
  ["github.com/org/a-repo", "public"],
  ["github.com/org/a_repo", "unknown"],
  ["github.com/Org/unresolved", "private"],
  ["github.com/org/unresolved", "public"],
  ["github.com/Org/now-public", "private"],
  ["github.com/org/now-public", "unknown"],
]);

const AFTER_VISIBILITY = new Map([
  ["github.com/Org/alpha", "private"],
  ["github.com/org/alpha", "private"],
  ["github.com/org/a-repo", "private"],
  ["github.com/org/a_repo", "private"],
  ["github.com/Org/unresolved", "unknown"],
  ["github.com/org/unresolved", "unknown"],
  ["github.com/Org/now-public", "public"],
  ["github.com/org/now-public", "public"],
]);

function withSkillOrder(review, orderedSkills) {
  return Object.freeze({
    ...review,
    skills: Object.freeze(orderedSkills.slice()),
  });
}

function summarizeGroups(groups) {
  return groups.map((group) => ({
    repo: group.repo,
    previousVisibility: group.previousVisibility,
    currentVisibility: group.currentVisibility,
    skills: group.skills.map(({ name, path, commit }) => ({
      name,
      path,
      commit,
    })),
  }));
}

function withLocaleCompare(replacement, fn) {
  const original = String.prototype.localeCompare;
  Object.defineProperty(String.prototype, "localeCompare", {
    configurable: true,
    writable: true,
    value: replacement,
  });
  try {
    return fn();
  } finally {
    Object.defineProperty(String.prototype, "localeCompare", {
      configurable: true,
      writable: true,
      value: original,
    });
  }
}

test("orders repos, paths, and commits by exact code units across all categories", () => {
  const items = makeSkillFixture();
  const before = makePreflight(items, BEFORE_VISIBILITY);
  const after = makePreflight(items, AFTER_VISIBILITY);

  const result = compareExportVisibilityCorrections(before, after);

  assert.equal(result.status, "comparable");
  assert.equal(result.reason, null);
  assert.equal(result.exported, false);
  assert.equal(result.contactedRepositories, false);

  assert.deepEqual(
    result.newlyPrivateRepositories.map((group) => group.repo),
    [
      "github.com/Org/alpha",
      "github.com/org/a-repo",
      "github.com/org/a_repo",
      "github.com/org/alpha",
    ],
  );
  assert.deepEqual(
    result.newlyPrivateRepositories
      .find((group) => group.repo === "github.com/org/alpha")
      .skills.map(({ path, commit }) => [path, commit]),
    [
      ["skills/A-b", COMMIT_C],
      ["skills/a-b", COMMIT_A],
      ["skills/a.b", COMMIT_0],
      ["skills/a_b", COMMIT_B],
    ],
  );

  assert.deepEqual(
    result.unresolvedRepositories.map((group) => group.repo),
    ["github.com/Org/unresolved", "github.com/org/unresolved"],
  );
  assert.deepEqual(
    result.unresolvedRepositories
      .find((group) => group.repo === "github.com/org/unresolved")
      .skills.map(({ path, commit }) => [path, commit]),
    [
      ["skills/a", COMMIT_A],
      ["skills/a-1", COMMIT_0],
    ],
  );

  assert.deepEqual(
    result.nowPublicRepositories.map((group) => group.repo),
    ["github.com/Org/now-public", "github.com/org/now-public"],
  );
  assert.deepEqual(
    result.nowPublicRepositories
      .find((group) => group.repo === "github.com/org/now-public")
      .skills.map(({ path, commit }) => [path, commit]),
    [
      ["skills/dup", COMMIT_0],
      ["skills/dup", COMMIT_UPPER],
      ["skills/dup", COMMIT_B],
      ["skills/item", COMMIT_A],
    ],
  );

  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.newlyPrivateRepositories), true);
  assert.equal(Object.isFrozen(result.unresolvedRepositories), true);
  assert.equal(Object.isFrozen(result.nowPublicRepositories), true);
  for (const group of [
    ...result.newlyPrivateRepositories,
    ...result.unresolvedRepositories,
    ...result.nowPublicRepositories,
  ]) {
    assert.equal(Object.isFrozen(group), true);
    assert.equal(Object.isFrozen(group.skills), true);
  }
});

test("produces identical groups across row permutations and does not use localeCompare", () => {
  const items = makeSkillFixture();
  const baseBefore = makePreflight(items, BEFORE_VISIBILITY);
  const baseAfter = makePreflight(items, AFTER_VISIBILITY);
  const baseline = compareExportVisibilityCorrections(baseBefore, baseAfter);

  const reversedBefore = withSkillOrder(
    baseBefore,
    [...baseBefore.skills].reverse(),
  );
  const reversedAfter = withSkillOrder(
    baseAfter,
    [...baseAfter.skills].reverse(),
  );
  const oddEvenSkills = (skills) => [
    ...skills.filter((_s, i) => i % 2 === 1),
    ...skills.filter((_s, i) => i % 2 === 0).reverse(),
  ];
  const interleavedBefore = withSkillOrder(
    baseBefore,
    oddEvenSkills(baseBefore.skills),
  );
  const interleavedAfter = withSkillOrder(
    baseAfter,
    oddEvenSkills(baseAfter.skills),
  );

  const permutations = [
    [baseBefore, baseAfter],
    [reversedBefore, reversedAfter],
    [interleavedBefore, interleavedAfter],
    [reversedBefore, interleavedAfter],
  ];

  for (const [before, after] of permutations) {
    const compared = withLocaleCompare(
      () => {
        throw new Error("localeCompare must not be used");
      },
      () => compareExportVisibilityCorrections(before, after),
    );
    assert.deepEqual(
      summarizeGroups(compared.newlyPrivateRepositories),
      summarizeGroups(baseline.newlyPrivateRepositories),
    );
    assert.deepEqual(
      summarizeGroups(compared.unresolvedRepositories),
      summarizeGroups(baseline.unresolvedRepositories),
    );
    assert.deepEqual(
      summarizeGroups(compared.nowPublicRepositories),
      summarizeGroups(baseline.nowPublicRepositories),
    );
  }
});

test("builds the prior skill lookup once across all three categories", () => {
  const items = makeSkillFixture();
  const baseBefore = makePreflight(items, BEFORE_VISIBILITY);
  const baseAfter = makePreflight(items, AFTER_VISIBILITY);
  let previousSkillReads = 0;

  const trackedBefore = Object.freeze({
    ...baseBefore,
    get skills() {
      previousSkillReads += 1;
      return baseBefore.skills;
    },
  });

  const result = compareExportVisibilityCorrections(trackedBefore, baseAfter);
  assert.equal(result.status, "comparable");
  assert.equal(previousSkillReads, 1);
});

test("preserves local server warnings and reports cancellation and changed revisions", () => {
  const items = makeSkillFixture();
  const before = makePreflight(items, BEFORE_VISIBILITY);
  const after = makePreflight(items, AFTER_VISIBILITY);

  const comparable = compareExportVisibilityCorrections(before, after);
  assert.equal(
    comparable.previousWarnings.some(
      (w) =>
        w.code === "non_portable_server_origin" && w.server === "local-only",
    ),
    true,
  );
  assert.equal(
    comparable.currentWarnings.some(
      (w) =>
        w.code === "non_portable_server_origin" && w.server === "local-only",
    ),
    true,
  );

  const cancelled = cancelExportPortabilityReview(after);
  const cancelledResult = compareExportVisibilityCorrections(before, cancelled);
  assert.equal(cancelledResult.status, "unavailable");
  assert.equal(cancelledResult.reason, "cancelled_review");
  assert.deepEqual(cancelledResult.newlyPrivateRepositories, []);
  assert.deepEqual(cancelledResult.unresolvedRepositories, []);
  assert.deepEqual(cancelledResult.nowPublicRepositories, []);
  assert.equal(cancelledResult.exported, false);
  assert.equal(cancelledResult.contactedRepositories, false);

  const changedRevision = makePreflight(items, AFTER_VISIBILITY, {
    version: "1.0.1",
  });
  const mismatchResult = compareExportVisibilityCorrections(
    before,
    changedRevision,
  );
  assert.equal(mismatchResult.status, "unavailable");
  assert.equal(mismatchResult.reason, "different_entry_revision");
  assert.deepEqual(mismatchResult.newlyPrivateRepositories, []);
  assert.deepEqual(mismatchResult.unresolvedRepositories, []);
  assert.deepEqual(mismatchResult.nowPublicRepositories, []);
  assert.equal(
    mismatchResult.currentWarnings.some(
      (w) =>
        w.code === "non_portable_server_origin" && w.server === "local-only",
    ),
    true,
  );
  assert.equal(mismatchResult.exported, false);
  assert.equal(mismatchResult.contactedRepositories, false);
});

test("does not mutate input preflight results", () => {
  const items = makeSkillFixture();
  const before = makePreflight(items, BEFORE_VISIBILITY);
  const after = makePreflight(items, AFTER_VISIBILITY);
  const beforeSnapshot = structuredClone(before);
  const afterSnapshot = structuredClone(after);

  compareExportVisibilityCorrections(before, after);

  assert.deepEqual(before, beforeSnapshot);
  assert.deepEqual(after, afterSnapshot);
});

import assert from "node:assert/strict";
import test from "node:test";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportVisibilityCorrections } from "../packages/picker/src/export-visibility-corrections.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function review(visibility) {
  return reviewExportPortability({
    entry: {
      id: "saved-entry",
      origin: "saved",
      name: "same-name-belt",
      version: "1.0.0",
      storedAt: "2026-12-30T10:00:00.000Z",
      belt: {
        format_version: 1,
        name: "same-name-belt",
        version: "1.0.0",
        items: [
          {
            kind: "skill",
            name: "audit",
            repo: "github.com/org/private",
            path: "skills/a",
            commit: COMMIT_A,
          },
          {
            kind: "skill",
            name: "audit",
            repo: "github.com/org/private",
            path: "skills/b",
            commit: COMMIT_B,
          },
          {
            kind: "skill",
            name: "audit",
            repo: "github.com/org/unresolved",
            path: "skills/audit",
            commit: COMMIT_A,
          },
          {
            kind: "skill",
            name: "audit",
            repo: "github.com/other/private",
            path: "skills/audit",
            commit: COMMIT_B,
          },
          {
            kind: "tool",
            server: "local-only",
            tools: [
              { name: "local_tool", fingerprint: `sha256:${"c".repeat(64)}` },
            ],
          },
        ],
      },
    },
    repositoryVisibility: visibility,
  });
}

test("groups updated visibility warnings by repository and preserves skill paths and commits", () => {
  const before = review({
    "github.com/org/private": "unknown",
    "github.com/org/unresolved": "unknown",
    "github.com/other/private": "private",
  });
  const after = review({
    "github.com/org/private": "private",
    "github.com/other/private": "public",
  });
  const result = compareExportVisibilityCorrections(before, after);

  assert.equal(result.status, "comparable");
  assert.equal(result.previousRevision, before.entryRevision);
  assert.equal(result.currentRevision, after.entryRevision);
  assert.deepEqual(
    result.newlyPrivateRepositories.map((group) => group.repo),
    ["github.com/org/private"],
  );
  assert.deepEqual(
    result.newlyPrivateRepositories[0].skills.map(({ path, commit }) => [
      path,
      commit,
    ]),
    [
      ["skills/a", COMMIT_A],
      ["skills/b", COMMIT_B],
    ],
  );
  assert.deepEqual(
    result.unresolvedRepositories.map((group) => group.repo),
    ["github.com/org/unresolved"],
  );
  assert.deepEqual(
    result.unresolvedRepositories[0].skills.map(({ path, commit }) => [
      path,
      commit,
    ]),
    [["skills/audit", COMMIT_A]],
  );
  assert.deepEqual(
    result.nowPublicRepositories.map((group) => group.repo),
    ["github.com/other/private"],
  );
  assert.deepEqual(
    result.nowPublicRepositories[0].skills.map(({ path, commit }) => [
      path,
      commit,
    ]),
    [["skills/audit", COMMIT_B]],
  );
  assert.equal(
    result.currentWarnings.some(
      (warning) =>
        warning.code === "non_portable_server_origin" &&
        warning.server === "local-only",
    ),
    true,
  );
  assert.equal(result.exported, false);
  assert.equal(result.contactedRepositories, false);
});

test("comparison is independent of update direction and retains partial facts", () => {
  const earlier = review({
    "github.com/org/private": "private",
    "github.com/other/private": "public",
  });
  const later = review({
    "github.com/org/private": "unknown",
    "github.com/org/unresolved": "private",
  });
  const forward = compareExportVisibilityCorrections(earlier, later);
  const reverse = compareExportVisibilityCorrections(later, earlier);

  assert.deepEqual(
    forward.newlyPrivateRepositories.map((group) => group.repo),
    ["github.com/org/unresolved"],
  );
  assert.deepEqual(
    forward.nowPublicRepositories.map((group) => group.repo),
    [],
  );
  assert.deepEqual(
    forward.unresolvedRepositories.map((group) => group.repo),
    ["github.com/org/private", "github.com/other/private"],
  );
  assert.deepEqual(
    reverse.newlyPrivateRepositories.map((group) => group.repo),
    ["github.com/org/private"],
  );
  assert.deepEqual(
    reverse.nowPublicRepositories.map((group) => group.repo),
    ["github.com/other/private"],
  );
  assert.deepEqual(
    reverse.unresolvedRepositories.map((group) => group.repo),
    ["github.com/org/unresolved"],
  );
});

test("rejects different belt revisions", () => {
  const first = review({});
  const changed = review({});
  const mismatched = { ...changed, entryRevision: "different-revision" };
  const result = compareExportVisibilityCorrections(first, mismatched);

  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "different_entry_revision");
  assert.equal(result.exported, false);
});

import assert from "node:assert/strict";
import test from "node:test";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportWarningReasonMigration } from "../packages/picker/src/export-warning-reason-migration.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP = `sha256:${"c".repeat(64)}`;

function review({ version, skills = [], servers = [], visibility = {} }) {
  return reviewExportPortability({
    entry: {
      id: "same-library-copy",
      origin: "saved",
      name: "migration-check",
      version,
      storedAt: "2026-12-30T10:00:00.000Z",
      belt: {
        format_version: 1,
        name: "migration-check",
        version,
        items: [
          ...skills.map(({ name, repo, path, commit }) => ({
            kind: "skill",
            name,
            repo,
            path,
            commit,
          })),
          ...servers.map(({ server, origin, tools }) => ({
            kind: "tool",
            server,
            ...origin,
            tools: tools.map((name) => ({ name, fingerprint: FP })),
          })),
        ],
      },
    },
    repositoryVisibility: visibility,
  });
}

test("separates changed reasons, new warnings, cleared warnings, and version pins", () => {
  const previous = review({
    version: "1.0.0",
    skills: [
      {
        name: "audit",
        repo: "github.com/org/skills",
        path: "a",
        commit: COMMIT_A,
      },
      {
        name: "audit",
        repo: "github.com/org/skills",
        path: "b",
        commit: COMMIT_A,
      },
      {
        name: "other",
        repo: "github.com/org/other",
        path: "b",
        commit: COMMIT_A,
      },
    ],
    servers: [
      { server: "local", origin: {}, tools: ["inspect"] },
      {
        server: "new-local",
        origin: { package: "npm:example@1.0.0" },
        tools: ["run"],
      },
    ],
    visibility: {
      "github.com/org/skills": "unknown",
      "github.com/org/other": "private",
    },
  });
  const current = review({
    version: "2.0.0",
    skills: [
      {
        name: "audit",
        repo: "github.com/org/skills",
        path: "b",
        commit: COMMIT_B,
      },
      {
        name: "audit",
        repo: "github.com/org/skills",
        path: "a",
        commit: COMMIT_B,
      },
      {
        name: "other",
        repo: "github.com/org/other",
        path: "b",
        commit: COMMIT_B,
      },
      {
        name: "new",
        repo: "github.com/org/new",
        path: "new",
        commit: COMMIT_B,
      },
    ],
    servers: [
      {
        server: "local",
        origin: { url: "https://mcp.example.org/local" },
        tools: ["inspect"],
      },
      { server: "new-local", origin: {}, tools: ["run"] },
    ],
    visibility: {
      "github.com/org/skills": "private",
      "github.com/org/other": "public",
      "github.com/org/new": "private",
    },
  });

  const result = compareExportWarningReasonMigration(previous, current);
  assert.equal(result.status, "comparable");
  assert.equal(previous.warnings.length, current.warnings.length);
  assert.deepEqual(
    result.changedReasons.map(
      ({ kind, path, previousReason, currentReason }) => [
        kind,
        path,
        previousReason,
        currentReason,
      ],
    ),
    [
      ["skill", "a", "unknown_visibility", "private_repository"],
      ["skill", "b", "unknown_visibility", "private_repository"],
    ],
  );
  assert.deepEqual(
    result.newlyAffected.map(({ kind, path, server }) => [
      kind,
      path ?? server,
    ]),
    [
      ["skill", "new"],
      ["server_tool", "new-local"],
    ],
  );
  assert.deepEqual(
    result.cleared.map(({ kind, path, server }) => [kind, path ?? server]),
    [
      ["skill", "b"],
      ["server_tool", "local"],
    ],
  );
  assert.deepEqual(
    result.skills.map(({ name, path, previousCommit, currentCommit }) => [
      name,
      path,
      previousCommit,
      currentCommit,
    ]),
    [
      ["new", "new", null, COMMIT_B],
      ["other", "b", COMMIT_A, COMMIT_B],
      ["audit", "a", COMMIT_A, COMMIT_B],
      ["audit", "b", COMMIT_A, COMMIT_B],
    ],
  );
  assert.equal(result.exported, false);
  assert.equal(result.contactedRepositories, false);
  assert.equal(result.addressesRevealed, false);
});

test("reordered groups do not change pairing and repeated occurrences stay distinct", () => {
  const rows = [
    {
      name: "one",
      repo: "github.com/org/repeated",
      path: "same",
      commit: COMMIT_A,
    },
    {
      name: "two",
      repo: "github.com/org/repeated",
      path: "same",
      commit: COMMIT_B,
    },
  ];
  const before = review({
    version: "1.0.0",
    skills: [...rows],
    servers: [{ server: "tools", origin: {}, tools: ["a", "b"] }],
  });
  const after = review({
    version: "1.0.1",
    skills: [...rows].reverse(),
    servers: [{ server: "tools", origin: {}, tools: ["b", "a"] }],
  });
  const result = compareExportWarningReasonMigration(before, after);
  assert.equal(result.skills.length, 2);
  assert.equal(result.serverTools.length, 2);
  assert.deepEqual(result.changedReasons, []);
  assert.deepEqual(result.newlyAffected, []);
  assert.deepEqual(result.cleared, []);
});

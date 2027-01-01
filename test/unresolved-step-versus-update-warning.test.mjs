import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalFirstUnresolvedRevision } from "../packages/core/src/approval-first-unresolved-revision.ts";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const v1 = "0123456789abcdef0123456789abcdef01234567";
const v2 = "1123456789abcdef0123456789abcdef01234567";
const fp1 = `sha256:${"a".repeat(64)}`;
const fp2 = `sha256:${"b".repeat(64)}`;
const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const scopeId = "belt:revision-history";
const operations = ["search", "download", "load", "unload"];

const skill = (path, version, approved = v1) => ({
  kind: "skill",
  repo: "github.com/acme/skills",
  path,
  name: path,
  id: `github.com/acme/skills/${path}`,
  version,
  approved,
});
const tool = (server, name, version, approved = fp1) => ({
  kind: "tool",
  server,
  name,
  id: `${server}/${name}`,
  version,
  approved,
});

function buildGrid(members) {
  const columns = {};
  for (const setting of settings) {
    columns[setting] = {
      evidence: {
        valid: true,
        scope: "belt",
        scopeId,
        setting,
        operations,
        ...(setting === "never-ask"
          ? {
              observedVersions: members.map((member) => ({
                itemId: member.id,
                version: member.approved,
              })),
            }
          : {}),
      },
      skillFacts: members
        .filter((member) => member.kind === "skill")
        .map((member) => ({
          repo: member.repo,
          path: member.path,
          commit: member.version,
          isNewItem: false,
          scan: "passed",
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: "belt",
                  scopeId,
                  setting,
                  operations,
                  itemId: member.id,
                  approvedVersion: member.approved,
                },
              }),
        })),
      toolFacts: members
        .filter((member) => member.kind === "tool")
        .map((member) => ({
          server: member.server,
          name: member.name,
          fingerprint: member.version,
          isNewItem: false,
          scan: "passed",
          ...(setting === "never-ask"
            ? {}
            : {
                evidence: {
                  valid: true,
                  scope: "belt",
                  scopeId,
                  setting,
                  operations,
                  itemId: member.id,
                  approvedVersion: member.approved,
                },
              }),
        })),
    };
  }
  const items = members.map((member) =>
    member.kind === "skill"
      ? {
          kind: "skill",
          repo: member.repo,
          path: member.path,
          name: member.name,
          commit: member.version,
        }
      : {
          kind: "tool",
          server: member.server,
          tools: [{ name: member.name, fingerprint: member.version }],
        },
  );
  return compareApprovalVersionTransitions({
    belt: { items },
    operation: "load",
    scope: "belt",
    scopeId,
    columns,
  });
}

function buildJourney(member, setting, omitDownloadFacts = false) {
  const facts = (operation) => ({
    scope: "belt",
    scopeId,
    setting,
    operation,
    itemId: member.id,
    currentVersion: member.version,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting,
      operations,
      itemId: member.id,
      approvedVersion: member.approved,
    },
  });
  return {
    itemId: member.id,
    steps: [
      {
        operation: "download",
        ...(omitDownloadFacts ? {} : { facts: facts("download") }),
      },
      { operation: "load", facts: facts("load") },
      { operation: "unload", facts: facts("unload") },
    ],
  };
}

test("separates unresolved earlier downloads from update warnings across revision histories", () => {
  const beforeMembers = [
    skill("covered", v1),
    tool("srv-one", "shared_name", fp1),
    tool("srv-two", "shared_name", fp1),
    skill("removed", v2),
  ];
  const afterMembers = [
    skill("covered", v2),
    tool("srv-one", "shared_name", fp2),
    tool("srv-two", "shared_name", fp2),
  ];

  const beforeGrid = buildGrid(beforeMembers);
  const afterGrid = buildGrid(afterMembers);
  const warnings = compareApprovalRevisionWarningChanges(
    compareApprovalRevisionQuestions({ before: beforeGrid, after: afterGrid }),
  );

  for (const setting of settings) {
    const changes = warnings.bySetting[setting];
    const expectedWarning = setting !== "one-time";
    assert.deepEqual(
      changes.newWarning.map((member) => member.itemId).sort(),
      expectedWarning
        ? [
            "github.com/acme/skills/covered",
            "srv-one/shared_name",
            "srv-two/shared_name",
          ]
        : [],
      setting,
    );
    assert.equal(changes.warningEnded.length, 0, setting);
    assert.deepEqual(
      changes.membersRemoved.map((member) => member.itemId),
      ["github.com/acme/skills/removed"],
      setting,
    );
    assert.equal(
      changes.newWarning.some(
        (member) => member.itemId === "srv-one/shared_name",
      ),
      expectedWarning,
    );
    assert.equal(
      changes.newWarning.some(
        (member) => member.itemId === "srv-two/shared_name",
      ),
      expectedWarning,
    );
    assert.equal(
      changes.otherOutcome.some(
        (member) => member.itemId === "github.com/acme/skills/removed",
      ),
      setting !== "one-time",
      setting,
    );
  }

  const afterCovered = skill("covered", v2);
  const revision = compareApprovalFirstUnresolvedRevision(
    buildJourney(afterCovered, "one-time-plus-updates"),
    buildJourney(afterCovered, "one-time-plus-updates", true),
  );
  assert.equal(revision.firstUnresolved.previousIndex, null);
  assert.equal(revision.firstUnresolved.nextIndex, 0);
  assert.equal(revision.firstUnresolved.movement, "introduced");
  assert.equal(revision.firstUnresolved.nextStep.outcome, "unverified");
  assert.match(revision.firstUnresolved.nextStep.reason, /facts.*missing/i);
  assert.deepEqual(
    revision.becameHypothetical.map(({ index, next }) => [
      index,
      next.operation,
      next.outcome,
    ]),
    [
      [1, "load", "soft-warning"],
      [2, "unload", "allowed"],
    ],
  );
  assert.equal(revision.steps[1].previous.outcome, "soft-warning");
  assert.equal(revision.steps[1].next.status, "hypothetical");
  assert.equal(revision.steps[1].next.outcome, "soft-warning");
});

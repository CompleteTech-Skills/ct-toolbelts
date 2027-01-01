import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";

const revision1 = "a".repeat(40);
const revision2 = "b".repeat(40);
const fp1 = `sha256:${"1".repeat(64)}`;
const fp2 = `sha256:${"2".repeat(64)}`;
const scopeId = "belt:mixed";
const settings = ["one-time", "one-time-plus-updates", "never-ask"];

const members = [
  {
    kind: "skill",
    itemId: "github.com/acme/skills/stable",
    version: revision1,
  },
  {
    kind: "skill",
    itemId: "github.com/acme/skills/updated",
    version: revision2,
  },
  { kind: "tool", itemId: "srv-a/search", version: fp1 },
  { kind: "tool", itemId: "srv-b/search", version: fp2 },
];

const belt = {
  items: [
    {
      kind: "skill",
      name: "stable",
      repo: "github.com/acme/skills",
      path: "stable",
      commit: revision1,
    },
    {
      kind: "skill",
      name: "updated",
      repo: "github.com/acme/skills",
      path: "updated",
      commit: revision2,
    },
    {
      kind: "tool",
      server: "srv-a",
      tools: [{ name: "search", fingerprint: fp1 }],
    },
    {
      kind: "tool",
      server: "srv-b",
      tools: [{ name: "search", fingerprint: fp2 }],
    },
  ],
};

function itemEvidence(setting, member, operation) {
  if (setting === "never-ask") {
    return {
      valid: true,
      scope: "belt",
      scopeId,
      setting,
      operations: ["load"],
      observedVersions: [
        { itemId: members[0].itemId, version: revision1 },
        { itemId: members[1].itemId, version: revision1 },
        { itemId: members[2].itemId, version: fp1 },
        { itemId: members[3].itemId, version: fp2 },
      ],
    };
  }
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: [operation],
    itemId: member.itemId,
    approvedVersion:
      member.kind === "skill" && member.itemId.endsWith("/updated")
        ? revision1
        : member.version,
  };
}

function factFor(member, setting, operation, version = member.version) {
  const evidence =
    member.kind === "tool" && setting !== "never-ask"
      ? undefined
      : itemEvidence(setting, member, operation);
  return {
    operation,
    scope: "belt",
    scopeId,
    setting,
    itemId: member.itemId,
    currentVersion: version,
    isNewItem: member.kind === "tool",
    scan: operation === "download" ? "missing" : "passed",
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function transitionColumn(setting) {
  const scopeEvidence = itemEvidence(setting, members[0], "load");
  return {
    evidence: scopeEvidence,
    skillFacts: members
      .filter((member) => member.kind === "skill")
      .map((member) => ({
        repo: "github.com/acme/skills",
        path: member.itemId.split("/").at(-1),
        commit: member.version,
        isNewItem: false,
        scan: "passed",
        evidence:
          setting === "never-ask"
            ? scopeEvidence
            : itemEvidence(setting, member, "load"),
      })),
    toolFacts: members
      .filter((member) => member.kind === "tool")
      .map((member) => ({
        server: member.itemId.split("/")[0],
        name: "search",
        fingerprint: member.version,
        isNewItem: true,
        scan: "passed",
        ...(setting === "never-ask" ? { evidence: scopeEvidence } : {}),
      })),
  };
}

function stage(member, setting, operation, version = member.version) {
  const facts = factFor(member, setting, operation, version);
  return {
    kind: member.kind,
    itemId: member.itemId,
    version,
    facts,
    decision: decideApproval(facts),
  };
}

function sameDecision(actual, expected, label) {
  assert.deepEqual(
    {
      outcome: actual.outcome,
      reason: actual.reason,
      requiresHumanApproval: actual.requiresHumanApproval,
    },
    expected,
    label,
  );
}

test("independent transition columns agree with direct and download/load decisions", () => {
  const columns = Object.fromEntries(
    settings.map((setting) => [setting, transitionColumn(setting)]),
  );
  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: "belt",
    scopeId,
    columns,
  });

  for (const setting of settings) {
    const stageRows = compareApprovalDownloadLoadStages({
      download: members.map((member) =>
        stage(
          member,
          setting,
          "download",
          member.itemId.endsWith("/updated") ? revision1 : member.version,
        ),
      ),
      load: members.map((member) => stage(member, setting, "load")),
    });

    for (const member of members) {
      const row = grid.rows.find(
        (candidate) => candidate.itemId === member.itemId,
      );
      assert.ok(row, member.itemId);
      const cell = row.cells[setting];
      assert.equal(cell.present, true);
      const direct = decideApproval(factFor(member, setting, "load"));
      sameDecision(cell.decision, direct, `${setting} ${member.itemId} grid`);
      assert.equal(cell.requiresHumanApproval, direct.requiresHumanApproval);

      const matchingStages = stageRows.filter(
        (candidate) => candidate.itemId === member.itemId,
      );
      assert.equal(
        matchingStages.length,
        member.itemId.endsWith("/updated") ? 2 : 1,
      );
      for (const stageRow of matchingStages) {
        if (stageRow.download) {
          assert.equal(stageRow.downloadDecisionMatchesRule, true);
        }
        if (stageRow.load) {
          assert.equal(stageRow.loadDecisionMatchesRule, true);
          assert.equal(
            stageRow.requiresHumanReviewAtLoad,
            stageRow.load.requiresHumanApproval,
          );
        }
      }
    }

    const updatedLoad = stageRows.find(
      (row) => row.itemId === members[1].itemId && row.load,
    );
    assert.ok(updatedLoad);
    assert.equal(
      updatedLoad.load.outcome,
      setting === "one-time" ? "approval-required" : "soft-warning",
    );
    assert.equal(updatedLoad.requiresHumanReviewAtLoad, setting === "one-time");
    assert.deepEqual(
      grid.rows.map((row) => row.outcomes[setting]),
      setting === "never-ask"
        ? ["allowed", "soft-warning", "allowed", "allowed"]
        : [
            "allowed",
            setting === "one-time" ? "approval-required" : "soft-warning",
            "approval-required",
            "approval-required",
          ],
    );

    if (setting === "never-ask") {
      const stableDownload = stageRows.find(
        (row) => row.itemId === members[0].itemId && row.download,
      );
      assert.equal(
        stableDownload.downloadCoverage,
        "never-ask-download-inclusion",
      );
      assert.equal(stableDownload.download.outcome, "allowed");
      assert.equal(
        stageRows.find((row) => row.itemId === members[2].itemId && row.load)
          .load.outcome,
        "allowed",
      );
      assert.equal(
        stageRows.find((row) => row.itemId === members[3].itemId && row.load)
          .load.outcome,
        "allowed",
      );
    }
  }
});

test("reordering a stage and dropping a member preserves exact pairing and leaves absent columns undecided", () => {
  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: "belt",
    scopeId,
    columns: { "never-ask": transitionColumn("never-ask") },
  });
  assert.deepEqual(grid.missingSettings, ["one-time", "one-time-plus-updates"]);
  for (const row of grid.rows) {
    for (const setting of ["one-time", "one-time-plus-updates"]) {
      assert.equal(row.cells[setting].present, false);
      assert.equal(row.cells[setting].decision, null);
    }
  }

  const downloads = members
    .map((member) =>
      stage(
        member,
        "never-ask",
        "download",
        member.itemId.endsWith("/updated") ? revision1 : member.version,
      ),
    )
    .reverse();
  const loads = [
    stage(members[1], "never-ask", "load", revision2),
    stage(members[0], "never-ask", "load"),
    stage(members[2], "never-ask", "load"),
  ];
  const rows = compareApprovalDownloadLoadStages({
    download: downloads,
    load: loads,
  });

  const oldUpdated = rows.find(
    (row) => row.itemId === members[1].itemId && row.version === revision1,
  );
  const newUpdated = rows.find(
    (row) => row.itemId === members[1].itemId && row.version === revision2,
  );
  assert.equal(oldUpdated.match, "download-only");
  assert.equal(newUpdated.match, "load-only");
  assert.equal(newUpdated.load.outcome, "soft-warning");
  assert.equal(newUpdated.requiresHumanReviewAtLoad, false);
  assert.equal(
    rows.find((row) => row.itemId === members[3].itemId).match,
    "download-only",
  );
  assert.equal(
    rows.find((row) => row.itemId === members[2].itemId).match,
    "paired",
  );
});

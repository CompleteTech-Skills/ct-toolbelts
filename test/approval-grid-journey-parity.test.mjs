import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

const scope = "belt";
const scopeId = "belt:journey";
const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const existingItem = "skill:existing";
const newItem = "skill:new";
const missingDownloadItem = "skill:download-gap";
const pausedItem = "skill:paused";

function evidence(setting, itemId, approvedVersion, operations = ["load"]) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(setting === "never-ask"
      ? {
          observedVersions:
            itemId === undefined || approvedVersion === undefined
              ? []
              : [{ itemId, version: approvedVersion }],
        }
      : {}),
  };
}

function fixtureFacts(setting) {
  return [
    {
      operation: "load",
      itemId: existingItem,
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
      evidence: evidence(setting, existingItem, "v1"),
    },
    {
      operation: "load",
      itemId: newItem,
      currentVersion: "v1",
      isNewItem: true,
      scan: "passed",
      evidence: evidence(
        setting,
        setting === "never-ask" ? undefined : existingItem,
        setting === "never-ask" ? undefined : "v1",
      ),
    },
    {
      operation: "download",
      itemId: missingDownloadItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "missing",
      evidence: undefined,
    },
    {
      operation: "load",
      itemId: missingDownloadItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
      evidence: evidence(setting, missingDownloadItem, "v1"),
    },
    {
      operation: "load",
      itemId: pausedItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "failed",
      evidence: evidence(setting, pausedItem, "v1"),
    },
  ].map((facts, index) => ({ id: `operation-${index + 1}`, ...facts }));
}

function gridInput(setting, facts) {
  return {
    scope,
    scopeId,
    operations: facts.map(
      ({ id, operation, itemId, currentVersion, isNewItem, scan }) => ({
        id,
        revisionId: `revision-${id}`,
        operation,
        itemId,
        currentVersion,
        isNewItem,
        scan,
      }),
    ),
    alternatives: [
      {
        id: setting,
        setting,
        evidence: facts
          .filter((entry) => entry.evidence !== undefined)
          .map((entry) => ({
            operationId: entry.id,
            evidence: entry.evidence,
          })),
      },
    ],
  };
}

function journeyInput(itemId, setting, facts) {
  return {
    itemId,
    steps: facts
      .filter((entry) => entry.itemId === itemId)
      .map(({ operation, ...rest }) => ({
        operation,
        facts: { scope, scopeId, setting, operation, ...rest },
      })),
  };
}

test("setting impact grid and item gap journeys match the same approval facts", async (t) => {
  for (const setting of settings) {
    await t.test(setting, () => {
      const facts = fixtureFacts(setting);
      const grid = compareApprovalSettingImpact(gridInput(setting, facts));
      const gridResults = new Map(
        grid.cells[0].results.map((result) => [
          result.operationId,
          result.decision,
        ]),
      );

      for (const itemId of [
        existingItem,
        newItem,
        missingDownloadItem,
        pausedItem,
      ]) {
        const journey = explainApprovalOperationGaps(
          journeyInput(itemId, setting, facts),
        );
        const itemFacts = facts.filter((entry) => entry.itemId === itemId);
        assert.deepEqual(
          journey.steps.map(({ operation }) => operation),
          itemFacts.map(({ operation }) => operation),
          `${setting} preserves operation order for ${itemId}`,
        );

        for (let index = 0; index < itemFacts.length; index += 1) {
          const entry = itemFacts[index];
          const journeyStep = journey.steps[index];
          const direct = decideApproval({
            scope,
            scopeId,
            setting,
            operation: entry.operation,
            itemId: entry.itemId,
            currentVersion: entry.currentVersion,
            isNewItem: entry.isNewItem,
            scan: entry.scan,
            evidence: entry.evidence,
          });
          const gridDecision = gridResults.get(entry.id);
          assert.equal(
            gridDecision.outcome,
            direct.outcome,
            `${entry.id} grid outcome`,
          );
          assert.equal(
            gridDecision.requiresHumanApproval,
            direct.requiresHumanApproval,
            `${entry.id} grid human approval`,
          );
          assert.equal(
            journeyStep.outcome,
            direct.outcome,
            `${entry.id} journey outcome`,
          );
          assert.equal(
            journeyStep.requiresHumanApproval,
            direct.requiresHumanApproval,
            `${entry.id} journey human approval`,
          );
        }

        if (itemId === existingItem) {
          assert.equal(
            gridResults.get("operation-1").outcome,
            setting === "one-time" ? "approval-required" : "soft-warning",
          );
        }
        if (itemId === newItem) {
          assert.equal(
            gridResults.get("operation-2").outcome,
            setting === "never-ask" ? "allowed" : "approval-required",
          );
        }
        if (itemId === missingDownloadItem) {
          assert.deepEqual(
            journey.steps.map(({ outcome, status }) => [outcome, status]),
            [
              ["approval-required", "unresolved"],
              ["allowed", "hypothetical"],
            ],
          );
          assert.equal(journey.firstUnresolvedStep, 0);
        }
        if (itemId === pausedItem) {
          assert.equal(gridResults.get("operation-5").outcome, "paused");
          assert.equal(journey.steps[0].outcome, "paused");
        }
      }
    });
  }
});

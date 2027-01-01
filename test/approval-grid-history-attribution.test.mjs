import assert from "node:assert/strict";
import test from "node:test";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";

const SCOPE_ID = "belt:history-attribution";
const TOOL_ID = "reviewer/check";
const FIRST =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SECOND =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["search", "download", "load", "unload"];
const REVISIONS = [
  { id: "add-tool", version: FIRST, isNewItem: true },
  { id: "change-tool", version: SECOND, isNewItem: false },
  { id: "return-tool", version: FIRST, isNewItem: false },
];

function evidence(setting, operation, revision) {
  // The first two settings carry explicit item/version approval. The scope
  // setting carries the same fields independently of its observed history.
  const operations =
    setting === "never-ask" && operation === "download"
      ? ["load"]
      : [operation];
  const approvedVersion =
    setting === "one-time" || setting === "one-time-plus-updates"
      ? FIRST
      : revision.id === "change-tool"
        ? SECOND
        : FIRST;
  const observedVersions =
    setting === "never-ask" && operation !== "search"
      ? [{ itemId: TOOL_ID, version: FIRST }]
      : undefined;
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations,
    itemId: TOOL_ID,
    approvedVersion,
    ...(observedVersions === undefined ? {} : { observedVersions }),
  };
}

function inputFor(revisionOrder = REVISIONS, operationOrder = OPERATIONS) {
  const operations = revisionOrder.flatMap((revision) =>
    operationOrder.map((operation) => ({
      id: `${revision.id}:${operation}`,
      revisionId: revision.id,
      operation,
      itemId: TOOL_ID,
      currentVersion: revision.version,
      isNewItem: revision.isNewItem,
      scan: operation === "download" ? "missing" : "passed",
    })),
  );
  return {
    scope: "belt",
    scopeId: SCOPE_ID,
    operations,
    alternatives: SETTINGS.map((setting) => ({
      id: setting,
      setting,
      evidence: operations.map((operation) => {
        const revision = revisionOrder.find(
          (entry) => entry.id === operation.revisionId,
        );
        return {
          operationId: operation.id,
          evidence: evidence(setting, operation.operation, revision),
        };
      }),
    })),
  };
}

function expectedOutcome(setting, revision, operation) {
  if (operation === "search" || operation === "unload") return "allowed";
  if (setting === "never-ask") {
    return revision.id === "change-tool" ? "soft-warning" : "allowed";
  }
  if (revision.id === "add-tool") return "allowed";
  if (revision.id === "return-tool") return "allowed";
  return setting === "one-time" ? "approval-required" : "soft-warning";
}

test("impact cells attribute explicit approval and observed history to the precise operation", () => {
  const input = inputFor();
  const grid = compareApprovalSettingImpact(input);

  for (const cell of grid.cells) {
    const alternative = input.alternatives.find(
      (entry) => entry.id === cell.alternativeId,
    );
    for (const row of cell.results) {
      const operation = input.operations.find(
        (entry) => entry.id === row.operationId,
      );
      const snapshot = alternative.evidence.find(
        (entry) => entry.operationId === row.operationId,
      );
      const coverage = explainApprovalVersionCoverage({
        scope: input.scope,
        scopeId: input.scopeId,
        setting: alternative.setting,
        operation: operation.operation,
        itemId: operation.itemId,
        currentVersion: operation.currentVersion,
        isNewItem: operation.isNewItem,
        scan: operation.scan,
        evidence: snapshot.evidence,
      });

      assert.deepEqual(row.decision, coverage.decision, row.operationId);
      assert.equal(
        row.decision.outcome,
        expectedOutcome(
          alternative.setting,
          REVISIONS.find((entry) => entry.id === operation.revisionId),
          operation.operation,
        ),
        `${alternative.setting}/${row.operationId}`,
      );
      assert.equal(
        coverage.operationExplicitlyListed,
        snapshot.evidence.operations.includes(operation.operation),
        `${alternative.setting}/${row.operationId} explicit listing`,
      );
      if (
        alternative.setting === "never-ask" &&
        operation.operation === "download"
      ) {
        assert.equal(
          row.decision.outcome,
          operation.revisionId === "change-tool" ? "soft-warning" : "allowed",
        );
        assert.equal(coverage.operationExplicitlyListed, false);
        assert.deepEqual(coverage.matchingHistoryVersions, [FIRST]);
      }
      if (operation.operation === "search") {
        assert.deepEqual(coverage.matchingHistoryVersions, []);
      }
    }
  }

  assert.deepEqual(
    grid.summaries.map(({ id, questions, warnings, pauses, unverified }) => ({
      id,
      questions,
      warnings,
      pauses,
      unverified,
    })),
    [
      { id: "one-time", questions: 2, warnings: 0, pauses: 0, unverified: 0 },
      {
        id: "one-time-plus-updates",
        questions: 0,
        warnings: 2,
        pauses: 0,
        unverified: 0,
      },
      { id: "never-ask", questions: 0, warnings: 2, pauses: 0, unverified: 0 },
    ],
  );
});

test("missing evidence is not borrowed and snapshot order does not alter cells or summaries", () => {
  const input = inputFor();
  const missing = input.alternatives.map((alternative) => ({
    ...alternative,
    evidence: alternative.evidence.filter(
      (snapshot) => snapshot.operationId !== "change-tool:unload",
    ),
  }));
  const shuffled = {
    ...input,
    alternatives: missing.map((alternative) => ({
      ...alternative,
      evidence: [...alternative.evidence].reverse(),
    })),
  };
  const baseline = compareApprovalSettingImpact({
    ...input,
    alternatives: missing,
  });
  const reordered = compareApprovalSettingImpact(shuffled);

  const onceUnload = baseline.cells
    .find((cell) => cell.alternativeId === "one-time")
    .results.find((row) => row.operationId === "change-tool:unload");
  assert.equal(onceUnload.decision.outcome, "approval-required");
  assert.deepEqual(
    reordered.cells.map((cell) => [
      cell.alternativeId,
      cell.results.map((row) => row.decision.outcome),
    ]),
    baseline.cells.map((cell) => [
      cell.alternativeId,
      cell.results.map((row) => row.decision.outcome),
    ]),
  );
  assert.deepEqual(
    reordered.summaries.map((summary) => [
      summary.id,
      summary.questions,
      summary.warnings,
      summary.pauses,
      summary.unverified,
    ]),
    baseline.summaries.map((summary) => [
      summary.id,
      summary.questions,
      summary.warnings,
      summary.pauses,
      summary.unverified,
    ]),
  );
});

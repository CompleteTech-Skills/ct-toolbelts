import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalOperationRecordCoverage } from "../packages/core/src/approval-operation-record-coverage.ts";

const OPERATIONS = ["search", "download", "load", "unload"];
const ITEM = "github.com/example-org/skills/new-item";
const VERSION = "a".repeat(40);
const OLD_VERSION = "b".repeat(40);

function subsets(items) {
  const result = [];
  for (let mask = 1; mask < 1 << items.length; mask += 1) {
    result.push(items.filter((_, index) => (mask & (1 << index)) !== 0));
  }
  return result;
}

function permutations(items) {
  if (items.length < 2) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(
      (tail) => [item, ...tail],
    ),
  );
}

function facts(operation) {
  const shared = {
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
  };
  if (operation === "search") return { ...shared, operation };
  return {
    ...shared,
    operation,
    itemId: ITEM,
    currentVersion: VERSION,
    isNewItem: false,
    scan: operation === "download" ? "failed" : "passed",
  };
}

function record(operations, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    operations,
    itemId: ITEM,
    approvedVersion: VERSION,
    ...overrides,
  };
}

function expectedPositions(direct, patternOperations, target) {
  return direct.flatMap((byOperation, position) =>
    patternOperations.every(
      (operation) => byOperation[operation].outcome === target[operation],
    )
      ? [position]
      : [],
  );
}

test("operation outcome patterns obey projection laws across subsets and step orderings", () => {
  const steps = OPERATIONS.map((operation) => ({
    operation,
    facts: facts(operation),
  }));
  const records = [
    record(OPERATIONS),
    record(OPERATIONS.filter((operation) => operation !== "search")),
    record(OPERATIONS.filter((operation) => operation !== "download")),
    record(OPERATIONS.filter((operation) => operation !== "load")),
    record(OPERATIONS.filter((operation) => operation !== "unload")),
    record(OPERATIONS, { approvedVersion: OLD_VERSION }),
    record(["search", "download", "load", "unload"], {
      itemId: "github.com/example-org/skills/other",
    }),
    record(OPERATIONS),
  ];
  const direct = records.map((evidence) =>
    Object.fromEntries(
      steps.map(({ operation, facts: operationFacts }) => [
        operation,
        decideApproval({ ...operationFacts, evidence }),
      ]),
    ),
  );
  const target = Object.fromEntries(
    steps.map(({ operation, facts: operationFacts }) => [
      operation,
      decideApproval({ ...operationFacts, evidence: records[0] }).outcome,
    ]),
  );

  assert.equal(target.download, "paused", "failed download remains paused");
  assert.ok(
    direct.some((row) => row.load.outcome === "soft-warning"),
    "changed approved version is represented",
  );

  const allPatterns = subsets(OPERATIONS);
  for (const order of permutations(steps)) {
    const patterns = allPatterns.map((operations) => ({
      label: operations.join("+"),
      outcomes: Object.fromEntries(
        operations.map((operation) => [operation, target[operation]]),
      ),
    }));
    const report = reviewApprovalOperationRecordCoverage({
      itemId: ITEM,
      steps: order,
      records,
      patterns,
    });

    for (const operationStep of report.steps) {
      const original = steps.find(
        (step) => step.operation === operationStep.operation,
      );
      assert.deepEqual(
        operationStep.noEvidence,
        decideApproval(original.facts),
      );
      for (let position = 0; position < records.length; position += 1) {
        assert.deepEqual(
          operationStep.review.evaluations[position].decision,
          direct[position][operationStep.operation],
          `${operationStep.operation}, record position ${position}`,
        );
      }
    }

    for (
      let patternIndex = 0;
      patternIndex < allPatterns.length;
      patternIndex += 1
    ) {
      const operations = allPatterns[patternIndex];
      const coverage = report.patterns[patternIndex];
      const full = expectedPositions(direct, operations, target);
      assert.deepEqual(coverage.matchingRecordPositions, full);
      if (operations.length === OPERATIONS.length) {
        assert.ok(
          full.includes(0) && full.includes(7),
          "duplicate records retain both positions",
        );
      }
      assert.equal(coverage.fullMatchCount, full.length);
      assert.deepEqual(
        coverage.partialMatchPositions,
        records.flatMap((_, position) => {
          const count = operations.filter(
            (operation) =>
              direct[position][operation].outcome === target[operation],
          ).length;
          return count > 0 && count < operations.length ? [position] : [];
        }),
      );

      for (const operation of operations) {
        const explanation = coverage.perOperation.find(
          (entry) => entry.operation === operation,
        );
        const matching = direct.flatMap((row, position) =>
          row[operation].outcome === target[operation] ? [position] : [],
        );
        assert.deepEqual(explanation.matchingPositions, matching);
        assert.deepEqual(
          explanation.partialOnlyPositions,
          matching.filter((position) => !full.includes(position)),
        );
        assert.deepEqual(
          coverage.partialMatchesByOperation[operation],
          explanation.partialOnlyPositions,
        );
        assert.equal(explanation.matchCount, matching.length);
      }

      for (const removed of operations) {
        const projectedOperations = operations.filter(
          (operation) => operation !== removed,
        );
        if (projectedOperations.length === 0) continue;
        const projected =
          report.patterns[
            allPatterns.findIndex(
              (candidate) =>
                candidate.length === projectedOperations.length &&
                candidate.every(
                  (operation, index) =>
                    operation === projectedOperations[index],
                ),
            )
          ];
        assert.ok(
          full.every((position) =>
            projected.matchingRecordPositions.includes(position),
          ),
        );
        const added = projected.matchingRecordPositions.filter(
          (position) => !full.includes(position),
        );
        const exactlyRemovedCondition = direct.flatMap((row, position) =>
          projectedOperations.every(
            (operation) => row[operation].outcome === target[operation],
          ) && row[removed].outcome !== target[removed]
            ? [position]
            : [],
        );
        assert.deepEqual(
          added,
          exactlyRemovedCondition,
          `dropping ${removed} from ${operations.join("+")}`,
        );
      }
    }
  }

  const newlyListedFacts = { ...facts("load"), isNewItem: true };
  const scopeOnlyRecord = record(OPERATIONS, {
    itemId: undefined,
    approvedVersion: undefined,
  });
  const newlyListedDecision = decideApproval({
    ...newlyListedFacts,
    evidence: scopeOnlyRecord,
  });
  const newlyListedReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: [{ operation: "load", facts: newlyListedFacts }],
    records: [scopeOnlyRecord],
    patterns: [{ outcomes: { load: newlyListedDecision.outcome } }],
  });
  assert.equal(newlyListedDecision.outcome, "approval-required");
  assert.deepEqual(
    newlyListedReport.patterns[0].matchingRecordPositions,
    expectedPositions([{ load: newlyListedDecision }], ["load"], {
      load: newlyListedDecision.outcome,
    }),
  );
  assert.deepEqual(
    newlyListedReport.steps[0].review.evaluations[0].decision,
    newlyListedDecision,
  );
});

/** Read-only minimal empty-intersection review across approval operations. */

import {
  reviewApprovalOperationRecordCoverage,
  type ApprovalOperationRecordCoverageInput,
  type ApprovalOutcomePatternCoverage,
} from "./approval-operation-record-coverage.ts";
import type { ApprovalOperation } from "./approval-decisions.ts";

export interface ApprovalOperationConflictSet {
  readonly operations: readonly ApprovalOperation[];
  readonly kind: "missing-operation-match" | "cross-operation-conflict";
  readonly matchingRecordPositions: readonly number[];
}

export interface ApprovalOperationConflictPattern {
  readonly coverage: ApprovalOutcomePatternCoverage;
  readonly operationMatchingPositions: Readonly<
    Partial<Record<ApprovalOperation, readonly number[]>>
  >;
  readonly missingMatchOperations: readonly ApprovalOperation[];
  readonly minimalEmptyIntersections: readonly ApprovalOperationConflictSet[];
}

export interface ApprovalConflictBetweenOperations {
  readonly informationalOnly: true;
  readonly grantsPermission: false;
  readonly selectsWinningSetting: false;
  readonly combinesRecords: false;
  readonly itemId: string;
  readonly recordCount: number;
  readonly operations: readonly ApprovalOperation[];
  readonly steps: ReturnType<
    typeof reviewApprovalOperationRecordCoverage
  >["steps"];
  readonly patterns: readonly ApprovalOperationConflictPattern[];
}

function combinations(
  operations: readonly ApprovalOperation[],
  size: number,
): ApprovalOperation[][] {
  const result: ApprovalOperation[][] = [];
  function visit(start: number, chosen: ApprovalOperation[]): void {
    if (chosen.length === size) {
      result.push(chosen);
      return;
    }
    for (
      let index = start;
      index <= operations.length - (size - chosen.length);
      index += 1
    ) {
      visit(index + 1, [...chosen, operations[index]!]);
    }
  }
  visit(0, []);
  return result;
}

function intersection(
  operations: readonly ApprovalOperation[],
  matches: Readonly<Partial<Record<ApprovalOperation, readonly number[]>>>,
): number[] {
  const first = matches[operations[0]!] ?? [];
  return first.filter((position) =>
    operations
      .slice(1)
      .every((operation) => (matches[operation] ?? []).includes(position)),
  );
}

/**
 * Finds inclusion-minimal operation sets whose independently matching record
 * positions have no common member. Every operation and record decision comes
 * unchanged from `reviewApprovalOperationRecordCoverage`.
 */
export function reviewApprovalConflictBetweenOperations(
  input: ApprovalOperationRecordCoverageInput,
): ApprovalConflictBetweenOperations {
  const coverage = reviewApprovalOperationRecordCoverage(input);
  const patterns = coverage.patterns.map((pattern) => {
    const operationMatchingPositions: Partial<
      Record<ApprovalOperation, readonly number[]>
    > = {};
    for (const operationMatch of pattern.perOperation) {
      operationMatchingPositions[operationMatch.operation] =
        operationMatch.matchingPositions;
    }

    const missingMatchOperations = pattern.perOperation
      .filter((match) => match.matchingPositions.length === 0)
      .map((match) => match.operation);
    const minimalEmptyIntersections: ApprovalOperationConflictSet[] = [];

    if (!pattern.hasFullMatch) {
      for (let size = 1; size <= pattern.perOperation.length; size += 1) {
        for (const operations of combinations(
          pattern.perOperation.map((match) => match.operation),
          size,
        )) {
          if (
            operations.some((operation) =>
              minimalEmptyIntersections.some(
                (entry) =>
                  entry.operations.includes(operation) &&
                  entry.operations.every((member) =>
                    operations.includes(member),
                  ),
              ),
            )
          ) {
            continue;
          }
          const matchingRecordPositions = intersection(
            operations,
            operationMatchingPositions,
          );
          if (matchingRecordPositions.length === 0) {
            minimalEmptyIntersections.push(
              Object.freeze({
                operations: Object.freeze(operations),
                kind:
                  operations.length === 1
                    ? "missing-operation-match"
                    : "cross-operation-conflict",
                matchingRecordPositions: Object.freeze(matchingRecordPositions),
              }),
            );
          }
        }
      }
    }

    return Object.freeze({
      coverage: pattern,
      operationMatchingPositions: Object.freeze(operationMatchingPositions),
      missingMatchOperations: Object.freeze(missingMatchOperations),
      minimalEmptyIntersections: Object.freeze(minimalEmptyIntersections),
    });
  });

  return Object.freeze({
    informationalOnly: true,
    grantsPermission: false,
    selectsWinningSetting: false,
    combinesRecords: false,
    itemId: coverage.itemId,
    recordCount: coverage.recordCount,
    operations: coverage.operations,
    steps: coverage.steps,
    patterns: Object.freeze(patterns),
  });
}

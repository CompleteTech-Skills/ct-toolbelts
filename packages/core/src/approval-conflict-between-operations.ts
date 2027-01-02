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

function hasCommonPosition(
  operations: readonly ApprovalOperation[],
  matchSets: ReadonlyMap<ApprovalOperation, ReadonlySet<number>>,
): boolean {
  let smallest = matchSets.get(operations[0]!);
  if (smallest === undefined || smallest.size === 0) {
    return false;
  }
  let smallestIndex = 0;
  for (let index = 1; index < operations.length; index += 1) {
    const candidate = matchSets.get(operations[index]!);
    if (candidate === undefined || candidate.size === 0) {
      return false;
    }
    if (candidate.size < smallest.size) {
      smallest = candidate;
      smallestIndex = index;
    }
  }
  for (const position of smallest) {
    let inAll = true;
    for (let index = 0; index < operations.length; index += 1) {
      if (index === smallestIndex) {
        continue;
      }
      if (!matchSets.get(operations[index]!)!.has(position)) {
        inAll = false;
        break;
      }
    }
    if (inAll) {
      return true;
    }
  }
  return false;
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
    const matchSets = new Map<ApprovalOperation, ReadonlySet<number>>();
    const operationBit = new Map<ApprovalOperation, number>();
    for (let index = 0; index < pattern.perOperation.length; index += 1) {
      const operationMatch = pattern.perOperation[index]!;
      operationMatchingPositions[operationMatch.operation] =
        operationMatch.matchingPositions;
      matchSets.set(
        operationMatch.operation,
        new Set(operationMatch.matchingPositions),
      );
      operationBit.set(operationMatch.operation, 1 << index);
    }

    const missingMatchOperations = pattern.perOperation
      .filter((match) => match.matchingPositions.length === 0)
      .map((match) => match.operation);
    const minimalEmptyIntersections: ApprovalOperationConflictSet[] = [];
    const minimalConflictMasks: number[] = [];

    if (!pattern.hasFullMatch) {
      const operationOrder = pattern.perOperation.map(
        (match) => match.operation,
      );
      for (let size = 1; size <= operationOrder.length; size += 1) {
        for (const operations of combinations(operationOrder, size)) {
          let candidateMask = 0;
          for (const operation of operations) {
            candidateMask |= operationBit.get(operation)!;
          }
          if (
            minimalConflictMasks.some(
              (conflictMask) => (candidateMask & conflictMask) === conflictMask,
            )
          ) {
            continue;
          }
          if (!hasCommonPosition(operations, matchSets)) {
            minimalConflictMasks.push(candidateMask);
            minimalEmptyIntersections.push(
              Object.freeze({
                operations: Object.freeze(operations),
                kind:
                  operations.length === 1
                    ? "missing-operation-match"
                    : "cross-operation-conflict",
                matchingRecordPositions: Object.freeze([] as number[]),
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

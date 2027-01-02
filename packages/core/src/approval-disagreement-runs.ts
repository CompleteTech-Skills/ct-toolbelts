import type {
  ApprovalOperation,
  ApprovalOutcome,
  ApprovalSetting,
} from "./approval-decisions.ts";
import type {
  ApprovalImpactCell,
  ApprovalSettingImpactGrid,
} from "./approval-setting-impact-grid.ts";

/** Relationship between two alternatives on one grid operation. */
export type ApprovalPairStatus = "agreement" | "disagreement" | "unavailable";

/** Paired outcomes for two alternatives at one grid operation. */
export type ApprovalDisagreementPoint = {
  readonly operationId: string;
  readonly revisionId: string;
  readonly operation: ApprovalOperation;
  readonly outcomes: {
    readonly left: ApprovalOutcome;
    readonly right: ApprovalOutcome;
  };
  readonly status: ApprovalPairStatus;
};

/** Consecutive points for the same operation sharing one pair status. */
export type ApprovalDisagreementRun = {
  readonly operation: ApprovalOperation;
  readonly status: ApprovalPairStatus;
  readonly startRevisionId: string;
  readonly endRevisionId: string;
  readonly startOperationId: string;
  readonly endOperationId: string;
  readonly points: readonly ApprovalDisagreementPoint[];
};

/** Ordered run trace for one operation kind across the supplied grid. */
export type ApprovalOperationDisagreementTrace = {
  readonly operation: ApprovalOperation;
  readonly runs: readonly ApprovalDisagreementRun[];
  readonly firstDivergence?: ApprovalDisagreementPoint;
  readonly firstRestoredAgreement?: ApprovalDisagreementPoint;
  readonly laterDivergence?: ApprovalDisagreementPoint;
};

/** Read-only report derived from two alternatives in an impact grid. */
export type ApprovalDisagreementRunReport = {
  readonly leftAlternativeId: string;
  readonly rightAlternativeId: string;
  readonly leftSetting: ApprovalSetting;
  readonly rightSetting: ApprovalSetting;
  readonly operations: readonly ApprovalOperationDisagreementTrace[];
  readonly points: readonly ApprovalDisagreementPoint[];
};

type GridCellEntry = ApprovalSettingImpactGrid["cells"][number];

function indexAlternatives(
  grid: ApprovalSettingImpactGrid,
): Map<string, GridCellEntry> {
  const byId = new Map<string, GridCellEntry>();
  for (const cell of grid.cells) {
    if (byId.has(cell.alternativeId)) {
      throw new TypeError(
        `Duplicate alternative identifier in grid: "${cell.alternativeId}".`,
      );
    }
    byId.set(cell.alternativeId, cell);
  }
  return byId;
}

function validateAlignedResults(
  left: GridCellEntry,
  right: GridCellEntry,
): void {
  const seenLeft = new Set<string>();
  for (const row of left.results) {
    if (seenLeft.has(row.operationId)) {
      throw new TypeError(
        `Duplicate operation identifier "${row.operationId}" in alternative "${left.alternativeId}".`,
      );
    }
    seenLeft.add(row.operationId);
  }

  const seenRight = new Set<string>();
  for (const row of right.results) {
    if (seenRight.has(row.operationId)) {
      throw new TypeError(
        `Duplicate operation identifier "${row.operationId}" in alternative "${right.alternativeId}".`,
      );
    }
    seenRight.add(row.operationId);
  }

  if (left.results.length !== right.results.length) {
    throw new TypeError(
      `Alternatives "${left.alternativeId}" and "${right.alternativeId}" have different numbers of grid cells (${left.results.length} vs ${right.results.length}).`,
    );
  }

  for (let index = 0; index < left.results.length; index += 1) {
    const leftRow: ApprovalImpactCell = left.results[index]!;
    const rightRow: ApprovalImpactCell = right.results[index]!;
    if (
      leftRow.operationId !== rightRow.operationId ||
      leftRow.revisionId !== rightRow.revisionId ||
      leftRow.operation !== rightRow.operation
    ) {
      throw new TypeError(
        `Grid cell mismatch at index ${index} between "${left.alternativeId}" (${leftRow.revisionId}/${leftRow.operationId}/${leftRow.operation}) and "${right.alternativeId}" (${rightRow.revisionId}/${rightRow.operationId}/${rightRow.operation}).`,
      );
    }
  }
}

function classifyPair(
  left: ApprovalOutcome,
  right: ApprovalOutcome,
): ApprovalPairStatus {
  // Missing, ambiguous, or invalid evidence stays "unavailable" even when both
  // alternatives share the "unverified" outcome, so it is never confused with
  // verified agreement, a question ("approval-required"), or a pause ("paused").
  if (left === "unverified" || right === "unverified") {
    return "unavailable";
  }
  return left === right ? "agreement" : "disagreement";
}

function freezeRun(
  operation: ApprovalOperation,
  status: ApprovalPairStatus,
  points: ApprovalDisagreementPoint[],
): ApprovalDisagreementRun {
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return Object.freeze({
    operation,
    status,
    startRevisionId: first.revisionId,
    endRevisionId: last.revisionId,
    startOperationId: first.operationId,
    endOperationId: last.operationId,
    points: Object.freeze([...points]),
  });
}

function buildOperationTrace(
  operation: ApprovalOperation,
  operationPoints: readonly ApprovalDisagreementPoint[],
): ApprovalOperationDisagreementTrace {
  const runs: ApprovalDisagreementRun[] = [];
  let currentStatus: ApprovalPairStatus | undefined;
  let currentPoints: ApprovalDisagreementPoint[] = [];

  for (const point of operationPoints) {
    if (currentStatus === point.status) {
      currentPoints.push(point);
    } else {
      if (currentStatus !== undefined && currentPoints.length > 0) {
        runs.push(freezeRun(operation, currentStatus, currentPoints));
      }
      currentStatus = point.status;
      currentPoints = [point];
    }
  }
  if (currentStatus !== undefined && currentPoints.length > 0) {
    runs.push(freezeRun(operation, currentStatus, currentPoints));
  }

  let firstDivergence: ApprovalDisagreementPoint | undefined;
  let firstRestoredAgreement: ApprovalDisagreementPoint | undefined;
  let laterDivergence: ApprovalDisagreementPoint | undefined;

  for (const point of operationPoints) {
    if (firstDivergence === undefined) {
      if (point.status === "disagreement") {
        firstDivergence = point;
      }
    } else if (firstRestoredAgreement === undefined) {
      if (point.status === "agreement") {
        firstRestoredAgreement = point;
      }
    } else if (laterDivergence === undefined) {
      if (point.status === "disagreement") {
        laterDivergence = point;
      }
    }
  }

  return Object.freeze({
    operation,
    runs: Object.freeze(runs),
    ...(firstDivergence === undefined ? {} : { firstDivergence }),
    ...(firstRestoredAgreement === undefined ? {} : { firstRestoredAgreement }),
    ...(laterDivergence === undefined ? {} : { laterDivergence }),
  });
}

/**
 * Derive ordered agreement, disagreement, and unavailable runs for each
 * operation between two alternatives in an existing setting impact grid.
 *
 * This function is purely informational: it never synthesizes approvals,
 * persists evidence, alters policy, grants access, or invokes scanners.
 */
export function deriveApprovalDisagreementRuns(
  grid: ApprovalSettingImpactGrid,
  leftAlternativeId: string,
  rightAlternativeId: string,
): ApprovalDisagreementRunReport {
  const byId = indexAlternatives(grid);
  const left = byId.get(leftAlternativeId);
  if (left === undefined) {
    throw new TypeError(
      `Alternative identifier not found in grid: "${leftAlternativeId}".`,
    );
  }
  const right = byId.get(rightAlternativeId);
  if (right === undefined) {
    throw new TypeError(
      `Alternative identifier not found in grid: "${rightAlternativeId}".`,
    );
  }

  validateAlignedResults(left, right);

  const points: ApprovalDisagreementPoint[] = [];
  const pointsByOperation = new Map<
    ApprovalOperation,
    ApprovalDisagreementPoint[]
  >();

  for (let index = 0; index < left.results.length; index += 1) {
    const leftRow = left.results[index]!;
    const rightRow = right.results[index]!;
    const leftOutcome = leftRow.decision.outcome;
    const rightOutcome = rightRow.decision.outcome;
    const point: ApprovalDisagreementPoint = Object.freeze({
      operationId: leftRow.operationId,
      revisionId: leftRow.revisionId,
      operation: leftRow.operation,
      outcomes: Object.freeze({
        left: leftOutcome,
        right: rightOutcome,
      }),
      status: classifyPair(leftOutcome, rightOutcome),
    });
    points.push(point);

    let bucket = pointsByOperation.get(point.operation);
    if (bucket === undefined) {
      bucket = [];
      pointsByOperation.set(point.operation, bucket);
    }
    bucket.push(point);
  }

  const operations: ApprovalOperationDisagreementTrace[] = [];
  for (const [operation, operationPoints] of pointsByOperation) {
    operations.push(buildOperationTrace(operation, operationPoints));
  }

  return Object.freeze({
    leftAlternativeId: left.alternativeId,
    rightAlternativeId: right.alternativeId,
    leftSetting: left.setting,
    rightSetting: right.setting,
    operations: Object.freeze(operations),
    points: Object.freeze(points),
  });
}

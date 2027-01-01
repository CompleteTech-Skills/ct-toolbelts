/** Explain version observations alongside the authoritative approval decision. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalFacts,
  type ApprovalOperation,
} from "./approval-decisions.ts";

export interface ApprovalVersionCoverage {
  readonly decision: ApprovalDecision;
  readonly itemId: string | undefined;
  readonly currentVersion: string | undefined;
  readonly explicitApprovalVersion: string | null;
  readonly matchingHistoryVersions: readonly string[];
  readonly operationExplicitlyListed: boolean;
}

const validOperations: readonly ApprovalOperation[] = [
  "search",
  "download",
  "load",
  "unload",
];

function everyPresent<T>(
  values: readonly T[],
  predicate: (value: T) => boolean,
): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.hasOwn(values, index) || !predicate(values[index]!)) {
      return false;
    }
  }
  return true;
}

function hasValidOperations(
  operations: unknown,
): operations is readonly ApprovalOperation[] {
  return (
    Array.isArray(operations) &&
    everyPresent(operations, (operation) => validOperations.includes(operation))
  );
}

/**
 * Describe only version evidence for this item's scope. The decision remains
 * wholly owned by `decideApproval`; history is never presented as explicit
 * item approval.
 */
export function explainApprovalVersionCoverage(
  facts: ApprovalFacts,
): ApprovalVersionCoverage {
  const decision = decideApproval(facts);
  const evidence = facts.evidence;
  const inScope =
    evidence?.valid === true &&
    evidence.scope === facts.scope &&
    evidence.scopeId === facts.scopeId &&
    evidence.setting === facts.setting;
  const operations =
    evidence && hasValidOperations(evidence.operations)
      ? evidence.operations
      : null;
  const operationCovered =
    operations !== null &&
    (operations.includes(facts.operation) ||
      (facts.scan !== "disabled" &&
        facts.setting === "never-ask" &&
        facts.operation === "download" &&
        operations.includes("load")));
  const matchingHistoryVersions: string[] = [];
  if (
    inScope &&
    facts.setting === "never-ask" &&
    facts.operation !== "search" &&
    Array.isArray(evidence.observedVersions)
  ) {
    for (const observation of evidence.observedVersions) {
      if (observation?.itemId === facts.itemId) {
        matchingHistoryVersions.push(observation.version);
      }
    }
  }
  const observedHistoryAgreesWithExplicitVersion =
    facts.scan === "disabled" ||
    matchingHistoryVersions.length === 0 ||
    matchingHistoryVersions.every(
      (version) => version === evidence?.approvedVersion,
    );
  const explicitApprovalVersion =
    inScope &&
    operationCovered &&
    facts.operation !== "search" &&
    evidence.itemId === facts.itemId &&
    typeof evidence.approvedVersion === "string" &&
    evidence.approvedVersion.trim().length > 0 &&
    observedHistoryAgreesWithExplicitVersion
      ? evidence.approvedVersion
      : null;
  const operationExplicitlyListed =
    inScope && operations !== null && operations.includes(facts.operation);

  return Object.freeze({
    decision,
    itemId: facts.operation === "search" ? facts.itemId : facts.itemId,
    currentVersion:
      "currentVersion" in facts ? facts.currentVersion : undefined,
    explicitApprovalVersion,
    matchingHistoryVersions: Object.freeze(matchingHistoryVersions),
    operationExplicitlyListed,
  });
}

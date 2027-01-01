import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalFacts,
  type ApprovalOperation,
} from "./approval-decisions.ts";

export type ApprovalOperationDisclosureStatus =
  | "not-assessed"
  | "uncertain"
  | "allowed"
  | "approval-required"
  | "paused"
  | "update-warning";

export interface ApprovalOperationDisclosureRow {
  readonly operation: ApprovalOperation;
  readonly status: ApprovalOperationDisclosureStatus;
  readonly reason: string;
}

export type ApprovalOperationAssessments = Readonly<
  Partial<Record<ApprovalOperation, ApprovalFacts>>
>;

const operations: readonly ApprovalOperation[] = [
  "search",
  "download",
  "load",
  "unload",
];

function sameValue<T>(values: readonly T[]): boolean {
  return values.every((value) => value === values[0]);
}

function sharedInputProblem(
  assessments: readonly (readonly [ApprovalOperation, ApprovalFacts])[],
): string | undefined {
  if (assessments.some(([operation, facts]) => facts.operation !== operation)) {
    return "The assessment operation does not match its row.";
  }

  const facts = assessments.map(([, assessment]) => assessment);
  if (
    !sameValue(facts.map((assessment) => assessment.scope)) ||
    !sameValue(facts.map((assessment) => assessment.scopeId)) ||
    !sameValue(facts.map((assessment) => assessment.setting))
  ) {
    return "The operation assessments use inconsistent scope or setting facts.";
  }

  return undefined;
}

function itemMismatch(
  assessments: readonly (readonly [ApprovalOperation, ApprovalFacts])[],
): boolean {
  const itemFacts = assessments.filter(([operation]) => operation !== "search");
  return !sameValue(itemFacts.map(([, assessment]) => assessment.itemId));
}

function versionMismatch(
  assessments: readonly (readonly [ApprovalOperation, ApprovalFacts])[],
): boolean {
  const versionFacts = assessments.filter(
    ([operation]) => operation === "download" || operation === "load",
  );
  return (
    versionFacts.length > 1 &&
    !sameValue(versionFacts.map(([, assessment]) => assessment.currentVersion))
  );
}

function statusFor(
  decision: ApprovalDecision,
): ApprovalOperationDisclosureStatus {
  switch (decision.outcome) {
    case "allowed":
      return "allowed";
    case "approval-required":
      return "approval-required";
    case "paused":
      return "paused";
    case "soft-warning":
      return "update-warning";
    case "unverified":
      return "uncertain";
  }
}

/** Describe each supplied operation assessment independently, without authorizing actions. */
export function discloseApprovalOperations(
  input: ApprovalOperationAssessments,
): readonly ApprovalOperationDisclosureRow[] {
  const entries = operations.flatMap((operation) => {
    const facts = input[operation];
    return facts === undefined ? [] : [[operation, facts] as const];
  });
  const consistencyProblem = sharedInputProblem(entries);
  const hasItemMismatch = itemMismatch(entries);
  const hasVersionMismatch = versionMismatch(entries);

  return Object.freeze(
    operations.map((operation) => {
      const facts = input[operation];
      if (facts === undefined) {
        return Object.freeze({
          operation,
          status: "not-assessed" as const,
          reason: "No assessment was supplied for this operation.",
        });
      }
      // decideApproval gives a failed scan precedence over other invalid facts.
      if (
        facts.operation === operation &&
        (operation === "download" || operation === "load") &&
        facts.scan === "failed"
      ) {
        const decision = decideApproval(facts);
        return Object.freeze({
          operation,
          status: statusFor(decision),
          reason: decision.reason,
        });
      }
      if (consistencyProblem !== undefined) {
        return Object.freeze({
          operation,
          status: "uncertain" as const,
          reason: consistencyProblem,
        });
      }
      if (operation !== "search" && hasItemMismatch) {
        return Object.freeze({
          operation,
          status: "uncertain" as const,
          reason: "The operation assessments refer to inconsistent items.",
        });
      }
      if (
        (operation === "download" || operation === "load") &&
        hasVersionMismatch
      ) {
        return Object.freeze({
          operation,
          status: "uncertain" as const,
          reason: "Download and load use inconsistent current versions.",
        });
      }

      const decision = decideApproval(facts);
      return Object.freeze({
        operation,
        status: statusFor(decision),
        reason: decision.reason,
      });
    }),
  );
}

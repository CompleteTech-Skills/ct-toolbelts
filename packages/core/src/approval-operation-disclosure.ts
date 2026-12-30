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

  const itemFacts = assessments.filter(([operation]) => operation !== "search");
  if (!sameValue(itemFacts.map(([, assessment]) => assessment.itemId))) {
    return "The operation assessments refer to inconsistent items.";
  }

  const versionFacts = assessments.filter(
    ([operation]) => operation === "download" || operation === "load",
  );
  if (
    versionFacts.length > 1 &&
    !sameValue(versionFacts.map(([, assessment]) => assessment.currentVersion))
  ) {
    return "Download and load use inconsistent current versions.";
  }

  return undefined;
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
      if (consistencyProblem !== undefined) {
        return Object.freeze({
          operation,
          status: "uncertain" as const,
          reason: consistencyProblem,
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

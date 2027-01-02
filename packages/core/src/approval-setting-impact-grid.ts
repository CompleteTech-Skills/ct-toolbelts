import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalFacts,
  type ApprovalOperation,
  type ApprovalScope,
  type ApprovalSetting,
  type ScanEvidence,
} from "./approval-decisions.ts";

/** Facts for one proposed operation in the revision sequence. */
export type ApprovalImpactOperation = {
  readonly id: string;
  readonly revisionId: string;
  readonly operation: ApprovalOperation;
  readonly itemId?: string;
  readonly currentVersion?: string;
  readonly isNewItem?: boolean;
  readonly scan?: ScanEvidence;
};

/** Evidence is supplied independently for each alternative and operation. */
export type ApprovalImpactEvidenceSnapshot = {
  readonly operationId: string;
  readonly evidence?: ApprovalEvidence;
};

export type ApprovalSettingAlternative = {
  readonly id: string;
  readonly setting: ApprovalSetting;
  readonly evidence: readonly ApprovalImpactEvidenceSnapshot[];
};

export type ApprovalSettingImpactInput = {
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly operations: readonly ApprovalImpactOperation[];
  readonly alternatives: readonly ApprovalSettingAlternative[];
};

export type ApprovalImpactCell = {
  readonly operationId: string;
  readonly revisionId: string;
  readonly operation: ApprovalOperation;
  readonly decision: ApprovalDecision;
};

export type ApprovalImpactAlternativeSummary = {
  readonly id: string;
  readonly setting: ApprovalSetting;
  readonly questions: number;
  readonly warnings: number;
  readonly pauses: number;
  readonly unverified: number;
};

export type ApprovalImpactDivergence = {
  readonly operationId: string;
  readonly revisionId: string;
  readonly operation: ApprovalOperation;
  readonly outcomes: readonly {
    readonly alternativeId: string;
    readonly outcome: ApprovalDecision["outcome"];
  }[];
};

export type ApprovalSettingImpactGrid = {
  readonly cells: readonly {
    readonly alternativeId: string;
    readonly setting: ApprovalSetting;
    readonly results: readonly ApprovalImpactCell[];
  }[];
  readonly firstDivergence?: ApprovalImpactDivergence;
  readonly summaries: readonly ApprovalImpactAlternativeSummary[];
};

function requireNonblankIdentifier(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a nonblank string.`);
  }
  return value;
}

function indexEvidenceByAlternative(
  input: ApprovalSettingImpactInput,
): Map<string, Map<string, ApprovalImpactEvidenceSnapshot>> {
  const operationIds = new Set<string>();
  for (let opIndex = 0; opIndex < input.operations.length; opIndex += 1) {
    const operation = input.operations[opIndex];
    const operationId = requireNonblankIdentifier(
      operation?.id,
      `Operation identifier at operations[${opIndex}]`,
    );
    requireNonblankIdentifier(
      operation?.revisionId,
      `Revision identifier at operations[${opIndex}]`,
    );
    if (operationIds.has(operationId)) {
      throw new TypeError(`Duplicate operation identifier: "${operationId}".`);
    }
    operationIds.add(operationId);
  }

  const evidenceByAlternative = new Map<
    string,
    Map<string, ApprovalImpactEvidenceSnapshot>
  >();
  for (let altIndex = 0; altIndex < input.alternatives.length; altIndex += 1) {
    const alternative = input.alternatives[altIndex];
    const alternativeId = requireNonblankIdentifier(
      alternative?.id,
      `Alternative identifier at alternatives[${altIndex}]`,
    );
    if (evidenceByAlternative.has(alternativeId)) {
      throw new TypeError(
        `Duplicate alternative identifier: "${alternativeId}".`,
      );
    }
    const snapshotsByOperation = new Map<
      string,
      ApprovalImpactEvidenceSnapshot
    >();
    for (
      let snapIndex = 0;
      snapIndex < alternative.evidence.length;
      snapIndex += 1
    ) {
      const snapshot = alternative.evidence[snapIndex];
      const snapshotOperationId = requireNonblankIdentifier(
        snapshot?.operationId,
        `Snapshot operation identifier at alternatives[${altIndex}].evidence[${snapIndex}]`,
      );
      if (snapshotsByOperation.has(snapshotOperationId)) {
        throw new TypeError(
          `Ambiguous evidence snapshot for alternative "${alternativeId}" and operation "${snapshotOperationId}".`,
        );
      }
      snapshotsByOperation.set(snapshotOperationId, snapshot);
    }
    evidenceByAlternative.set(alternativeId, snapshotsByOperation);
  }

  return evidenceByAlternative;
}

/**
 * Compare the questions, warnings and pauses produced by each setting.
 * This is informational only: each decision is evaluated from the supplied
 * facts and that alternative's explicit evidence snapshot for that operation.
 */
export function compareApprovalSettingImpact(
  input: ApprovalSettingImpactInput,
): ApprovalSettingImpactGrid {
  const evidenceByAlternative = indexEvidenceByAlternative(input);
  const cells = input.alternatives.map((alternative) => {
    const snapshotsByOperation = evidenceByAlternative.get(alternative.id)!;
    return {
      alternativeId: alternative.id,
      setting: alternative.setting,
      results: input.operations.map((operation) => {
        const snapshot = snapshotsByOperation.get(operation.id);
        const common = {
          scope: input.scope,
          scopeId: input.scopeId,
          setting: alternative.setting,
          evidence: snapshot?.evidence,
        };
        const facts: ApprovalFacts =
          operation.operation === "search"
            ? {
                ...common,
                operation: "search",
                ...(operation.itemId === undefined
                  ? {}
                  : { itemId: operation.itemId }),
                ...(operation.currentVersion === undefined
                  ? {}
                  : { currentVersion: operation.currentVersion }),
                ...(operation.isNewItem === undefined
                  ? {}
                  : { isNewItem: operation.isNewItem }),
                ...(operation.scan === undefined
                  ? {}
                  : { scan: operation.scan }),
              }
            : {
                ...common,
                operation: operation.operation,
                itemId: operation.itemId ?? "",
                currentVersion: operation.currentVersion ?? "",
                isNewItem: operation.isNewItem as boolean,
                scan: operation.scan ?? "missing",
              };
        return {
          operationId: operation.id,
          revisionId: operation.revisionId,
          operation: operation.operation,
          decision: decideApproval(facts),
        };
      }),
    };
  });

  let firstDivergence: ApprovalImpactDivergence | undefined;
  for (let index = 0; index < input.operations.length; index += 1) {
    const operation = input.operations[index];
    if (!operation || cells.length < 2) continue;
    const outcomes = cells.map((cell) => ({
      alternativeId: cell.alternativeId,
      outcome: cell.results[index]?.decision.outcome ?? "unverified",
    }));
    if (new Set(outcomes.map((entry) => entry.outcome)).size > 1) {
      firstDivergence = {
        operationId: operation.id,
        revisionId: operation.revisionId,
        operation: operation.operation,
        outcomes,
      };
      break;
    }
  }

  const summaries = cells.map((cell) => ({
    id: cell.alternativeId,
    setting: cell.setting,
    questions: cell.results.filter(
      (entry) => entry.decision.outcome === "approval-required",
    ).length,
    warnings: cell.results.filter(
      (entry) => entry.decision.outcome === "soft-warning",
    ).length,
    pauses: cell.results.filter((entry) => entry.decision.outcome === "paused")
      .length,
    unverified: cell.results.filter(
      (entry) => entry.decision.outcome === "unverified",
    ).length,
  }));

  return {
    cells,
    ...(firstDivergence === undefined ? {} : { firstDivergence }),
    summaries,
  };
}

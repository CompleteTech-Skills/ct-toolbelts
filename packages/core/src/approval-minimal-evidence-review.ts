/** Read-only witness review for saved approval records against one decision. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalFacts,
  type ApprovalOperation,
  type ApprovalOutcome,
  type ApprovalScope,
  type ApprovalSetting,
  type ScanEvidence,
} from "./approval-decisions.ts";

export type ApprovalEvidenceReviewFacts =
  | {
      readonly operation: "search";
      readonly scope: ApprovalScope;
      readonly scopeId: string;
      readonly setting: ApprovalSetting;
      readonly itemId?: string;
      readonly currentVersion?: string;
      readonly isNewItem?: boolean;
      readonly scan?: ScanEvidence;
    }
  | {
      readonly operation: Exclude<ApprovalOperation, "search">;
      readonly scope: ApprovalScope;
      readonly scopeId: string;
      readonly setting: ApprovalSetting;
      readonly itemId: string;
      readonly currentVersion: string;
      readonly isNewItem: boolean;
      readonly scan: ScanEvidence;
    };

export interface ApprovalMinimalEvidenceReviewInput {
  readonly facts: ApprovalEvidenceReviewFacts;
  readonly records: readonly (ApprovalEvidence | undefined)[];
}

export interface ApprovalEvidenceRecordEvaluation {
  readonly position: number;
  readonly present: boolean;
  readonly decision: ApprovalDecision;
  readonly matchesNoEvidence: boolean;
  readonly soleWitnessForOutcome: boolean;
}

export interface ApprovalOutcomeWitnessGroup {
  readonly outcome: ApprovalOutcome;
  readonly positions: readonly number[];
  readonly witnessCount: number;
  readonly soleWitnessPosition: number | null;
  readonly matchesNoEvidence: boolean;
}

export interface ApprovalReasonWitnessGroup {
  readonly outcome: ApprovalOutcome;
  readonly reason: string;
  readonly requiresHumanApproval: boolean;
  readonly positions: readonly number[];
  readonly witnessCount: number;
  readonly soleWitnessPosition: number | null;
  readonly matchesNoEvidenceOutcome: boolean;
  readonly matchesNoEvidenceReason: boolean;
  readonly matchesNoEvidenceHumanApproval: boolean;
  readonly matchesNoEvidence: boolean;
}

export interface ApprovalMinimalEvidenceReview {
  readonly informationalOnly: true;
  readonly grantsPermission: false;
  readonly selectsWinningSetting: false;
  readonly noEvidence: ApprovalDecision;
  readonly evaluations: readonly ApprovalEvidenceRecordEvaluation[];
  readonly byOutcome: Readonly<Record<ApprovalOutcome, readonly number[]>>;
  readonly outcomeGroups: readonly ApprovalOutcomeWitnessGroup[];
  readonly reasonGroups: readonly ApprovalReasonWitnessGroup[];
  readonly essentialPositions: readonly number[];
  readonly redundantPositions: readonly number[];
  readonly hasMultipleOutcomes: boolean;
  readonly recordCount: number;
}

const outcomeOrder: readonly ApprovalOutcome[] = [
  "allowed",
  "approval-required",
  "soft-warning",
  "paused",
  "unverified",
];

function unverifiedDecision(reason: string): ApprovalDecision {
  return Object.freeze({
    outcome: "unverified",
    reason,
    requiresHumanApproval: true,
  });
}

function buildBaseFacts(facts: ApprovalEvidenceReviewFacts): ApprovalFacts {
  return {
    operation: facts.operation,
    scope: facts.scope,
    scopeId: facts.scopeId,
    setting: facts.setting,
    ...(facts.itemId !== undefined ? { itemId: facts.itemId } : {}),
    ...(facts.currentVersion !== undefined
      ? { currentVersion: facts.currentVersion }
      : {}),
    ...(facts.isNewItem !== undefined ? { isNewItem: facts.isNewItem } : {}),
    ...(facts.scan !== undefined ? { scan: facts.scan } : {}),
  } as ApprovalFacts;
}

/**
 * Evaluate each supplied approval record separately with `decideApproval`
 * against the same operation, scope, item, version, and supplied status facts.
 * Groups positions by outcome and marks sole witnesses whose omission leaves
 * no other record producing that outcome. Never combines records into a grant
 * or chooses a winning setting.
 */
export function reviewApprovalMinimalEvidence(
  input: ApprovalMinimalEvidenceReviewInput,
): ApprovalMinimalEvidenceReview {
  if (
    input === null ||
    typeof input !== "object" ||
    input.facts === null ||
    typeof input.facts !== "object" ||
    !Array.isArray(input.records)
  ) {
    throw new TypeError(
      "Review facts and an array of approval records are required.",
    );
  }

  const baseFacts = buildBaseFacts(input.facts);
  const noEvidence = decideApproval(baseFacts);

  const grouped: Record<ApprovalOutcome, number[]> = {
    allowed: [],
    "approval-required": [],
    "soft-warning": [],
    paused: [],
    unverified: [],
  };

  const groupedByReason = new Map<
    ApprovalOutcome,
    Map<
      string,
      {
        readonly reason: string;
        readonly requiresHumanApproval: boolean;
        readonly positions: number[];
      }
    >
  >();

  function recordPosition(
    outcome: ApprovalOutcome,
    decision: ApprovalDecision,
    position: number,
  ): void {
    grouped[outcome].push(position);
    let byReason = groupedByReason.get(outcome);
    if (!byReason) {
      byReason = new Map();
      groupedByReason.set(outcome, byReason);
    }
    const key = `${decision.requiresHumanApproval ? "1" : "0"}\0${decision.reason}`;
    let bucket = byReason.get(key);
    if (!bucket) {
      bucket = {
        reason: decision.reason,
        requiresHumanApproval: decision.requiresHumanApproval,
        positions: [],
      };
      byReason.set(key, bucket);
    }
    bucket.positions.push(position);
  }

  const pending: {
    readonly position: number;
    readonly present: boolean;
    readonly decision: ApprovalDecision;
  }[] = [];

  for (let position = 0; position < input.records.length; position += 1) {
    const slotExists = Object.hasOwn(input.records, position);
    if (!slotExists) {
      const decision = unverifiedDecision(
        "The evidence record slot is missing.",
      );
      recordPosition(decision.outcome, decision, position);
      pending.push({ position, present: false, decision });
      continue;
    }

    const record = input.records[position];
    const present = record !== undefined;
    const decision = decideApproval({
      ...baseFacts,
      ...(present ? { evidence: record } : {}),
    } as ApprovalFacts);
    recordPosition(decision.outcome, decision, position);
    pending.push({ position, present, decision });
  }

  const essentialPositions: number[] = [];
  const redundantPositions: number[] = [];

  const evaluations = pending.map((entry): ApprovalEvidenceRecordEvaluation => {
    const witnesses = grouped[entry.decision.outcome];
    const soleWitnessForOutcome = witnesses.length === 1;
    if (soleWitnessForOutcome) {
      essentialPositions.push(entry.position);
    } else {
      redundantPositions.push(entry.position);
    }
    return Object.freeze({
      position: entry.position,
      present: entry.present,
      decision: entry.decision,
      matchesNoEvidence: entry.decision.outcome === noEvidence.outcome,
      soleWitnessForOutcome,
    });
  });

  const byOutcome = Object.freeze({
    allowed: Object.freeze(grouped.allowed),
    "approval-required": Object.freeze(grouped["approval-required"]),
    "soft-warning": Object.freeze(grouped["soft-warning"]),
    paused: Object.freeze(grouped.paused),
    unverified: Object.freeze(grouped.unverified),
  });

  const outcomeGroups: ApprovalOutcomeWitnessGroup[] = [];
  const reasonGroups: ApprovalReasonWitnessGroup[] = [];
  for (const outcome of outcomeOrder) {
    const positions = byOutcome[outcome];
    if (positions.length === 0) continue;
    outcomeGroups.push(
      Object.freeze({
        outcome,
        positions,
        witnessCount: positions.length,
        soleWitnessPosition: positions.length === 1 ? positions[0]! : null,
        matchesNoEvidence: outcome === noEvidence.outcome,
      }),
    );

    const byReason = groupedByReason.get(outcome);
    if (byReason) {
      const sortedBuckets = Array.from(byReason.values()).sort((a, b) => {
        if (a.reason < b.reason) return -1;
        if (a.reason > b.reason) return 1;
        if (a.requiresHumanApproval === b.requiresHumanApproval) return 0;
        return a.requiresHumanApproval ? 1 : -1;
      });
      for (const bucket of sortedBuckets) {
        const reasonPositions = Object.freeze(bucket.positions);
        const matchesNoEvidenceOutcome = outcome === noEvidence.outcome;
        const matchesNoEvidenceReason = bucket.reason === noEvidence.reason;
        const matchesNoEvidenceHumanApproval =
          bucket.requiresHumanApproval === noEvidence.requiresHumanApproval;
        reasonGroups.push(
          Object.freeze({
            outcome,
            reason: bucket.reason,
            requiresHumanApproval: bucket.requiresHumanApproval,
            positions: reasonPositions,
            witnessCount: reasonPositions.length,
            soleWitnessPosition:
              reasonPositions.length === 1 ? reasonPositions[0]! : null,
            matchesNoEvidenceOutcome,
            matchesNoEvidenceReason,
            matchesNoEvidenceHumanApproval,
            matchesNoEvidence:
              matchesNoEvidenceOutcome &&
              matchesNoEvidenceReason &&
              matchesNoEvidenceHumanApproval,
          }),
        );
      }
    }
  }

  return Object.freeze({
    informationalOnly: true,
    grantsPermission: false,
    selectsWinningSetting: false,
    noEvidence,
    evaluations: Object.freeze(evaluations),
    byOutcome,
    outcomeGroups: Object.freeze(outcomeGroups),
    reasonGroups: Object.freeze(reasonGroups),
    essentialPositions: Object.freeze(essentialPositions),
    redundantPositions: Object.freeze(redundantPositions),
    hasMultipleOutcomes: outcomeGroups.length > 1,
    recordCount: input.records.length,
  });
}

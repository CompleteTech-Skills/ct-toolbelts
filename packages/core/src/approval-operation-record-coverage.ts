/** Read-only joint coverage review for approval records across operations. */

import {
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalOperation,
  type ApprovalOutcome,
} from "./approval-decisions.ts";
import {
  reviewApprovalMinimalEvidence,
  type ApprovalEvidenceRecordEvaluation,
  type ApprovalEvidenceReviewFacts,
  type ApprovalMinimalEvidenceReview,
  type ApprovalOutcomeWitnessGroup,
} from "./approval-minimal-evidence-review.ts";

export interface ApprovalOperationCoverageStepInput {
  readonly operation: ApprovalOperation;
  readonly facts?: ApprovalEvidenceReviewFacts;
}

export interface ApprovalOutcomePatternInput {
  readonly label?: string;
  readonly outcomes: Readonly<
    Partial<Record<ApprovalOperation, ApprovalOutcome>>
  >;
}

export interface ApprovalOperationRecordCoverageInput {
  readonly itemId: string;
  readonly steps: readonly ApprovalOperationCoverageStepInput[];
  readonly records: readonly (ApprovalEvidence | undefined)[];
  readonly patterns: readonly ApprovalOutcomePatternInput[];
}

export interface ApprovalOperationCoverageStep {
  readonly operation: ApprovalOperation;
  readonly identityStatus: "matched" | "unverified";
  readonly review: ApprovalMinimalEvidenceReview;
  readonly noEvidence: ApprovalDecision;
  readonly indistinguishableFromNoEvidence: readonly number[];
  readonly allRecordsMatchNoEvidence: boolean;
  readonly unresolvedPositions: readonly number[];
}

export interface ApprovalOperationPatternMatch {
  readonly operation: ApprovalOperation;
  readonly expectedOutcome: ApprovalOutcome;
  readonly matchingPositions: readonly number[];
  readonly matchCount: number;
  readonly partialOnlyPositions: readonly number[];
  readonly indistinguishableFromNoEvidencePositions: readonly number[];
  readonly expectedMatchesNoEvidence: boolean;
}

export interface ApprovalOutcomePatternCoverage {
  readonly index: number;
  readonly label: string | null;
  readonly requestedOutcomes: Readonly<
    Partial<Record<ApprovalOperation, ApprovalOutcome>>
  >;
  readonly stepCount: number;
  readonly matchingRecordPositions: readonly number[];
  readonly fullMatchCount: number;
  readonly perOperation: readonly ApprovalOperationPatternMatch[];
  readonly partialMatchesByOperation: Readonly<
    Partial<Record<ApprovalOperation, readonly number[]>>
  >;
  readonly partialMatchPositions: readonly number[];
  readonly indistinguishableSteps: readonly ApprovalOperation[];
  readonly perOperationIndistinguishablePositions: Readonly<
    Partial<Record<ApprovalOperation, readonly number[]>>
  >;
  readonly hasFullMatch: boolean;
  readonly hasUnresolvedOutcome: boolean;
}

export interface ApprovalOperationRecordCoverage {
  readonly informationalOnly: true;
  readonly grantsPermission: false;
  readonly selectsWinningSetting: false;
  readonly combinesRecords: false;
  readonly itemId: string;
  readonly recordCount: number;
  readonly operations: readonly ApprovalOperation[];
  readonly steps: readonly ApprovalOperationCoverageStep[];
  readonly patterns: readonly ApprovalOutcomePatternCoverage[];
}

const validOperations: readonly ApprovalOperation[] = [
  "search",
  "download",
  "load",
  "unload",
];

const validOutcomes: readonly ApprovalOutcome[] = [
  "allowed",
  "approval-required",
  "soft-warning",
  "paused",
  "unverified",
];

function isApprovalOperation(value: unknown): value is ApprovalOperation {
  return validOperations.some((operation) => operation === value);
}

function isApprovalOutcome(value: unknown): value is ApprovalOutcome {
  return validOutcomes.some((outcome) => outcome === value);
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isUnresolvedOutcome(outcome: ApprovalOutcome): boolean {
  return (
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified"
  );
}

function unverifiedReview(
  recordCount: number,
  records: readonly (ApprovalEvidence | undefined)[],
  reason: string,
): ApprovalMinimalEvidenceReview {
  const decision: ApprovalDecision = Object.freeze({
    outcome: "unverified",
    reason,
    requiresHumanApproval: true,
  });

  const positions: number[] = [];
  const evaluations: ApprovalEvidenceRecordEvaluation[] = [];
  for (let position = 0; position < recordCount; position += 1) {
    const slotExists = Object.hasOwn(records, position);
    const present = slotExists && records[position] !== undefined;
    positions.push(position);
    evaluations.push(
      Object.freeze({
        position,
        present,
        decision,
        matchesNoEvidence: true,
        soleWitnessForOutcome: recordCount === 1,
      }),
    );
  }

  const frozenPositions = Object.freeze(positions);
  const byOutcome = Object.freeze({
    allowed: Object.freeze([] as number[]),
    "approval-required": Object.freeze([] as number[]),
    "soft-warning": Object.freeze([] as number[]),
    paused: Object.freeze([] as number[]),
    unverified: frozenPositions,
  });

  const outcomeGroups: ApprovalOutcomeWitnessGroup[] =
    recordCount === 0
      ? []
      : [
          Object.freeze({
            outcome: "unverified",
            positions: frozenPositions,
            witnessCount: recordCount,
            soleWitnessPosition: recordCount === 1 ? 0 : null,
            matchesNoEvidence: true,
          }),
        ];

  const reasonGroups =
    recordCount === 0
      ? []
      : [
          Object.freeze({
            outcome: "unverified" as const,
            reason: decision.reason,
            requiresHumanApproval: decision.requiresHumanApproval,
            positions: frozenPositions,
            witnessCount: recordCount,
            soleWitnessPosition: recordCount === 1 ? 0 : null,
            matchesNoEvidenceOutcome: true,
            matchesNoEvidenceReason: true,
            matchesNoEvidenceHumanApproval: true,
            matchesNoEvidence: true,
          }),
        ];

  const review = {
    informationalOnly: true as const,
    grantsPermission: false as const,
    selectsWinningSetting: false as const,
    noEvidence: decision,
    evaluations: Object.freeze(evaluations),
    byOutcome,
    outcomeGroups: Object.freeze(outcomeGroups),
    reasonGroups: Object.freeze(reasonGroups),
    essentialPositions: Object.freeze(recordCount === 1 ? [0] : []),
    redundantPositions: Object.freeze(recordCount > 1 ? positions : []),
    hasMultipleOutcomes: false,
    recordCount,
  };
  return Object.freeze(review);
}

function evaluateStep(
  itemId: string,
  step: ApprovalOperationCoverageStepInput,
  records: readonly (ApprovalEvidence | undefined)[],
): ApprovalOperationCoverageStep {
  let identityStatus: "matched" | "unverified" = "matched";
  let review: ApprovalMinimalEvidenceReview;

  if (
    step.facts === undefined ||
    step.facts === null ||
    typeof step.facts !== "object"
  ) {
    identityStatus = "unverified";
    review = unverifiedReview(
      records.length,
      records,
      `Facts for the requested ${step.operation} operation are missing.`,
    );
  } else if (step.facts.operation !== step.operation) {
    identityStatus = "unverified";
    review = unverifiedReview(
      records.length,
      records,
      "Supplied facts do not match the requested operation.",
    );
  } else if (
    step.facts.operation !== "search" &&
    step.facts.itemId !== itemId
  ) {
    identityStatus = "unverified";
    review = unverifiedReview(
      records.length,
      records,
      "Supplied facts identify a different item.",
    );
  } else if (
    step.facts.operation === "search" &&
    step.facts.itemId !== undefined &&
    step.facts.itemId !== itemId
  ) {
    identityStatus = "unverified";
    review = unverifiedReview(
      records.length,
      records,
      "Supplied facts identify a different item.",
    );
  } else {
    review = reviewApprovalMinimalEvidence({
      facts: step.facts,
      records,
    });
  }

  const indistinguishableFromNoEvidence: number[] = [];
  const unresolvedPositions: number[] = [];
  for (const evaluation of review.evaluations) {
    if (evaluation.matchesNoEvidence) {
      indistinguishableFromNoEvidence.push(evaluation.position);
    }
    if (evaluation.decision.requiresHumanApproval) {
      unresolvedPositions.push(evaluation.position);
    }
  }

  return Object.freeze({
    operation: step.operation,
    identityStatus,
    review,
    noEvidence: review.noEvidence,
    indistinguishableFromNoEvidence: Object.freeze(
      indistinguishableFromNoEvidence,
    ),
    allRecordsMatchNoEvidence:
      records.length > 0 &&
      indistinguishableFromNoEvidence.length === records.length,
    unresolvedPositions: Object.freeze(unresolvedPositions),
  });
}

interface CachedPatternComparison {
  readonly stepCount: number;
  readonly matchingRecordPositions: readonly number[];
  readonly fullMatchCount: number;
  readonly perOperation: readonly ApprovalOperationPatternMatch[];
  readonly partialMatchesByOperation: Readonly<
    Partial<Record<ApprovalOperation, readonly number[]>>
  >;
  readonly partialMatchPositions: readonly number[];
  readonly indistinguishableSteps: readonly ApprovalOperation[];
  readonly perOperationIndistinguishablePositions: Readonly<
    Partial<Record<ApprovalOperation, readonly number[]>>
  >;
  readonly hasFullMatch: boolean;
  readonly hasUnresolvedOutcome: boolean;
}

function computePatternComparison(
  patternSteps: readonly ApprovalOperationCoverageStep[],
  requestedOutcomes: Readonly<
    Partial<Record<ApprovalOperation, ApprovalOutcome>>
  >,
  recordCount: number,
): CachedPatternComparison {
  const matchingRecordPositions: number[] = [];
  const partialMatchPositions: number[] = [];
  for (let position = 0; position < recordCount; position += 1) {
    let matchedSteps = 0;
    for (const step of patternSteps) {
      const expected = requestedOutcomes[step.operation]!;
      const evaluation = step.review.evaluations[position]!;
      if (evaluation.decision.outcome === expected) {
        matchedSteps += 1;
      }
    }
    if (matchedSteps === patternSteps.length) {
      matchingRecordPositions.push(position);
    } else if (matchedSteps > 0) {
      partialMatchPositions.push(position);
    }
  }
  const fullMatchSet = new Set(matchingRecordPositions);

  const perOperation: ApprovalOperationPatternMatch[] = [];
  const partialMatchesByOperationMutable: Partial<
    Record<ApprovalOperation, readonly number[]>
  > = {};
  const indistinguishableSteps: ApprovalOperation[] = [];
  const perOperationIndistinguishableMutable: Partial<
    Record<ApprovalOperation, readonly number[]>
  > = {};
  let hasUnresolvedOutcome = false;

  for (const step of patternSteps) {
    const expectedOutcome = requestedOutcomes[step.operation]!;
    if (isUnresolvedOutcome(expectedOutcome)) {
      hasUnresolvedOutcome = true;
    }

    const matchingPositions: number[] = [];
    const partialOnlyPositions: number[] = [];
    const indistinguishableFromNoEvidencePositions: number[] = [];

    for (const evaluation of step.review.evaluations) {
      if (evaluation.decision.outcome === expectedOutcome) {
        matchingPositions.push(evaluation.position);
        if (!fullMatchSet.has(evaluation.position)) {
          partialOnlyPositions.push(evaluation.position);
        }
        if (evaluation.matchesNoEvidence) {
          indistinguishableFromNoEvidencePositions.push(evaluation.position);
        }
      }
    }

    const frozenPartialOnly = Object.freeze(partialOnlyPositions);
    partialMatchesByOperationMutable[step.operation] = frozenPartialOnly;

    const expectedMatchesNoEvidence =
      expectedOutcome === step.noEvidence.outcome;
    if (expectedMatchesNoEvidence) {
      indistinguishableSteps.push(step.operation);
    }
    perOperationIndistinguishableMutable[step.operation] =
      step.indistinguishableFromNoEvidence;

    perOperation.push(
      Object.freeze({
        operation: step.operation,
        expectedOutcome,
        matchingPositions: Object.freeze(matchingPositions),
        matchCount: matchingPositions.length,
        partialOnlyPositions: frozenPartialOnly,
        indistinguishableFromNoEvidencePositions: Object.freeze(
          indistinguishableFromNoEvidencePositions,
        ),
        expectedMatchesNoEvidence,
      }),
    );
  }

  return {
    stepCount: patternSteps.length,
    matchingRecordPositions: Object.freeze(matchingRecordPositions),
    fullMatchCount: matchingRecordPositions.length,
    perOperation: Object.freeze(perOperation),
    partialMatchesByOperation: Object.freeze(partialMatchesByOperationMutable),
    partialMatchPositions: Object.freeze(partialMatchPositions),
    indistinguishableSteps: Object.freeze(indistinguishableSteps),
    perOperationIndistinguishablePositions: Object.freeze(
      perOperationIndistinguishableMutable,
    ),
    hasFullMatch: matchingRecordPositions.length > 0,
    hasUnresolvedOutcome,
  };
}

/**
 * Evaluate whether the same single approval record position explains the
 * requested outcome pattern across separate operations on one item.
 * Composes `reviewApprovalMinimalEvidence` per operation without combining
 * separate records, selecting a winner, or granting authorization.
 */
export function reviewApprovalOperationRecordCoverage(
  input: ApprovalOperationRecordCoverageInput,
): ApprovalOperationRecordCoverage {
  if (
    input === null ||
    typeof input !== "object" ||
    !nonblank(input.itemId) ||
    !Array.isArray(input.steps) ||
    !Array.isArray(input.records) ||
    !Array.isArray(input.patterns)
  ) {
    throw new TypeError(
      "An item identity, steps array, records array, and patterns array are required.",
    );
  }

  const seenOperations = new Set<ApprovalOperation>();
  const steps: ApprovalOperationCoverageStep[] = [];
  const stepByOperation = new Map<
    ApprovalOperation,
    ApprovalOperationCoverageStep
  >();

  for (let index = 0; index < input.steps.length; index += 1) {
    if (!Object.hasOwn(input.steps, index)) {
      throw new TypeError(`Coverage step ${index} is missing.`);
    }
    const step = input.steps[index];
    if (
      step === null ||
      typeof step !== "object" ||
      !isApprovalOperation(step.operation)
    ) {
      throw new TypeError(
        `Coverage step ${index} is missing a recognized operation.`,
      );
    }
    if (seenOperations.has(step.operation)) {
      throw new TypeError(
        `Duplicate coverage step for operation "${step.operation}".`,
      );
    }
    seenOperations.add(step.operation);
    const evaluated = evaluateStep(input.itemId, step, input.records);
    steps.push(evaluated);
    stepByOperation.set(step.operation, evaluated);
  }

  const operations = Object.freeze(steps.map((step) => step.operation));
  const recordCount = input.records.length;
  const patterns: ApprovalOutcomePatternCoverage[] = [];
  const comparisonCache = new Map<string, CachedPatternComparison>();

  for (let index = 0; index < input.patterns.length; index += 1) {
    if (!Object.hasOwn(input.patterns, index)) {
      throw new TypeError(`Outcome pattern ${index} is missing.`);
    }
    const patternInput = input.patterns[index];
    if (
      patternInput === null ||
      typeof patternInput !== "object" ||
      patternInput.outcomes === null ||
      typeof patternInput.outcomes !== "object" ||
      Array.isArray(patternInput.outcomes)
    ) {
      throw new TypeError(
        `Outcome pattern ${index} requires an outcomes object.`,
      );
    }
    if (
      patternInput.label !== undefined &&
      typeof patternInput.label !== "string"
    ) {
      throw new TypeError(`Outcome pattern ${index} label must be a string.`);
    }

    const keys = Object.keys(patternInput.outcomes);
    if (keys.length === 0) {
      throw new TypeError(
        `Outcome pattern ${index} must specify at least one operation outcome.`,
      );
    }

    const requestedOutcomesMutable: Partial<
      Record<ApprovalOperation, ApprovalOutcome>
    > = {};
    for (const key of keys) {
      if (!isApprovalOperation(key)) {
        throw new TypeError(
          `Outcome pattern ${index} contains an unrecognized operation "${key}".`,
        );
      }
      if (!stepByOperation.has(key)) {
        throw new TypeError(
          `Outcome pattern ${index} references operation "${key}" which is absent from steps.`,
        );
      }
      const outcome = patternInput.outcomes[key];
      if (!isApprovalOutcome(outcome)) {
        throw new TypeError(
          `Outcome pattern ${index} has an unrecognized outcome for "${key}".`,
        );
      }
      requestedOutcomesMutable[key] = outcome;
    }

    const patternSteps = steps.filter(
      (step) => requestedOutcomesMutable[step.operation] !== undefined,
    );
    const cacheKey = patternSteps
      .map(
        (step) =>
          `${step.operation}=${requestedOutcomesMutable[step.operation]!}`,
      )
      .join(",");

    let comparison = comparisonCache.get(cacheKey);
    if (comparison === undefined) {
      comparison = computePatternComparison(
        patternSteps,
        requestedOutcomesMutable,
        recordCount,
      );
      comparisonCache.set(cacheKey, comparison);
    }

    patterns.push(
      Object.freeze({
        index,
        label: patternInput.label ?? null,
        requestedOutcomes: Object.freeze(requestedOutcomesMutable),
        ...comparison,
      }),
    );
  }

  return Object.freeze({
    informationalOnly: true,
    grantsPermission: false,
    selectsWinningSetting: false,
    combinesRecords: false,
    itemId: input.itemId,
    recordCount,
    operations,
    steps: Object.freeze(steps),
    patterns: Object.freeze(patterns),
  });
}

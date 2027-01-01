/** Read-only disclosure joining witness positions to version coverage explanations. */

import type {
  ApprovalDecision,
  ApprovalEvidence,
  ApprovalFacts,
  ApprovalOutcome,
} from "./approval-decisions.ts";
import {
  reviewApprovalMinimalEvidence,
  type ApprovalEvidenceReviewFacts,
  type ApprovalMinimalEvidenceReview,
  type ApprovalMinimalEvidenceReviewInput,
} from "./approval-minimal-evidence-review.ts";
import {
  explainApprovalVersionCoverage,
  type ApprovalVersionCoverage,
} from "./approval-version-coverage.ts";

export type ApprovalWitnessVersionEvidenceSource =
  | "explicit-approval"
  | "observed-history"
  | "explicit-and-observed-history"
  | "absent-version-evidence"
  | "missing-record";

export interface ApprovalWitnessVersionRecord {
  readonly position: number;
  readonly present: boolean;
  readonly slotExists: boolean;
  readonly decision: ApprovalDecision;
  readonly matchesNoEvidence: boolean;
  readonly soleWitnessForOutcome: boolean;
  readonly evidenceSource: ApprovalWitnessVersionEvidenceSource;
  readonly coverage: ApprovalVersionCoverage | null;
  readonly explicitApprovalVersion: string | null;
  readonly matchingHistoryVersions: readonly string[];
  readonly operationExplicitlyListed: boolean;
  readonly explanationKey: string;
}

export interface ApprovalWitnessVersionExplanationGroup {
  readonly outcome: ApprovalOutcome;
  readonly positions: readonly number[];
  readonly witnessCount: number;
  readonly soleWitnessPosition: number | null;
  readonly matchesNoEvidence: boolean;
  readonly evidenceSources: readonly ApprovalWitnessVersionEvidenceSource[];
  readonly explicitApprovalVersions: readonly string[];
  readonly matchingHistoryVersions: readonly string[];
  readonly explanationKeys: readonly string[];
  readonly distinctExplanationCount: number;
  readonly hasMixedExplanations: boolean;
}

export interface ApprovalWitnessVersionDisclosure {
  readonly informationalOnly: true;
  readonly grantsPermission: false;
  readonly selectsWinningRecord: false;
  readonly combinesPermissions: false;
  readonly noEvidence: ApprovalDecision;
  readonly review: ApprovalMinimalEvidenceReview;
  readonly witnesses: readonly ApprovalWitnessVersionRecord[];
  readonly outcomeGroups: readonly ApprovalWitnessVersionExplanationGroup[];
  readonly mixedOutcomeGroups: readonly ApprovalOutcome[];
  readonly hasMixedExplanations: boolean;
  readonly recordCount: number;
}

const emptyVersions: readonly string[] = Object.freeze([]);

function buildBaseFacts(facts: ApprovalEvidenceReviewFacts): ApprovalFacts {
  const operation = facts.operation;
  const scope = facts.scope;
  const scopeId = facts.scopeId;
  const setting = facts.setting;
  const itemId = facts.itemId;
  const currentVersion = facts.currentVersion;
  const isNewItem = facts.isNewItem;
  const scan = facts.scan;
  return Object.freeze({
    operation,
    scope,
    scopeId,
    setting,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(currentVersion !== undefined ? { currentVersion } : {}),
    ...(isNewItem !== undefined ? { isNewItem } : {}),
    ...(scan !== undefined ? { scan } : {}),
  }) as ApprovalFacts;
}

interface SnapshotMemo {
  readonly records: WeakMap<object, ApprovalEvidence>;
  readonly operations: WeakMap<object, unknown>;
  readonly observedVersions: WeakMap<object, unknown>;
  readonly observations: WeakMap<object, unknown>;
}

function createSnapshotMemo(): SnapshotMemo {
  return {
    records: new WeakMap(),
    operations: new WeakMap(),
    observedVersions: new WeakMap(),
    observations: new WeakMap(),
  };
}

function snapshotOperations(value: unknown, memo: SnapshotMemo): unknown {
  if (!Array.isArray(value)) {
    return value;
  }
  if (memo.operations.has(value)) {
    return memo.operations.get(value);
  }
  const length = value.length;
  const copy = new Array(length);
  for (let index = 0; index < length; index += 1) {
    if (Object.hasOwn(value, index)) {
      copy[index] = value[index];
    }
  }
  const frozen = Object.freeze(copy);
  memo.operations.set(value, frozen);
  return frozen;
}

function snapshotObservedVersions(value: unknown, memo: SnapshotMemo): unknown {
  if (!Array.isArray(value)) {
    return value;
  }
  if (memo.observedVersions.has(value)) {
    return memo.observedVersions.get(value);
  }
  const length = value.length;
  const copy = new Array(length);
  for (let index = 0; index < length; index += 1) {
    if (Object.hasOwn(value, index)) {
      const entry = value[index];
      if (entry !== null && typeof entry === "object") {
        if (memo.observations.has(entry)) {
          copy[index] = memo.observations.get(entry);
        } else {
          const observation = entry as { itemId?: unknown; version?: unknown };
          const frozenEntry = Object.freeze({
            itemId: observation.itemId,
            version: observation.version,
          });
          memo.observations.set(entry, frozenEntry);
          copy[index] = frozenEntry;
        }
      } else {
        copy[index] = entry;
      }
    }
  }
  const frozen = Object.freeze(copy);
  memo.observedVersions.set(value, frozen);
  return frozen;
}

function snapshotEvidence(
  value: unknown,
  memo: SnapshotMemo,
): ApprovalEvidence | undefined {
  if (value === null || typeof value !== "object") {
    return value as ApprovalEvidence | undefined;
  }
  const cached = memo.records.get(value);
  if (cached !== undefined) {
    return cached;
  }
  const record = value as Record<string, unknown>;
  const valid = record.valid;
  const scope = record.scope;
  const scopeId = record.scopeId;
  const setting = record.setting;
  const operations = snapshotOperations(record.operations, memo);
  const itemId = record.itemId;
  const approvedVersion = record.approvedVersion;
  const observedVersions = record.observedVersions;
  const frozen = Object.freeze({
    valid,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(approvedVersion !== undefined ? { approvedVersion } : {}),
    ...(observedVersions !== undefined
      ? { observedVersions: snapshotObservedVersions(observedVersions, memo) }
      : {}),
  }) as unknown as ApprovalEvidence;
  memo.records.set(value, frozen);
  return frozen;
}

function snapshotRecords(
  records: readonly (ApprovalEvidence | undefined)[],
): readonly (ApprovalEvidence | undefined)[] {
  const memo = createSnapshotMemo();
  const length = records.length;
  const copy = new Array<ApprovalEvidence | undefined>(length);
  for (let position = 0; position < length; position += 1) {
    if (Object.hasOwn(records, position)) {
      copy[position] = snapshotEvidence(records[position], memo);
    }
  }
  return Object.freeze(copy);
}

function classifyEvidenceSource(
  slotExists: boolean,
  coverage: ApprovalVersionCoverage | null,
): ApprovalWitnessVersionEvidenceSource {
  if (!slotExists || coverage === null) {
    return "missing-record";
  }
  const hasExplicit = coverage.explicitApprovalVersion !== null;
  const hasHistory = coverage.matchingHistoryVersions.length > 0;
  if (hasExplicit && hasHistory) {
    return "explicit-and-observed-history";
  }
  if (hasExplicit) {
    return "explicit-approval";
  }
  if (hasHistory) {
    return "observed-history";
  }
  return "absent-version-evidence";
}

function buildExplanationKey(
  evidenceSource: ApprovalWitnessVersionEvidenceSource,
  explicitApprovalVersion: string | null,
  matchingHistoryVersions: readonly string[],
  operationExplicitlyListed: boolean,
): string {
  return JSON.stringify([
    evidenceSource,
    explicitApprovalVersion,
    matchingHistoryVersions,
    operationExplicitlyListed,
  ]);
}

function uniqueInOrder<T>(values: readonly T[]): readonly T[] {
  const seen = new Set<T>();
  const result: T[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return Object.freeze(result);
}

/**
 * Join each witness position from `reviewApprovalMinimalEvidence` to
 * `explainApprovalVersionCoverage` for that independent record. Preserves the
 * distinction between explicit approval, observed history, and absent version
 * evidence, and flags outcome groups whose witnesses carry mixed explanations.
 * Never selects a record, combines permissions, or grants approval.
 */
export function discloseApprovalWitnessVersions(
  input: ApprovalMinimalEvidenceReviewInput,
): ApprovalWitnessVersionDisclosure {
  if (input === null || typeof input !== "object") {
    throw new TypeError(
      "Review facts and an array of approval records are required.",
    );
  }
  const rawFacts = input.facts;
  const rawRecords = input.records;
  if (
    rawFacts === null ||
    typeof rawFacts !== "object" ||
    !Array.isArray(rawRecords)
  ) {
    throw new TypeError(
      "Review facts and an array of approval records are required.",
    );
  }

  const baseFacts = buildBaseFacts(rawFacts);
  const records = snapshotRecords(rawRecords);
  const review = reviewApprovalMinimalEvidence({
    facts: baseFacts,
    records,
  });

  const witnesses: ApprovalWitnessVersionRecord[] = [];
  const witnessByPosition = new Map<number, ApprovalWitnessVersionRecord>();

  for (const evaluation of review.evaluations) {
    const position = evaluation.position;
    const slotExists = Object.hasOwn(records, position);
    const record = slotExists ? records[position] : undefined;
    const present = record !== undefined;

    const coverage = slotExists
      ? explainApprovalVersionCoverage({
          ...baseFacts,
          ...(present ? { evidence: record } : {}),
        } as ApprovalFacts)
      : null;

    const evidenceSource = classifyEvidenceSource(slotExists, coverage);
    const explicitApprovalVersion =
      coverage !== null ? coverage.explicitApprovalVersion : null;
    const matchingHistoryVersions =
      coverage !== null ? coverage.matchingHistoryVersions : emptyVersions;
    const operationExplicitlyListed =
      coverage !== null ? coverage.operationExplicitlyListed : false;
    const explanationKey = buildExplanationKey(
      evidenceSource,
      explicitApprovalVersion,
      matchingHistoryVersions,
      operationExplicitlyListed,
    );

    const witness: ApprovalWitnessVersionRecord = Object.freeze({
      position,
      present: evaluation.present,
      slotExists,
      decision: evaluation.decision,
      matchesNoEvidence: evaluation.matchesNoEvidence,
      soleWitnessForOutcome: evaluation.soleWitnessForOutcome,
      evidenceSource,
      coverage,
      explicitApprovalVersion,
      matchingHistoryVersions,
      operationExplicitlyListed,
      explanationKey,
    });

    witnesses.push(witness);
    witnessByPosition.set(position, witness);
  }

  const outcomeGroups: ApprovalWitnessVersionExplanationGroup[] = [];
  const mixedOutcomeGroups: ApprovalOutcome[] = [];

  for (const group of review.outcomeGroups) {
    const members = group.positions.map((pos) => witnessByPosition.get(pos)!);
    const evidenceSources = uniqueInOrder(
      members.map((member) => member.evidenceSource),
    );
    const explicitApprovalVersions = uniqueInOrder(
      members.flatMap((member) =>
        member.explicitApprovalVersion !== null
          ? [member.explicitApprovalVersion]
          : [],
      ),
    );
    const matchingHistoryVersions = uniqueInOrder(
      members.flatMap((member) => member.matchingHistoryVersions),
    );
    const explanationKeys = uniqueInOrder(
      members.map((member) => member.explanationKey),
    );
    const hasMixedExplanations = explanationKeys.length > 1;
    if (hasMixedExplanations) {
      mixedOutcomeGroups.push(group.outcome);
    }

    outcomeGroups.push(
      Object.freeze({
        outcome: group.outcome,
        positions: group.positions,
        witnessCount: group.witnessCount,
        soleWitnessPosition: group.soleWitnessPosition,
        matchesNoEvidence: group.matchesNoEvidence,
        evidenceSources,
        explicitApprovalVersions,
        matchingHistoryVersions,
        explanationKeys,
        distinctExplanationCount: explanationKeys.length,
        hasMixedExplanations,
      }),
    );
  }

  return Object.freeze({
    informationalOnly: true,
    grantsPermission: false,
    selectsWinningRecord: false,
    combinesPermissions: false,
    noEvidence: review.noEvidence,
    review,
    witnesses: Object.freeze(witnesses),
    outcomeGroups: Object.freeze(outcomeGroups),
    mixedOutcomeGroups: Object.freeze(mixedOutcomeGroups),
    hasMixedExplanations: mixedOutcomeGroups.length > 0,
    recordCount: review.recordCount,
  });
}

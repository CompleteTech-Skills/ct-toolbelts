import type {
  SourceListing,
  SourceScore,
} from "../../connectors/src/connector-contract.ts";
import {
  compareConnectorReplayFieldAssociations,
  type ComparableListingField,
  type FieldAssociationComparisonStatus,
  type FieldDifference,
} from "./connector-replay-field-associations.ts";
import {
  analyzeConnectorReplayPageReplacements,
  type ConnectorReplayPageReplacementAttempt,
  type ConnectorReplayPageReplacementReport,
} from "./connector-replay-page-replacements.ts";

export const TRACKED_EVIDENCE_FIELDS = [
  "provider",
  "categories",
  "tags",
  "scores",
] as const;

export type TrackedEvidenceField = (typeof TRACKED_EVIDENCE_FIELDS)[number];

export type EvidenceChangeKind =
  "unchanged" | "supplied" | "missing" | "changed";

export type ProviderEvidenceChange = {
  change: EvidenceChangeKind;
  before: string | null;
  after: string | null;
};

export type StringListEvidenceChange = {
  change: EvidenceChangeKind;
  before: string[];
  after: string[];
  removed: string[];
  added: string[];
};

export type ScoreListEvidenceChange = {
  change: EvidenceChangeKind;
  before: SourceScore[];
  after: SourceScore[];
  removed: SourceScore[];
  added: SourceScore[];
};

export type ReturnEvidenceChanges = {
  provider: ProviderEvidenceChange;
  categories: StringListEvidenceChange;
  tags: StringListEvidenceChange;
  scores: ScoreListEvidenceChange;
};

export type AmbiguousAddressEvidence =
  ConnectorReplayPageReplacementReport["groups"][number]["ambiguousAddresses"][number];

export type ReturnFieldChangeEntry = {
  source: string;
  listingUrl: string;
  status: "unchanged" | "changed" | "ambiguous";
  ambiguous: boolean;
  absentAttempts: number[];
  lastObserved: {
    attempt: number;
    position: number;
    listing: SourceListing;
  } | null;
  returnedAt: { attempt: number; position: number };
  reordered: boolean | null;
  pageOrderChanged: boolean | null;
  fieldAssociationStatus: FieldAssociationComparisonStatus | null;
  changedWhileAbsent: boolean | null;
  differingFields: ComparableListingField[] | null;
  differences: FieldDifference[] | null;
  missingEvidenceFields: TrackedEvidenceField[] | null;
  newlySuppliedEvidenceFields: TrackedEvidenceField[] | null;
  changedEvidenceFields: TrackedEvidenceField[] | null;
  evidence: ReturnEvidenceChanges | null;
  ambiguousAddress: AmbiguousAddressEvidence | null;
};

export type ReplayFieldChangesOnReturnGroup = {
  request: ConnectorReplayPageReplacementReport["groups"][number]["request"];
  failedAttempts: number[];
  returns: ReturnFieldChangeEntry[];
  ambiguousAddresses: AmbiguousAddressEvidence[];
};

export type ReplayFieldChangesOnReturnReport = {
  groups: ReplayFieldChangesOnReturnGroup[];
};

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAttempts(
  attempts: unknown,
): asserts attempts is readonly ConnectorReplayPageReplacementAttempt[] {
  if (!Array.isArray(attempts)) {
    throw new TypeError("attempts must be an array.");
  }
  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index];
    if (
      !isRecord(attempt) ||
      typeof attempt.source !== "string" ||
      !isRecord(attempt.input) ||
      typeof attempt.input.text !== "string" ||
      !isRecord(attempt.result) ||
      typeof attempt.result.ok !== "boolean"
    ) {
      throw new TypeError(
        `attempts[${index}] must include source, input.text, and result.`,
      );
    }
  }
}

function addressKey(source: string, listingUrl: string): string {
  return JSON.stringify([source, listingUrl]);
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalizeValue(value[key]);
      }
    }
    return sorted;
  }
  if (Object.is(value, -0)) {
    return 0;
  }
  return value;
}

function canonicalKey(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

function diffMultiset<T>(
  before: readonly T[],
  after: readonly T[],
): { removed: T[]; added: T[] } {
  const afterCounts = new Map<string, number>();
  for (const item of after) {
    const key = canonicalKey(item);
    afterCounts.set(key, (afterCounts.get(key) ?? 0) + 1);
  }

  const removed: T[] = [];
  for (const item of before) {
    const key = canonicalKey(item);
    const remaining = afterCounts.get(key) ?? 0;
    if (remaining > 0) {
      afterCounts.set(key, remaining - 1);
    } else {
      removed.push(structuredClone(item));
    }
  }

  const beforeCounts = new Map<string, number>();
  for (const item of before) {
    const key = canonicalKey(item);
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1);
  }

  const added: T[] = [];
  for (const item of after) {
    const key = canonicalKey(item);
    const remaining = beforeCounts.get(key) ?? 0;
    if (remaining > 0) {
      beforeCounts.set(key, remaining - 1);
    } else {
      added.push(structuredClone(item));
    }
  }

  return { removed, added };
}

function summarizeProviderChange(
  before: string | undefined,
  after: string | undefined,
): ProviderEvidenceChange {
  const beforeValue = before ?? null;
  const afterValue = after ?? null;
  let change: EvidenceChangeKind;
  if (beforeValue === afterValue) {
    change = "unchanged";
  } else if (beforeValue === null) {
    change = "supplied";
  } else if (afterValue === null) {
    change = "missing";
  } else {
    change = "changed";
  }
  return { change, before: beforeValue, after: afterValue };
}

function summarizeStringListChange(
  before: readonly string[] | undefined,
  after: readonly string[] | undefined,
): StringListEvidenceChange {
  const beforeList = before === undefined ? [] : [...before];
  const afterList = after === undefined ? [] : [...after];
  const { removed, added } = diffMultiset(beforeList, afterList);

  let change: EvidenceChangeKind;
  if (canonicalKey(beforeList) === canonicalKey(afterList)) {
    change = "unchanged";
  } else if (beforeList.length === 0 && afterList.length > 0) {
    change = "supplied";
  } else if (beforeList.length > 0 && afterList.length === 0) {
    change = "missing";
  } else {
    change = "changed";
  }

  return { change, before: beforeList, after: afterList, removed, added };
}

function summarizeScoreListChange(
  before: readonly SourceScore[],
  after: readonly SourceScore[],
): ScoreListEvidenceChange {
  const beforeList = structuredClone([...before]);
  const afterList = structuredClone([...after]);
  const { removed, added } = diffMultiset(beforeList, afterList);

  let change: EvidenceChangeKind;
  if (canonicalKey(beforeList) === canonicalKey(afterList)) {
    change = "unchanged";
  } else if (beforeList.length === 0 && afterList.length > 0) {
    change = "supplied";
  } else if (beforeList.length > 0 && afterList.length === 0) {
    change = "missing";
  } else {
    change = "changed";
  }

  return { change, before: beforeList, after: afterList, removed, added };
}

function summarizeEvidenceChanges(
  before: SourceListing,
  after: SourceListing,
): {
  evidence: ReturnEvidenceChanges;
  missingEvidenceFields: TrackedEvidenceField[];
  newlySuppliedEvidenceFields: TrackedEvidenceField[];
  changedEvidenceFields: TrackedEvidenceField[];
} {
  const evidence: ReturnEvidenceChanges = {
    provider: summarizeProviderChange(before.provider, after.provider),
    categories: summarizeStringListChange(before.categories, after.categories),
    tags: summarizeStringListChange(before.tags, after.tags),
    scores: summarizeScoreListChange(before.scores, after.scores),
  };

  const missingEvidenceFields: TrackedEvidenceField[] = [];
  const newlySuppliedEvidenceFields: TrackedEvidenceField[] = [];
  const changedEvidenceFields: TrackedEvidenceField[] = [];

  for (const field of TRACKED_EVIDENCE_FIELDS) {
    const change = evidence[field].change;
    if (change !== "unchanged") {
      changedEvidenceFields.push(field);
    }
    if (change === "missing") {
      missingEvidenceFields.push(field);
    } else if (change === "supplied") {
      newlySuppliedEvidenceFields.push(field);
    }
  }

  return {
    evidence,
    missingEvidenceFields,
    newlySuppliedEvidenceFields,
    changedEvidenceFields,
  };
}

/**
 * Join page replacement results to field association comparisons for the same
 * source and request group, explaining metadata changes between the last
 * uniquely observed listing before a successful disappearance and its return.
 */
export function explainConnectorReplayFieldChangesOnReturn(
  attempts: readonly ConnectorReplayPageReplacementAttempt[],
): ReplayFieldChangesOnReturnReport {
  assertAttempts(attempts);

  const replacementReport = analyzeConnectorReplayPageReplacements(attempts);
  const groups: ReplayFieldChangesOnReturnGroup[] = [];

  for (const group of replacementReport.groups) {
    const ambiguousByKey = new Map<string, AmbiguousAddressEvidence>();
    for (const entry of group.ambiguousAddresses) {
      ambiguousByKey.set(
        addressKey(entry.source, entry.listingUrl),
        structuredClone(entry),
      );
    }

    const returns: ReturnFieldChangeEntry[] = [];
    for (const item of group.returns) {
      const id = addressKey(item.source, item.listingUrl);
      const ambiguousAddress = ambiguousByKey.get(id) ?? null;

      if (item.ambiguous || item.lastObserved === null) {
        returns.push({
          source: item.source,
          listingUrl: item.listingUrl,
          status: "ambiguous",
          ambiguous: true,
          absentAttempts: [...item.absentAttempts],
          lastObserved: null,
          returnedAt: { ...item.returnedAt },
          reordered: null,
          pageOrderChanged: null,
          fieldAssociationStatus: null,
          changedWhileAbsent: null,
          differingFields: null,
          differences: null,
          missingEvidenceFields: null,
          newlySuppliedEvidenceFields: null,
          changedEvidenceFields: null,
          evidence: null,
          ambiguousAddress:
            ambiguousAddress === null
              ? null
              : structuredClone(ambiguousAddress),
        });
        continue;
      }

      const baselineResult = attempts[item.lastObserved.attempt - 1].result;
      const returnedResult = attempts[item.returnedAt.attempt - 1].result;
      const association = compareConnectorReplayFieldAssociations(
        baselineResult,
        returnedResult,
      );

      if (!association.comparable || !returnedResult.ok) {
        returns.push({
          source: item.source,
          listingUrl: item.listingUrl,
          status: "ambiguous",
          ambiguous: true,
          absentAttempts: [...item.absentAttempts],
          lastObserved: structuredClone(item.lastObserved),
          returnedAt: { ...item.returnedAt },
          reordered: null,
          pageOrderChanged: null,
          fieldAssociationStatus: association.status,
          changedWhileAbsent: null,
          differingFields: null,
          differences: null,
          missingEvidenceFields: null,
          newlySuppliedEvidenceFields: null,
          changedEvidenceFields: null,
          evidence: null,
          ambiguousAddress:
            ambiguousAddress === null
              ? null
              : structuredClone(ambiguousAddress),
        });
        continue;
      }

      const associationGroup = association.groups.find(
        (candidate) =>
          candidate.source === item.source &&
          candidate.listingUrl === item.listingUrl,
      );
      const returnedListing =
        returnedResult.results[item.returnedAt.position - 1];

      if (
        associationGroup === undefined ||
        associationGroup.ambiguous ||
        returnedListing === undefined
      ) {
        returns.push({
          source: item.source,
          listingUrl: item.listingUrl,
          status: "ambiguous",
          ambiguous: true,
          absentAttempts: [...item.absentAttempts],
          lastObserved: structuredClone(item.lastObserved),
          returnedAt: { ...item.returnedAt },
          reordered: null,
          pageOrderChanged: association.orderChanged,
          fieldAssociationStatus: association.status,
          changedWhileAbsent: null,
          differingFields: null,
          differences: null,
          missingEvidenceFields: null,
          newlySuppliedEvidenceFields: null,
          changedEvidenceFields: null,
          evidence: null,
          ambiguousAddress:
            ambiguousAddress === null
              ? null
              : structuredClone(ambiguousAddress),
        });
        continue;
      }

      const differences = associationGroup.mismatch?.differences ?? [];
      const differingFields = [...associationGroup.differingFields];
      const {
        evidence,
        missingEvidenceFields,
        newlySuppliedEvidenceFields,
        changedEvidenceFields,
      } = summarizeEvidenceChanges(item.lastObserved.listing, returnedListing);

      returns.push({
        source: item.source,
        listingUrl: item.listingUrl,
        status: differences.length > 0 ? "changed" : "unchanged",
        ambiguous: false,
        absentAttempts: [...item.absentAttempts],
        lastObserved: structuredClone(item.lastObserved),
        returnedAt: { ...item.returnedAt },
        reordered: item.lastObserved.position !== item.returnedAt.position,
        pageOrderChanged: association.orderChanged,
        fieldAssociationStatus: association.status,
        changedWhileAbsent: differences.length > 0,
        differingFields,
        differences: structuredClone(differences),
        missingEvidenceFields,
        newlySuppliedEvidenceFields,
        changedEvidenceFields,
        evidence,
        ambiguousAddress:
          ambiguousAddress === null ? null : structuredClone(ambiguousAddress),
      });
    }

    groups.push({
      request: { ...group.request },
      failedAttempts: [...group.failedAttempts],
      returns,
      ambiguousAddresses: structuredClone(group.ambiguousAddresses),
    });
  }

  return { groups };
}

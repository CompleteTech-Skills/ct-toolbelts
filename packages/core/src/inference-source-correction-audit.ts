import type { IndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export const AUDIT_FIELDS = ["category", "tasks", "useCases"] as const;
export type AuditField = (typeof AUDIT_FIELDS)[number];

export type SnapshotPair = {
  before: IndexEntry;
  after: IndexEntry;
};

export type OutcomeBucket = {
  count: number;
  listingIds: string[];
};

export type FieldAuditReport = {
  agreements: OutcomeBucket;
  disagreements: OutcomeBucket;
  abstentions: OutcomeBucket;
  lackingEvidence: OutcomeBucket;
  previouslyStated: OutcomeBucket;
};

export type ExcludedIdentityChange = {
  beforeId: string;
  afterId: string;
  reason: "identity-changed";
};

export type InferenceSourceCorrectionAuditReport = {
  pairedListings: number;
  evaluatedListings: number;
  excludedIdentityChanges: ExcludedIdentityChange[];
  fields: Record<AuditField, FieldAuditReport>;
  validationBasis: "supplied-snapshot-pairs-only";
};

function emptyBucket(): OutcomeBucket {
  return { count: 0, listingIds: [] };
}

function emptyFieldReport(): FieldAuditReport {
  return {
    agreements: emptyBucket(),
    disagreements: emptyBucket(),
    abstentions: emptyBucket(),
    lackingEvidence: emptyBucket(),
    previouslyStated: emptyBucket(),
  };
}

function record(bucket: OutcomeBucket, listingId: string): void {
  bucket.count += 1;
  bucket.listingIds.push(listingId);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function sameValue(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    const left = actual.map(canonical).sort();
    const right = expected.map(canonical).sort();
    return left.every((value, index) => value === right[index]);
  }
  return actual === expected;
}

/**
 * Compare existing rule-based inference run on earlier snapshots against
 * explicitly stated values supplied in later snapshots of the same listings.
 *
 * This offline evaluation helper reports agreements, disagreements, abstentions,
 * fields lacking later stated evidence, and previously stated fields separately.
 * It does not alter inference rules or claim human validation.
 */
export function auditInferenceSourceCorrections(
  pairs: readonly SnapshotPair[],
): InferenceSourceCorrectionAuditReport {
  const excludedIdentityChanges: ExcludedIdentityChange[] = [];
  const fields: Record<AuditField, FieldAuditReport> = {
    category: emptyFieldReport(),
    tasks: emptyFieldReport(),
    useCases: emptyFieldReport(),
  };

  let evaluatedListings = 0;

  for (const pair of pairs) {
    if (pair.before.id !== pair.after.id) {
      excludedIdentityChanges.push({
        beforeId: pair.before.id,
        afterId: pair.after.id,
        reason: "identity-changed",
      });
      continue;
    }

    evaluatedListings += 1;
    const listingId = pair.before.id;
    const inferred = inferFields(structuredClone(pair.before));

    for (const field of AUDIT_FIELDS) {
      const report = fields[field];

      if (pair.before[field]?.origin === "stated") {
        record(report.previouslyStated, listingId);
        continue;
      }

      const later = pair.after[field];
      if (!later || later.origin !== "stated") {
        record(report.lackingEvidence, listingId);
        continue;
      }

      const prediction = inferred[field];
      if (!prediction || prediction.origin !== "worked-out") {
        record(report.abstentions, listingId);
        continue;
      }

      if (sameValue(prediction.value, later.value)) {
        record(report.agreements, listingId);
      } else {
        record(report.disagreements, listingId);
      }
    }
  }

  return {
    pairedListings: pairs.length,
    evaluatedListings,
    excludedIdentityChanges,
    fields,
    validationBasis: "supplied-snapshot-pairs-only",
  };
}

/** Read-only comparison of caller-supplied download and load approval facts. */

import {
  decideApproval,
  type ApprovalEvidence,
  type ApprovalDecision,
  type ApprovalFacts,
} from "./approval-decisions.ts";

export interface ApprovalStageItem {
  readonly kind: "skill" | "tool";
  /** Skills use their stable item id; tools use the exact server/name id. */
  readonly itemId: string;
  readonly version: string;
  readonly facts: ApprovalFacts;
  /** Decision previously shown by this stage, checked against the direct rule. */
  readonly decision: ApprovalDecision;
}

export interface ApprovalStageLists {
  readonly download: readonly ApprovalStageItem[];
  readonly load: readonly ApprovalStageItem[];
}

export type DownloadCoverage =
  "explicit-operation" | "never-ask-download-inclusion" | "not-covered";

export interface ApprovalStageComparisonRow {
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly version: string;
  readonly download: ApprovalDecision | null;
  readonly load: ApprovalDecision | null;
  readonly downloadCoverage: DownloadCoverage | null;
  readonly requiresHumanReviewAtLoad: boolean;
  readonly downloadDecisionMatchesRule: boolean | null;
  readonly loadDecisionMatchesRule: boolean | null;
  readonly match: "paired" | "download-only" | "load-only";
}

function key(item: ApprovalStageItem): string {
  return JSON.stringify([item.kind, item.itemId, item.version]);
}

function matchesDecision(
  actual: ApprovalDecision,
  expected: ApprovalDecision,
): boolean {
  return (
    actual.outcome === expected.outcome &&
    actual.reason === expected.reason &&
    actual.requiresHumanApproval === expected.requiresHumanApproval
  );
}

function directDecision(item: ApprovalStageItem): ApprovalDecision {
  return decideApproval(item.facts);
}

const approvalOperations = ["search", "download", "load", "unload"] as const;
const approvalScopes = [
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
] as const;
const approvalSettings = [
  "one-time",
  "one-time-plus-updates",
  "never-ask",
] as const;

function everyPresent<T>(
  values: readonly T[],
  predicate: (value: T) => boolean,
): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.hasOwn(values, index) || !predicate(values[index]!))
      return false;
  }
  return true;
}

function evidenceMatches(
  facts: ApprovalFacts,
  evidence: ApprovalEvidence | undefined,
): boolean {
  if (!evidence) return false;
  const scopeGrant = facts.setting === "never-ask";
  return (
    evidence.valid === true &&
    approvalScopes.includes(evidence.scope) &&
    approvalSettings.includes(evidence.setting) &&
    evidence.scope === facts.scope &&
    evidence.scopeId === facts.scopeId &&
    evidence.setting === facts.setting &&
    Array.isArray(evidence.operations) &&
    everyPresent(evidence.operations, (operation) =>
      approvalOperations.includes(operation),
    ) &&
    (evidence.operations.includes(facts.operation) ||
      (scopeGrant &&
        facts.operation === "download" &&
        evidence.operations.includes("load"))) &&
    (facts.operation === "search" ||
      scopeGrant ||
      evidence.itemId === facts.itemId)
  );
}

function coverage(facts: ApprovalFacts): DownloadCoverage {
  const evidence = facts.evidence;
  if (facts.operation !== "download" || !evidenceMatches(facts, evidence))
    return "not-covered";
  if (evidence?.operations.includes("download")) return "explicit-operation";
  if (
    evidence?.setting === "never-ask" &&
    evidence.operations.includes("load")
  ) {
    return "never-ask-download-inclusion";
  }
  return "not-covered";
}

function buckets(
  items: readonly ApprovalStageItem[],
): Map<string, ApprovalStageItem[]> {
  const result = new Map<string, ApprovalStageItem[]>();
  for (const item of items) {
    const itemKey = key(item);
    const bucket = result.get(itemKey);
    if (bucket) bucket.push(item);
    else result.set(itemKey, [item]);
  }
  return result;
}

function validateStageItems(
  items: readonly ApprovalStageItem[],
  operation: "download" | "load",
): void {
  for (const item of items) {
    if (item.facts.operation !== operation) {
      throw new TypeError(
        `${operation} stage facts must use the ${operation} operation`,
      );
    }
    if (item.facts.itemId !== item.itemId) {
      throw new TypeError("facts item ID must match the stage item ID");
    }
    if (item.facts.currentVersion !== item.version) {
      throw new TypeError("facts current version must match the stage version");
    }
  }
}

/**
 * Compare two independent decision lists using only their supplied facts.
 * Matching requires the same item kind, identity, and version. No evidence is
 * copied between operations and no I/O or approval state is changed.
 */
export function compareApprovalDownloadLoadStages(
  lists: ApprovalStageLists,
): readonly ApprovalStageComparisonRow[] {
  validateStageItems(lists.download, "download");
  validateStageItems(lists.load, "load");
  const downloads = buckets(lists.download);
  const loads = buckets(lists.load);
  const orderedKeys = [
    ...downloads.keys(),
    ...[...loads.keys()].filter((itemKey) => !downloads.has(itemKey)),
  ];
  const rows: ApprovalStageComparisonRow[] = [];

  for (const itemKey of orderedKeys) {
    const downloadBucket = downloads.get(itemKey) ?? [];
    const loadBucket = loads.get(itemKey) ?? [];
    const count = Math.max(downloadBucket.length, loadBucket.length);
    for (let index = 0; index < count; index += 1) {
      const download = downloadBucket[index];
      const load = loadBucket[index];
      const item = download ?? load!;
      const downloadRule = download ? directDecision(download) : null;
      const loadRule = load ? directDecision(load) : null;
      rows.push(
        Object.freeze({
          kind: item.kind,
          itemId: item.itemId,
          version: item.version,
          download: downloadRule,
          load: loadRule,
          downloadCoverage: download ? coverage(download.facts) : null,
          requiresHumanReviewAtLoad: loadRule?.requiresHumanApproval ?? false,
          downloadDecisionMatchesRule:
            download && downloadRule
              ? matchesDecision(download.decision, downloadRule)
              : null,
          loadDecisionMatchesRule:
            load && loadRule ? matchesDecision(load.decision, loadRule) : null,
          match:
            download && load
              ? "paired"
              : download
                ? "download-only"
                : "load-only",
        }),
      );
    }
  }
  return Object.freeze(rows);
}

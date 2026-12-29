/** Pure approval decision rules. This module reports decisions; it performs no actions. */

export type ApprovalOperation = "search" | "download" | "load" | "unload";
export type ApprovalScope = "skill" | "belt" | "provider" | "source" | "organization";
export type ApprovalSetting = "one-time" | "one-time-plus-updates" | "never-ask";
export type ScanEvidence = "passed" | "failed" | "missing" | "ambiguous" | "invalid";

export interface ApprovalEvidence {
  readonly valid: boolean;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly operations: readonly ApprovalOperation[];
  readonly approvedVersion?: string;
}

export interface ApprovalFacts {
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly itemId: string;
  readonly currentVersion: string;
  readonly isNewItem: boolean;
  readonly scan: ScanEvidence;
  readonly tableRowDisclosed: boolean;
  readonly evidence?: ApprovalEvidence;
}

export type ApprovalOutcome = "allowed" | "approval-required" | "soft-warning" | "paused" | "unverified";

export interface ApprovalDecision {
  readonly outcome: ApprovalOutcome;
  readonly reason: string;
  readonly tableCoverage: "verified" | "unverified";
  readonly requiresHumanApproval: boolean;
}

const settings: readonly ApprovalSetting[] = ["one-time", "one-time-plus-updates", "never-ask"];
const scopes: readonly ApprovalScope[] = ["skill", "belt", "provider", "source", "organization"];
const operations: readonly ApprovalOperation[] = ["search", "download", "load", "unload"];

function decision(
  outcome: ApprovalOutcome,
  reason: string,
  tableCoverage: ApprovalDecision["tableCoverage"],
): ApprovalDecision {
  return Object.freeze({ outcome, reason, tableCoverage, requiresHumanApproval: outcome === "approval-required" || outcome === "paused" || outcome === "unverified" });
}

/** Evaluate supplied immutable facts without changing or persisting them. */
export function decideApproval(facts: ApprovalFacts): ApprovalDecision {
  const coverage = facts.tableRowDisclosed ? "verified" : "unverified";
  if (!facts.tableRowDisclosed) {
    return decision("unverified", "The applicable approval table row is undisclosed.", coverage);
  }
  if (!operations.includes(facts.operation) || !scopes.includes(facts.scope) || !settings.includes(facts.setting)) {
    return decision("unverified", "The operation, scope, or setting is invalid or ambiguous.", coverage);
  }

  // Search and unload are distinct from acquiring or loading an item.
  if (facts.operation === "search") return decision("allowed", "Searching does not grant download or load approval.", coverage);
  if (facts.operation === "unload") return decision("allowed", "Unloading does not require approval.", coverage);

  if (facts.scan === "failed") return decision("paused", "The security scan failed; the item is paused.", coverage);
  if (facts.scan !== "passed") return decision("unverified", "Scan evidence is missing, ambiguous, or invalid.", coverage);

  const evidence = facts.evidence;
  const evidenceMatches = evidence?.valid === true
    && scopes.includes(evidence.scope)
    && settings.includes(evidence.setting)
    && evidence.scope === facts.scope
    && evidence.scopeId === facts.scopeId
    && evidence.setting === facts.setting
    && evidence.operations.includes(facts.operation);

  if (!evidenceMatches) {
    return decision("approval-required", "No valid approval evidence matches this operation and scope.", coverage);
  }

  if (facts.setting === "never-ask") {
    if (facts.scope === "skill") {
      return decision("unverified", "Never ask is not an available setting for an individual skill.", coverage);
    }
    return decision("allowed", "The matching scope approval covers existing and new items, including downloads.", coverage);
  }

  if (facts.isNewItem) {
    return decision("approval-required", "A new item needs approval under this setting.", coverage);
  }

  const sameVersion = evidence.approvedVersion !== undefined
    && evidence.approvedVersion === facts.currentVersion;
  if (sameVersion) return decision("allowed", "The exact approved version matches.", coverage);

  if (facts.setting === "one-time-plus-updates") {
    return decision("soft-warning", "The approved item changed; updates remain covered with a soft warning.", coverage);
  }
  return decision("approval-required", "This version differs from the exact approved version.", coverage);
}

/** Pure approval decision rules. This module reports decisions; it performs no actions. */

export type ApprovalOperation = "search" | "download" | "load" | "unload";
export type ApprovalScope =
  "skill" | "belt" | "provider" | "source" | "organization";
export type ApprovalSetting =
  "one-time" | "one-time-plus-updates" | "never-ask";
export type ScanEvidence =
  "passed" | "failed" | "disabled" | "missing" | "ambiguous" | "invalid";

export interface ApprovalEvidence {
  readonly valid: boolean;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly operations: readonly ApprovalOperation[];
  readonly itemId?: string;
  readonly approvedVersion?: string;
  // Versions observed for items admitted by a never-ask scope grant.
  readonly observedVersions?: readonly {
    readonly itemId: string;
    readonly version: string;
  }[];
}

interface CommonApprovalFacts {
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly tableRowDisclosed: boolean;
  readonly evidence?: ApprovalEvidence;
}

export type ApprovalFacts = CommonApprovalFacts &
  (
    | {
        readonly operation: "search";
        readonly itemId?: string;
        readonly currentVersion?: string;
        readonly isNewItem?: boolean;
        readonly scan?: ScanEvidence;
      }
    | {
        readonly operation: Exclude<ApprovalOperation, "search">;
        readonly itemId: string;
        readonly currentVersion: string;
        readonly isNewItem: boolean;
        readonly scan: ScanEvidence;
      }
  );

export type ApprovalOutcome =
  "allowed" | "approval-required" | "soft-warning" | "paused" | "unverified";

export interface ApprovalDecision {
  readonly outcome: ApprovalOutcome;
  readonly reason: string;
  readonly tableCoverage: "verified" | "unverified";
  readonly requiresHumanApproval: boolean;
}

const settings: readonly ApprovalSetting[] = [
  "one-time",
  "one-time-plus-updates",
  "never-ask",
];
const scopes: readonly ApprovalScope[] = [
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
];
const operations: readonly ApprovalOperation[] = [
  "search",
  "download",
  "load",
  "unload",
];

function decision(
  outcome: ApprovalOutcome,
  reason: string,
  tableCoverage: ApprovalDecision["tableCoverage"],
): ApprovalDecision {
  return Object.freeze({
    outcome,
    reason,
    tableCoverage,
    requiresHumanApproval:
      outcome === "approval-required" ||
      outcome === "paused" ||
      outcome === "unverified",
  });
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Evaluate supplied immutable facts without changing or persisting them. */
export function decideApproval(facts: ApprovalFacts): ApprovalDecision {
  const coverage = facts.tableRowDisclosed === true ? "verified" : "unverified";
  const versioned =
    facts.operation === "download" || facts.operation === "load";
  if (versioned && facts.scan === "failed") {
    return decision(
      "paused",
      "The security scan failed; the item is paused.",
      coverage,
    );
  }
  if (coverage === "unverified") {
    return decision(
      "unverified",
      "The applicable approval table row is undisclosed.",
      coverage,
    );
  }
  if (
    !operations.includes(facts.operation) ||
    !scopes.includes(facts.scope) ||
    !settings.includes(facts.setting)
  ) {
    return decision(
      "unverified",
      "The operation, scope, or setting is invalid or ambiguous.",
      coverage,
    );
  }

  if (
    !nonblank(facts.scopeId) ||
    (facts.operation !== "search" &&
      (!nonblank(facts.itemId) ||
        (facts.scope === "skill" && facts.itemId !== facts.scopeId)))
  ) {
    return decision(
      "unverified",
      "The scope or item identity is missing or inconsistent.",
      coverage,
    );
  }

  // Retrieval supplies the files for the local scan. A missing result is
  // expected before retrieval; a chosen scanner failing to run is a failure.
  const beforeScan = facts.operation === "download" && facts.scan === "missing";
  if (
    versioned &&
    !beforeScan &&
    facts.scan !== "passed" &&
    facts.scan !== "disabled"
  )
    return decision(
      "unverified",
      "Scan evidence is missing, ambiguous, or invalid.",
      coverage,
    );

  if (facts.scope === "skill" && facts.setting === "never-ask") {
    return decision(
      "unverified",
      "Never ask is not an available setting for an individual skill.",
      coverage,
    );
  }
  if (facts.operation !== "search" && typeof facts.isNewItem !== "boolean") {
    return decision(
      "unverified",
      "The item status is missing or invalid.",
      coverage,
    );
  }

  // Never-ask grants cover the scope; versions remain tied to each item.
  const scopeGrant = facts.setting === "never-ask";
  const evidence = facts.evidence;
  const evidenceMatches =
    evidence?.valid === true &&
    scopes.includes(evidence.scope) &&
    settings.includes(evidence.setting) &&
    evidence.scope === facts.scope &&
    evidence.scopeId === facts.scopeId &&
    evidence.setting === facts.setting &&
    Array.isArray(evidence.operations) &&
    evidence.operations.every((operation) => operations.includes(operation)) &&
    (evidence.operations.includes(facts.operation) ||
      (scopeGrant &&
        facts.operation === "download" &&
        evidence.operations.includes("load"))) &&
    (facts.operation === "search" ||
      scopeGrant ||
      evidence.itemId === facts.itemId);

  if (!evidenceMatches) {
    return decision(
      "approval-required",
      "No valid approval evidence matches this operation and scope.",
      coverage,
    );
  }

  if (!versioned) {
    return decision(
      "allowed",
      `The approval covers this ${facts.operation} operation.`,
      coverage,
    );
  }

  if (!nonblank(facts.currentVersion)) {
    return decision(
      "unverified",
      "The current version is missing or blank.",
      coverage,
    );
  }

  // A disabled scanner requires explicit approval of this exact item/version.
  if (facts.scan === "disabled") {
    if (
      evidence.itemId === facts.itemId &&
      nonblank(evidence.approvedVersion) &&
      evidence.approvedVersion === facts.currentVersion &&
      evidence.operations.includes(facts.operation)
    ) {
      return decision(
        "allowed",
        "The unscanned version was explicitly approved.",
        coverage,
      );
    }
    return decision(
      "approval-required",
      "This unscanned version needs explicit approval.",
      coverage,
    );
  }

  if (facts.isNewItem) {
    if (scopeGrant) {
      return decision(
        "allowed",
        "The matching scope approval covers this new item.",
        coverage,
      );
    }
    if (
      evidence.itemId === facts.itemId &&
      nonblank(evidence.approvedVersion) &&
      evidence.approvedVersion === facts.currentVersion &&
      evidence.operations.includes(facts.operation)
    ) {
      return decision(
        "allowed",
        "The new item and exact version were explicitly approved.",
        coverage,
      );
    }
    return decision(
      "approval-required",
      "A new item needs approval under this setting.",
      coverage,
    );
  }

  let approvedVersion =
    evidence.itemId === facts.itemId ? evidence.approvedVersion : undefined;
  if (scopeGrant && evidence.observedVersions !== undefined) {
    if (
      !Array.isArray(evidence.observedVersions) ||
      !evidence.observedVersions.every(
        (entry) => entry && nonblank(entry.itemId) && nonblank(entry.version),
      )
    ) {
      return decision(
        "unverified",
        "Observed item versions are invalid.",
        coverage,
      );
    }
    const matches = evidence.observedVersions.filter(
      (entry) => entry.itemId === facts.itemId,
    );
    if (matches.length > 1)
      return decision(
        "unverified",
        "Observed item versions are ambiguous.",
        coverage,
      );
    if (matches.length === 1) approvedVersion = matches[0].version;
  }
  if (!nonblank(approvedVersion)) {
    return decision(
      "unverified",
      "The current or approved version is missing or blank.",
      coverage,
    );
  }
  const sameVersion = approvedVersion === facts.currentVersion;
  if (sameVersion)
    return decision("allowed", "The exact approved version matches.", coverage);

  if (
    facts.setting === "one-time-plus-updates" ||
    facts.setting === "never-ask"
  ) {
    return decision(
      "soft-warning",
      "The approved item changed; updates remain covered with a soft warning.",
      coverage,
    );
  }
  return decision(
    "approval-required",
    "This version differs from the exact approved version.",
    coverage,
  );
}

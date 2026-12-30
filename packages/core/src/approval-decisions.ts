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

function decision(outcome: ApprovalOutcome, reason: string): ApprovalDecision {
  return Object.freeze({
    outcome,
    reason,
    requiresHumanApproval:
      outcome === "approval-required" ||
      outcome === "paused" ||
      outcome === "unverified",
  });
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validOperations(
  value: unknown,
): value is readonly ApprovalOperation[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || !operations.includes(value[index])) {
      return false;
    }
  }
  return true;
}

/** Evaluate supplied immutable facts without changing or persisting them. */
export function decideApproval(facts: ApprovalFacts): ApprovalDecision;
/** @deprecated The legacy disclosure field is ignored; omit it in new callers. */
export function decideApproval(
  facts: ApprovalFacts & { readonly tableRowDisclosed: boolean },
): ApprovalDecision;
export function decideApproval(facts: ApprovalFacts): ApprovalDecision {
  const versioned =
    facts.operation === "download" || facts.operation === "load";
  if (versioned && facts.scan === "failed") {
    return decision("paused", "The security scan failed; the item is paused.");
  }
  if (
    !operations.includes(facts.operation) ||
    !scopes.includes(facts.scope) ||
    !settings.includes(facts.setting)
  ) {
    return decision(
      "unverified",
      "The operation, scope, or setting is invalid or ambiguous.",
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
    );

  if (facts.scope === "skill" && facts.setting === "never-ask") {
    return decision(
      "unverified",
      "Never ask is not an available setting for an individual skill.",
    );
  }
  if (facts.operation !== "search" && typeof facts.isNewItem !== "boolean") {
    return decision("unverified", "The item status is missing or invalid.");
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
    validOperations(evidence.operations) &&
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
    );
  }

  if (!versioned) {
    return decision(
      "allowed",
      `The approval covers this ${facts.operation} operation.`,
    );
  }

  if (!nonblank(facts.currentVersion)) {
    return decision("unverified", "The current version is missing or blank.");
  }

  let observedVersion: string | undefined;
  if (scopeGrant && evidence.observedVersions !== undefined) {
    if (!Array.isArray(evidence.observedVersions)) {
      return decision("unverified", "Observed item versions are invalid.");
    }
    let matches = 0;
    for (let index = 0; index < evidence.observedVersions.length; index += 1) {
      const entry = evidence.observedVersions[index];
      if (
        !entry ||
        typeof entry !== "object" ||
        !nonblank(entry.itemId) ||
        !nonblank(entry.version)
      ) {
        return decision("unverified", "Observed item versions are invalid.");
      }
      if (entry.itemId === facts.itemId) {
        matches += 1;
        observedVersion = entry.version;
      }
    }
    if (matches > 1) {
      return decision("unverified", "Observed item versions are ambiguous.");
    }
    if (facts.isNewItem && observedVersion !== undefined) {
      return decision(
        "unverified",
        "The item cannot be new because it is already present in observed versions.",
      );
    }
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
      );
    }
    return decision(
      "approval-required",
      "This unscanned version needs explicit approval.",
    );
  }

  if (facts.isNewItem) {
    if (scopeGrant) {
      return decision(
        "allowed",
        "The matching scope approval covers this new item.",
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
      );
    }
    return decision(
      "approval-required",
      "A new item needs approval under this setting.",
    );
  }

  let approvedVersion =
    evidence.itemId === facts.itemId ? evidence.approvedVersion : undefined;
  if (observedVersion !== undefined) approvedVersion = observedVersion;
  if (!nonblank(approvedVersion)) {
    return decision(
      "unverified",
      "The current or approved version is missing or blank.",
    );
  }
  const sameVersion = approvedVersion === facts.currentVersion;
  if (sameVersion)
    return decision("allowed", "The exact approved version matches.");

  if (
    facts.setting === "one-time-plus-updates" ||
    facts.setting === "never-ask"
  ) {
    return decision(
      "soft-warning",
      "The approved item changed; updates remain covered with a soft warning.",
    );
  }
  return decision(
    "approval-required",
    "This version differs from the exact approved version.",
  );
}

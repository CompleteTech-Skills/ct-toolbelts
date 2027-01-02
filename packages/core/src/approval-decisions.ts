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

function everyPresent<T>(
  values: readonly T[],
  predicate: (value: T) => boolean,
): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.hasOwn(values, index) || !predicate(values[index]!)) {
      return false;
    }
  }
  return true;
}

export type ObservedVersionLookup =
  | { readonly status: "absent" }
  | { readonly status: "invalid" }
  | {
      readonly status: "valid";
      readonly versions: ReadonlyMap<string, string>;
      readonly ambiguous: ReadonlySet<string>;
    };

const ABSENT_OBSERVED_VERSIONS: ObservedVersionLookup = Object.freeze({
  status: "absent",
});
const INVALID_OBSERVED_VERSIONS: ObservedVersionLookup = Object.freeze({
  status: "invalid",
});

function indexObservedVersions(
  observedVersions: unknown,
): ObservedVersionLookup {
  if (observedVersions === undefined) {
    return ABSENT_OBSERVED_VERSIONS;
  }
  if (!Array.isArray(observedVersions)) {
    return INVALID_OBSERVED_VERSIONS;
  }
  const versions = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (let index = 0; index < observedVersions.length; index += 1) {
    if (!Object.hasOwn(observedVersions, index)) {
      return INVALID_OBSERVED_VERSIONS;
    }
    const entry = observedVersions[index] as {
      itemId?: unknown;
      version?: unknown;
    } | null;
    if (!entry) {
      return INVALID_OBSERVED_VERSIONS;
    }
    const itemId = entry.itemId;
    const version = entry.version;
    if (!nonblank(itemId) || !nonblank(version)) {
      return INVALID_OBSERVED_VERSIONS;
    }
    if (versions.has(itemId)) {
      ambiguous.add(itemId);
    } else {
      versions.set(itemId, version);
    }
  }
  return { status: "valid", versions, ambiguous };
}

/** Build a lazy, call-scoped observed-version lookup cache keyed by evidence object. */
export function createObservedVersionLookup(): (
  evidence: ApprovalEvidence,
) => ObservedVersionLookup {
  const cache = new Map<ApprovalEvidence, ObservedVersionLookup>();
  return (evidence) => {
    const cached = cache.get(evidence);
    if (cached !== undefined) return cached;
    const computed = indexObservedVersions(evidence.observedVersions);
    cache.set(evidence, computed);
    return computed;
  };
}

function defaultLookupObservedVersions(
  evidence: ApprovalEvidence,
): ObservedVersionLookup {
  return indexObservedVersions(evidence.observedVersions);
}

/** Evaluate supplied immutable facts without changing or persisting them. */
export function decideApproval(facts: ApprovalFacts): ApprovalDecision {
  return decideApprovalWithObservedVersions(
    facts,
    defaultLookupObservedVersions,
  );
}

/**
 * Evaluate supplied immutable facts using a caller-scoped observed-version lookup.
 * Callers must not reuse the lookup across separate comparisons.
 */
export function decideApprovalWithObservedVersions(
  facts: ApprovalFacts,
  lookupObservedVersions: (evidence: ApprovalEvidence) => ObservedVersionLookup,
): ApprovalDecision {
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
    Array.isArray(evidence.operations) &&
    everyPresent(evidence.operations, (operation) =>
      operations.includes(operation),
    ) &&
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
  if (scopeGrant) {
    const lookup = lookupObservedVersions(evidence);
    if (lookup.status === "invalid") {
      return decision("unverified", "Observed item versions are invalid.");
    }
    if (lookup.status === "valid") {
      if (lookup.ambiguous.has(facts.itemId)) {
        return decision("unverified", "Observed item versions are ambiguous.");
      }
      const observedVersion = lookup.versions.get(facts.itemId);
      if (observedVersion !== undefined) {
        approvedVersion = observedVersion;
      }
    }
  }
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

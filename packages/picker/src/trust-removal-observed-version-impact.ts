/** Read-only preview of observed item versions affected by a trust removal. */

import type { ApprovalEvidence } from "../../core/src/approval-decisions.ts";
import {
  checkTrustState,
  listTrust,
  removeTrust,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";

export type ObservedVersionLocation = {
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly operations: readonly string[];
};

export type TrustRemovalObservedVersionImpactEntry = {
  readonly itemId: string;
  readonly version: string;
  readonly observationCount: number;
  readonly explicitlyApproved: boolean;
  readonly location: ObservedVersionLocation;
  readonly explicitApprovalsElsewhere: readonly ObservedVersionLocation[];
  readonly retainedElsewhere: readonly {
    readonly location: ObservedVersionLocation;
    readonly observationCount: number;
    readonly sameScopeAndOperations: boolean;
  }[];
};

export type TrustRemovalObservedVersionImpact =
  | { readonly status: "cancelled"; readonly selectedRow: null }
  | { readonly status: "stale"; readonly selectedRow: null }
  | {
      readonly status: "ready";
      readonly selectedRow: TrustRow;
      readonly removed: readonly TrustRemovalObservedVersionImpactEntry[];
    };

type Observation = {
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly operations: readonly string[];
  readonly itemId: string;
  readonly version: string;
  readonly count: number;
  readonly explicitlyApproved: boolean;
};

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedOperations(grant: ApprovalEvidence): readonly string[] {
  return [...grant.operations].sort(compare);
}

function observationKey(
  observation: Pick<
    Observation,
    "scope" | "scopeId" | "operations" | "itemId" | "version"
  >,
): string {
  return JSON.stringify([
    observation.scope,
    observation.scopeId,
    observation.operations,
    observation.itemId,
    observation.version,
  ]);
}

function trustGrantKey(grant: ApprovalEvidence): string {
  return JSON.stringify([
    grant.scope,
    grant.scope === "organization"
      ? grant.scopeId.toLowerCase()
      : grant.scopeId,
    grant.itemId ?? null,
    grant.setting,
    grant.valid,
    grant.approvedVersion ?? null,
    [...grant.operations].sort(compare),
    grant.observedVersions === undefined
      ? null
      : [...grant.observedVersions]
          .map(({ itemId, version }) => [itemId, version])
          .sort(
            ([aItem, aVersion], [bItem, bVersion]) =>
              compare(aItem, bItem) || compare(aVersion, bVersion),
          ),
  ]);
}

function collectObservations(state: TrustState): Map<string, Observation> {
  const observations = new Map<string, Observation>();
  for (const { grant } of state.grants) {
    if (grant.valid !== true) continue;
    for (const observed of grant.observedVersions ?? []) {
      const observation: Observation = {
        scope: grant.scope,
        scopeId: grant.scopeId,
        operations: sortedOperations(grant),
        itemId: observed.itemId,
        version: observed.version,
        count: 1,
        explicitlyApproved:
          grant.itemId === observed.itemId &&
          grant.approvedVersion === observed.version,
      };
      const key = observationKey(observation);
      const previous = observations.get(key);
      observations.set(key, {
        ...observation,
        count: (previous?.count ?? 0) + 1,
        explicitlyApproved:
          observation.explicitlyApproved ||
          (previous?.explicitlyApproved ?? false),
      });
    }
  }
  return observations;
}

function locationOf(observation: Observation): ObservedVersionLocation {
  return Object.freeze({
    scope: observation.scope,
    scopeId: observation.scopeId,
    operations: Object.freeze([...observation.operations]),
  });
}

function impactEntry(
  removed: Observation,
  remaining: readonly Observation[],
  remainingState: TrustState,
): TrustRemovalObservedVersionImpactEntry {
  const sameItemVersion = remaining
    .filter(
      (entry) =>
        entry.itemId === removed.itemId && entry.version === removed.version,
    )
    .sort(
      (a, b) =>
        compare(a.scope, b.scope) ||
        compare(a.scopeId, b.scopeId) ||
        compare(JSON.stringify(a.operations), JSON.stringify(b.operations)),
    );
  const explicitApprovalsElsewhere = remainingState.grants
    .filter(
      ({ grant }) =>
        grant.valid === true &&
        grant.itemId === removed.itemId &&
        grant.approvedVersion === removed.version,
    )
    .map(({ grant }) =>
      Object.freeze({
        scope: grant.scope,
        scopeId: grant.scopeId,
        operations: Object.freeze([...sortedOperations(grant)]),
      }),
    )
    .sort(
      (a, b) =>
        compare(a.scope, b.scope) ||
        compare(a.scopeId, b.scopeId) ||
        compare(JSON.stringify(a.operations), JSON.stringify(b.operations)),
    );
  return Object.freeze({
    itemId: removed.itemId,
    version: removed.version,
    observationCount: removed.count,
    explicitlyApproved: removed.explicitlyApproved,
    location: locationOf(removed),
    explicitApprovalsElsewhere: Object.freeze(explicitApprovalsElsewhere),
    retainedElsewhere: Object.freeze(
      sameItemVersion.map((entry) =>
        Object.freeze({
          location: locationOf(entry),
          observationCount: entry.count,
          sameScopeAndOperations:
            entry.scope === removed.scope &&
            entry.scopeId === removed.scopeId &&
            JSON.stringify(entry.operations) ===
              JSON.stringify(removed.operations),
        }),
      ),
    ),
  });
}

/**
 * Simulate removing a selected listTrust row from a checked copy of state.
 * A null selection represents cancellation; missing keys are reported as stale.
 */
export function previewTrustRemovalObservedVersionImpact(
  input: unknown,
  selectedRowKey: string | null,
): TrustRemovalObservedVersionImpact {
  if (selectedRowKey === null) {
    return Object.freeze({ status: "cancelled", selectedRow: null });
  }
  if (typeof selectedRowKey !== "string") {
    throw new TypeError("Selected trust row key must be a string or null");
  }

  const before = checkTrustState(input);
  const selectedRow = listTrust(before).find(
    (row) => row.key === selectedRowKey,
  );
  if (selectedRow === undefined) {
    return Object.freeze({ status: "stale", selectedRow: null });
  }

  const result = removeTrust(before, selectedRowKey, "user");
  if (result.status !== "removed") {
    return Object.freeze({ status: "stale", selectedRow: null });
  }
  const beforeObservations = collectObservations(before);
  const afterObservations = collectObservations(result.state);
  const selectedMembership = JSON.parse(selectedRowKey) as unknown;
  const isOrganizationMembership =
    Array.isArray(selectedMembership) &&
    selectedMembership.length === 3 &&
    selectedMembership[0] === "organization" &&
    selectedMembership[2] === "membership" &&
    typeof selectedMembership[1] === "string";
  const selectedGrantKeys = new Set(
    before.grants
      .filter(({ grant }) =>
        isOrganizationMembership
          ? grant.scope === "organization" &&
            grant.scopeId.toLowerCase() ===
              (selectedMembership as [string, string, string])[1]
          : trustGrantKey(grant) === selectedRowKey,
      )
      .map(({ grant }) => trustGrantKey(grant)),
  );
  const selectedObservations = new Map<string, Observation>();
  for (const { grant } of before.grants) {
    if (grant.valid !== true || !selectedGrantKeys.has(trustGrantKey(grant)))
      continue;
    for (const observed of grant.observedVersions ?? []) {
      const observation: Observation = {
        scope: grant.scope,
        scopeId: grant.scopeId,
        operations: sortedOperations(grant),
        itemId: observed.itemId,
        version: observed.version,
        count: 1,
        explicitlyApproved:
          grant.itemId === observed.itemId &&
          grant.approvedVersion === observed.version,
      };
      const key = observationKey(observation);
      const previous = selectedObservations.get(key);
      selectedObservations.set(key, {
        ...observation,
        count: (previous?.count ?? 0) + 1,
        explicitlyApproved:
          observation.explicitlyApproved ||
          (previous?.explicitlyApproved ?? false),
      });
    }
  }
  const removed: TrustRemovalObservedVersionImpactEntry[] = [];

  for (const observation of selectedObservations.values()) {
    removed.push(
      impactEntry(observation, [...afterObservations.values()], result.state),
    );
  }
  const byIdentity = (
    a: TrustRemovalObservedVersionImpactEntry,
    b: TrustRemovalObservedVersionImpactEntry,
  ) =>
    compare(a.location.scope, b.location.scope) ||
    compare(a.location.scopeId, b.location.scopeId) ||
    compare(a.itemId, b.itemId) ||
    compare(a.version, b.version) ||
    compare(
      JSON.stringify(a.location.operations),
      JSON.stringify(b.location.operations),
    );
  removed.sort(byIdentity);

  return Object.freeze({
    status: "ready",
    selectedRow,
    removed: Object.freeze(removed),
  });
}

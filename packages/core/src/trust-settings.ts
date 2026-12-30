import type { ApprovalEvidence } from "./approval-decisions.ts";
import {
  unmarkOrganization,
  type OwnOrganization,
} from "./own-organization.ts";

export type SavedGrant = {
  grant: ApprovalEvidence;
  label: string;
  savedAt: string;
};
export type TrustState = {
  readonly grants: readonly SavedGrant[];
  readonly organizations: readonly OwnOrganization[];
};
export const emptyTrustState: TrustState = Object.freeze({
  grants: Object.freeze([]),
  organizations: Object.freeze([]),
});
export type TrustRow = {
  key: string;
  group: "approval" | "provider" | "source" | "organization";
  label: string;
  scopeId: string;
  setting: ApprovalEvidence["setting"];
  version: string | null;
  savedAt: string | null;
  membership: "confirmed" | "unchecked" | null;
};

const scopes = ["skill", "belt", "provider", "source", "organization"] as const;
const settings = ["one-time", "one-time-plus-updates", "never-ask"] as const;
const operations = ["search", "download", "load", "unload"] as const;
const evidenceKeys = [
  "valid",
  "scope",
  "scopeId",
  "setting",
  "operations",
  "itemId",
  "approvedVersion",
  "observedVersions",
] as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validOrganizationLogin(login: string): boolean {
  return (
    login.length >= 1 &&
    login.length <= 39 &&
    /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?![\s\S])/.test(login)
  );
}

function validEvidence(value: unknown): value is ApprovalEvidence {
  if (!record(value) || !exactKeys(value, evidenceKeys)) return false;
  if (
    typeof value.valid !== "boolean" ||
    !scopes.includes(value.scope as (typeof scopes)[number]) ||
    !nonblank(value.scopeId) ||
    !settings.includes(value.setting as (typeof settings)[number]) ||
    !Array.isArray(value.operations) ||
    !value.operations.every((operation) =>
      operations.includes(operation as (typeof operations)[number]),
    )
  )
    return false;
  if ("itemId" in value && !nonblank(value.itemId)) return false;
  if ("approvedVersion" in value && !nonblank(value.approvedVersion))
    return false;
  if ("observedVersions" in value) {
    if (
      !Array.isArray(value.observedVersions) ||
      !value.observedVersions.every(
        (entry) =>
          record(entry) &&
          exactKeys(entry, ["itemId", "version"]) &&
          nonblank(entry.itemId) &&
          nonblank(entry.version),
      )
    )
      return false;
  }
  return true;
}

function freezeEvidence(grant: ApprovalEvidence): ApprovalEvidence {
  const observedVersions = grant.observedVersions?.map((entry) =>
    Object.freeze({ itemId: entry.itemId, version: entry.version }),
  );
  return Object.freeze({
    ...grant,
    operations: Object.freeze([...grant.operations]),
    ...(observedVersions === undefined
      ? {}
      : { observedVersions: Object.freeze(observedVersions) }),
  });
}

function freezeState(state: {
  grants: readonly SavedGrant[];
  organizations: readonly OwnOrganization[];
}): TrustState {
  return Object.freeze({
    grants: Object.freeze(
      state.grants.map((entry) =>
        Object.freeze({
          grant: freezeEvidence(entry.grant),
          label: entry.label,
          savedAt: entry.savedAt,
        }),
      ),
    ),
    organizations: Object.freeze(
      state.organizations.map((organization) =>
        Object.freeze({
          login: organization.login,
          membership: organization.membership,
        }),
      ),
    ),
  });
}

export function checkTrustState(value: unknown): TrustState {
  if (
    !record(value) ||
    !exactKeys(value, ["grants", "organizations"]) ||
    !Array.isArray(value.grants) ||
    !Array.isArray(value.organizations)
  ) {
    throw new TypeError("Trust state is malformed.");
  }
  for (const entry of value.grants) {
    if (
      !record(entry) ||
      !exactKeys(entry, ["grant", "label", "savedAt"]) ||
      !validEvidence(entry.grant) ||
      !nonblank(entry.label) ||
      !nonblank(entry.savedAt)
    ) {
      throw new TypeError("Saved grant is malformed.");
    }
  }
  for (const organization of value.organizations) {
    if (
      !record(organization) ||
      !exactKeys(organization, ["login", "membership"]) ||
      !nonblank(organization.login) ||
      !validOrganizationLogin(organization.login) ||
      (organization.membership !== "confirmed" &&
        organization.membership !== "unchecked")
    ) {
      throw new TypeError("Organization is malformed.");
    }
  }
  return freezeState(value as unknown as TrustState);
}

function grantKey(grant: ApprovalEvidence): string {
  return JSON.stringify([
    grant.scope,
    grant.scopeId,
    grant.itemId ?? null,
    grant.setting,
    grant.valid,
    grant.approvedVersion ?? null,
    [...grant.operations].sort(),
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

function groupFor(scope: ApprovalEvidence["scope"]): TrustRow["group"] {
  return scope === "skill" || scope === "belt" ? "approval" : scope;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function listTrust(state: TrustState): TrustRow[] {
  const rows = new Map<string, TrustRow>();
  const marked = new Map(
    state.organizations.map((organization) => [
      organization.login.toLowerCase(),
      organization,
    ]),
  );
  for (const saved of state.grants) {
    const grant = saved.grant;
    if (
      grant.scope === "organization" &&
      marked.has(grant.scopeId.toLowerCase())
    )
      continue;
    const key = grantKey(grant);
    if (!rows.has(key)) {
      rows.set(key, {
        key,
        group: groupFor(grant.scope),
        label: saved.label,
        scopeId: grant.scopeId,
        setting: grant.setting,
        version: grant.approvedVersion ?? null,
        savedAt: saved.savedAt,
        membership: null,
      });
    }
  }
  for (const [login, organization] of marked) {
    const matching = state.grants.find(
      ({ grant }) =>
        grant.scope === "organization" && grant.scopeId.toLowerCase() === login,
    );
    const key = JSON.stringify(["organization", login]);
    rows.set(key, {
      key,
      group: "organization",
      label: organization.login,
      scopeId: login,
      setting: "never-ask",
      version: matching?.grant.approvedVersion ?? null,
      savedAt: matching?.savedAt ?? null,
      membership: organization.membership,
    });
  }
  const order: Record<TrustRow["group"], number> = {
    approval: 0,
    provider: 1,
    source: 2,
    organization: 3,
  };
  return [...rows.values()].sort(
    (a, b) =>
      order[a.group] - order[b.group] ||
      compare(a.label, b.label) ||
      compare(a.key, b.key),
  );
}

export function removeTrust(
  state: TrustState,
  key: string,
  actor: "user" | "agent",
): { status: "removed" | "not-found" | "refused"; state: TrustState } {
  if (actor !== "user") return { status: "refused", state };
  const row = listTrust(state).find((entry) => entry.key === key);
  if (!row) return { status: "not-found", state };
  let grants: readonly SavedGrant[];
  let organizations = state.organizations;
  if (
    row.group === "organization" &&
    row.key === JSON.stringify(["organization", row.scopeId.toLowerCase()]) &&
    state.organizations.some(
      (organization) =>
        organization.login.toLowerCase() === row.scopeId.toLowerCase(),
    )
  ) {
    grants = state.grants.filter(
      ({ grant }) =>
        !(
          grant.scope === "organization" &&
          grant.scopeId.toLowerCase() === row.scopeId.toLowerCase()
        ),
    );
    organizations = unmarkOrganization(state.organizations, row.scopeId);
  } else {
    grants = state.grants.filter((saved) => grantKey(saved.grant) !== key);
  }
  return { status: "removed", state: freezeState({ grants, organizations }) };
}

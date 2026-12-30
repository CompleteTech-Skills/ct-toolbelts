import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ScanEvidence,
} from "./approval-decisions.ts";

export type Membership = "member" | "not-member" | "unavailable";

export type OwnOrganization = {
  login: string;
  membership: "confirmed" | "unchecked";
};

export const noOrganizations: readonly OwnOrganization[] = Object.freeze([]);

export type MarkResult =
  | {
      status: "marked";
      organizations: readonly OwnOrganization[];
      warning: string | null;
    }
  | { status: "needs-confirmation"; warning: string }
  | { status: "refused"; reason: string };

const unavailableWarning =
  "GitHub membership could not be checked. This organization is marked without confirmed membership.";

function normalizedLogin(login: string): string | null {
  if (
    login.length < 1 ||
    login.length > 39 ||
    !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(login)
  ) {
    return null;
  }
  return login.toLowerCase();
}

export async function markOrganization(
  list: readonly OwnOrganization[],
  login: string,
  checkMembership: (login: string) => Promise<Membership>,
  acceptUnchecked: boolean,
): Promise<MarkResult> {
  const normalized = normalizedLogin(login);
  if (normalized === null) {
    return { status: "refused", reason: "The organization login is invalid." };
  }

  let membership: Membership;
  try {
    const answer: unknown = await checkMembership(normalized);
    membership =
      answer === "member" || answer === "not-member" ? answer : "unavailable";
  } catch {
    membership = "unavailable";
  }

  if (membership === "not-member") {
    return {
      status: "refused",
      reason:
        "GitHub reports that the user is not a member of this organization.",
    };
  }
  if (membership === "unavailable" && !acceptUnchecked) {
    return { status: "needs-confirmation", warning: unavailableWarning };
  }

  const existingIndex = list.findIndex(
    (organization) => organization.login.toLowerCase() === normalized,
  );
  const existing = existingIndex < 0 ? undefined : list[existingIndex];
  const state =
    membership === "member" || existing?.membership === "confirmed"
      ? "confirmed"
      : "unchecked";
  const entry = Object.freeze({ login: normalized, membership: state });
  const organizations =
    existingIndex < 0
      ? [...list, entry]
      : [
          ...list.filter(
            (organization) => organization.login.toLowerCase() !== normalized,
          ),
          entry,
        ];
  return {
    status: "marked",
    organizations: Object.freeze(organizations),
    warning: membership === "unavailable" ? unavailableWarning : null,
  };
}

export function unmarkOrganization(
  list: readonly OwnOrganization[],
  login: string,
): readonly OwnOrganization[] {
  const normalized = normalizedLogin(login);
  if (normalized === null) return list;
  const filtered = list.filter(
    (organization) => organization.login.toLowerCase() !== normalized,
  );
  return filtered.length === list.length ? list : Object.freeze(filtered);
}

export function decideForOwnOrganization(
  list: readonly OwnOrganization[],
  item: {
    repository: string;
    itemId: string;
    version: string;
    operation: "download" | "load";
    isNewItem: boolean;
    scan: ScanEvidence;
    observedVersions?: ApprovalEvidence["observedVersions"];
  },
): ApprovalDecision | null {
  const owner = item.repository.split("/")[0];
  const normalizedOwner = normalizedLogin(owner);
  if (
    normalizedOwner === null ||
    !list.some(
      (organization) => organization.login.toLowerCase() === normalizedOwner,
    )
  ) {
    return null;
  }

  const evidence: ApprovalEvidence = {
    valid: true,
    scope: "organization",
    scopeId: normalizedOwner,
    setting: "never-ask",
    operations: ["download", "load"],
    ...(item.observedVersions === undefined
      ? {}
      : { observedVersions: item.observedVersions }),
  };
  return decideApproval({
    operation: item.operation,
    scope: "organization",
    scopeId: normalizedOwner,
    setting: "never-ask",
    tableRowDisclosed: true,
    evidence,
    itemId: item.itemId,
    currentVersion: item.version,
    isNewItem: item.isNewItem,
    scan: item.scan,
  });
}

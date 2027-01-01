import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalSetting,
  type ScanEvidence,
} from "./approval-decisions.ts";

export type Membership = "member" | "not-member" | "unavailable";

export type OwnOrganization = {
  readonly login: string;
  readonly membership: "confirmed" | "unchecked";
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

  const initialOrganizations = list.map((organization) => ({
    login: organization.login,
    membership: organization.membership,
  }));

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
    return {
      status: "needs-confirmation",
      warning:
        "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
    };
  }

  const existingIndex = initialOrganizations.findIndex(
    (organization) => organization.login.toLowerCase() === normalized,
  );
  const existing =
    existingIndex < 0 ? undefined : initialOrganizations[existingIndex];
  const state =
    membership === "member" || existing?.membership === "confirmed"
      ? "confirmed"
      : "unchecked";
  const entry = Object.freeze({ login: normalized, membership: state });
  const organizations =
    existingIndex < 0
      ? [...initialOrganizations, entry]
      : [
          ...initialOrganizations.filter(
            (organization) => organization.login.toLowerCase() !== normalized,
          ),
          entry,
        ];
  return {
    status: "marked",
    organizations: freezeOrganizations(organizations),
    warning:
      membership !== "unavailable"
        ? null
        : state === "confirmed"
          ? "GitHub membership could not be checked. This organization remains marked with previously confirmed membership."
          : unavailableWarning,
  };
}

function freezeOrganizations(
  list: readonly OwnOrganization[],
): readonly OwnOrganization[] {
  return Object.freeze(
    list.map((organization) =>
      Object.freeze({
        login: organization.login,
        membership: organization.membership,
      }),
    ),
  );
}

export function unmarkOrganization(
  list: readonly OwnOrganization[],
  login: string,
): readonly OwnOrganization[] {
  const normalized = normalizedLogin(login);
  return freezeOrganizations(
    normalized === null
      ? list
      : list.filter(
          (organization) => organization.login.toLowerCase() !== normalized,
        ),
  );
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
    setting: ApprovalSetting;
    evidence?: ApprovalEvidence;
  },
): ApprovalDecision | null {
  const repository = item.repository;
  const match =
    typeof repository === "string" && repository.length <= 200
      ? /^github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/(?!\.{1,2}(?![\s\S]))[a-z0-9._-]+(?![\s\S])/.exec(
          repository,
        )
      : null;
  const normalizedOwner = match ? normalizedLogin(match[1]) : null;
  if (
    normalizedOwner === null ||
    !list.some(
      (organization) => organization.login.toLowerCase() === normalizedOwner,
    )
  ) {
    return null;
  }

  return decideApproval({
    operation: item.operation,
    scope: "organization",
    scopeId: normalizedOwner,
    setting: item.setting,
    evidence: item.evidence,
    itemId: item.itemId,
    currentVersion: item.version,
    isNewItem: item.isNewItem,
    scan: item.scan,
  });
}

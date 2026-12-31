/**
 * Read-only review of marked organizations after a partial membership check
 * retry. Compares the current marked list with supplied outcomes for only the
 * retried logins, without calling GitHub, collecting credentials, changing
 * markings, or inferring any approval.
 */

import {
  noOrganizations,
  type Membership,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type OrganizationCheckRetryOutcome = {
  readonly login: string;
  readonly membership: Membership;
};

export type OrganizationCheckRetryStatus =
  "unavailable" | "not-member" | "confirmed" | "not-retried";

export type OrganizationCheckRetryEntry = {
  readonly login: string;
  readonly recorded: OwnOrganization["membership"];
  readonly status: OrganizationCheckRetryStatus;
  readonly stillNeedsCheck: boolean;
  readonly warning: string | null;
  readonly message: string;
};

export type OrganizationCheckRetryReview = {
  readonly granted: false;
  readonly entries: readonly OrganizationCheckRetryEntry[];
  readonly unavailable: readonly OrganizationCheckRetryEntry[];
  readonly notMember: readonly OrganizationCheckRetryEntry[];
  readonly confirmed: readonly OrganizationCheckRetryEntry[];
  readonly notRetried: readonly OrganizationCheckRetryEntry[];
  readonly stillNeedsCheck: readonly OrganizationCheckRetryEntry[];
  readonly view: PickerView;
};

function normalizedLogin(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 39 ||
    !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value)
  ) {
    return null;
  }
  return value.toLowerCase();
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Resolve supplied retry outcomes for a single normalized login.
 * Fails closed when multiple entries conflict or hold an unknown state:
 * - no matching outcome resolves to "not-retried";
 * - any "not-member" outcome wins over other entries for the same login;
 * - any "unavailable" or invalid outcome wins over "member".
 */
function resolveRetryStatus(
  outcomes: readonly OrganizationCheckRetryOutcome[],
  login: string,
): OrganizationCheckRetryStatus {
  let sawAny = false;
  let sawMember = false;
  let sawUnavailable = false;
  for (const outcome of outcomes) {
    if (normalizedLogin(outcome.login) !== login) continue;
    sawAny = true;
    const state: unknown = outcome.membership;
    if (state === "not-member") return "not-member";
    if (state === "member") {
      sawMember = true;
    } else {
      sawUnavailable = true;
    }
  }
  if (!sawAny) return "not-retried";
  if (sawMember && !sawUnavailable) return "confirmed";
  return "unavailable";
}

function recordedLabel(membership: OwnOrganization["membership"]): string {
  return membership === "confirmed" ? "confirmed" : "unchecked";
}

function statusLabel(status: OrganizationCheckRetryStatus): string {
  switch (status) {
    case "unavailable":
      return "unavailable again";
    case "not-member":
      return "not a member";
    case "confirmed":
      return "confirmed";
    case "not-retried":
      return "not retried";
  }
}

function warningFor(
  recorded: OwnOrganization["membership"],
  status: OrganizationCheckRetryStatus,
): string | null {
  if (status === "unavailable") {
    return recorded === "confirmed"
      ? "GitHub membership could not be checked again. This organization remains marked with previously confirmed membership; no marking was changed."
      : "GitHub membership could not be checked again (unchecked). This organization remains marked without confirmed membership.";
  }
  if (status === "not-member") {
    return recorded === "unchecked"
      ? "GitHub reports that the user is not a member of this organization (unchecked). Review whether to remove this mark; no marking was changed."
      : "GitHub reports that the user is not a member of this organization. Review whether to remove this mark; no marking was changed.";
  }
  if (status === "not-retried") {
    return recorded === "unchecked"
      ? "GitHub membership could not be checked because this organization was not retried (unchecked). It remains marked without confirmed membership."
      : null;
  }
  return recorded === "unchecked"
    ? "The supplied retry confirmed membership, but the saved mark is still unchecked because this read-only review does not change markings."
    : null;
}

function messageFor(
  login: string,
  recorded: OwnOrganization["membership"],
  status: OrganizationCheckRetryStatus,
): string {
  const saved = recordedLabel(recorded);
  switch (status) {
    case "unavailable":
      return `Recorded: ${saved}. Retry: unavailable again. ${login} still needs a membership check.`;
    case "not-member":
      return `Recorded: ${saved}. Retry: not a member. GitHub reports that the user is not a member of ${login}.`;
    case "confirmed":
      return `Recorded: ${saved}. Retry: confirmed. GitHub membership confirmed for ${login} in the supplied retry outcome.`;
    case "not-retried":
      return recorded === "unchecked"
        ? `Recorded: ${saved}. Retry: not retried. ${login} still needs a membership check.`
        : `Recorded: ${saved}. Retry: not retried.`;
  }
}

function buildEntry(
  login: string,
  recorded: OwnOrganization["membership"],
  status: OrganizationCheckRetryStatus,
): OrganizationCheckRetryEntry {
  const stillNeedsCheck =
    status === "unavailable" ||
    (status === "not-retried" && recorded === "unchecked");
  return Object.freeze({
    login,
    recorded,
    status,
    stillNeedsCheck,
    warning: warningFor(recorded, status),
    message: messageFor(login, recorded, status),
  });
}

function buildView(
  entries: readonly OrganizationCheckRetryEntry[],
  stillNeedsCheck: readonly OrganizationCheckRetryEntry[],
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "This read-only review compares your marked organizations with the supplied membership retry outcomes. It does not call GitHub, collect credentials, change markings, or infer any approval.",
    ),
  ];

  if (entries.length === 0) {
    const emptyMessage =
      "No organizations are marked as yours. No provider is automatically considered your own.";
    body.push(el("p", {}, emptyMessage));
    return Object.freeze({
      title: "Organization membership retry review",
      body: Object.freeze(body),
      announcement: emptyMessage,
    });
  }

  body.push(
    el(
      "p",
      {},
      "For marked organizations, new downloads and updates can follow your organization approval choice only when you mark them.",
    ),
    el(
      "ul",
      {},
      ...entries.map((entry) => {
        const children: ViewNode[] = [
          el("strong", {}, entry.login),
          ` — Recorded: ${recordedLabel(entry.recorded)}; retry: ${statusLabel(entry.status)}.`,
        ];
        if (entry.warning !== null) {
          children.push(" ", entry.warning);
        }
        return el("li", {}, ...children);
      }),
    ),
  );

  const announcement =
    stillNeedsCheck.length === 0
      ? `Reviewed ${entries.length} marked ${entries.length === 1 ? "organization" : "organizations"}. No organizations still need a membership check.`
      : `Reviewed ${entries.length} marked ${entries.length === 1 ? "organization" : "organizations"}. ${stillNeedsCheck.length} still ${stillNeedsCheck.length === 1 ? "needs" : "need"} a membership check.`;

  return Object.freeze({
    title: "Organization membership retry review",
    body: Object.freeze(body),
    announcement,
  });
}

/**
 * Compare the current marked organization list with supplied outcomes for only
 * the retried logins and return a frozen, read-only retry review.
 */
export function reviewOrganizationCheckRetries(
  organizations: readonly OwnOrganization[] = noOrganizations,
  outcomes: readonly OrganizationCheckRetryOutcome[] = [],
): OrganizationCheckRetryReview {
  const recordedByLogin = new Map<string, OwnOrganization["membership"]>();
  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const previous = recordedByLogin.get(login);
    if (previous === undefined) {
      recordedByLogin.set(login, organization.membership);
    } else if (
      previous === "unchecked" ||
      organization.membership === "unchecked"
    ) {
      recordedByLogin.set(login, "unchecked");
    }
  }

  const logins = [...recordedByLogin.keys()].sort(compareText);
  const entries = Object.freeze(
    logins.map((login) => {
      const recorded = recordedByLogin.get(login) ?? "unchecked";
      const status = resolveRetryStatus(outcomes, login);
      return buildEntry(login, recorded, status);
    }),
  );

  const unavailable = Object.freeze(
    entries.filter((entry) => entry.status === "unavailable"),
  );
  const notMember = Object.freeze(
    entries.filter((entry) => entry.status === "not-member"),
  );
  const confirmed = Object.freeze(
    entries.filter((entry) => entry.status === "confirmed"),
  );
  const notRetried = Object.freeze(
    entries.filter((entry) => entry.status === "not-retried"),
  );
  const stillNeedsCheck = Object.freeze(
    entries.filter((entry) => entry.stillNeedsCheck),
  );

  return Object.freeze({
    granted: false,
    entries,
    unavailable,
    notMember,
    confirmed,
    notRetried,
    stillNeedsCheck,
    view: buildView(entries, stillNeedsCheck),
  });
}

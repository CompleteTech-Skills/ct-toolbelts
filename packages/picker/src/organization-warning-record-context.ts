/**
 * Read-only context that pairs an organization membership warning with what
 * the supplied local organization list already records about that exact login.
 * Separates previously marked organizations from new candidates and distinguishes
 * prior recorded membership information from the current check result.
 * Never implies membership, marks organizations, signs in, makes network
 * requests, saves settings, or grants permissions.
 */

import {
  noOrganizations,
  type MarkResult,
  type Membership,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  organizationMembershipOverview,
  type OrganizationMembershipFact,
} from "./organization-membership-overview.ts";
import {
  organizationWarningView,
  readOrganizationWarning,
  type OrganizationWarningReview,
} from "./organization-warning-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const ORGANIZATION_WARNING_OVERVIEW_ACTION =
  "organization-warning-overview";

export type OrganizationRecordStatus = "previously-marked" | "new-candidate";

export type OrganizationCurrentCheck =
  "unavailable" | "confirmed" | "refused" | "unknown";

export type OrganizationWarningRecordContext = {
  readonly organization: string | null;
  readonly displayedLogin: string;
  readonly outcome: MarkResult;
  readonly review: OrganizationWarningReview;
  readonly recordStatus: OrganizationRecordStatus;
  readonly recordedMembership: OwnOrganization["membership"] | null;
  readonly matchedLogins: readonly string[];
  readonly hasConflictingRecords: boolean;
  readonly currentCheck: OrganizationCurrentCheck;
  readonly observations: readonly Membership[];
  readonly resolvedFactMembership: Membership | null;
  readonly hasConflictingFacts: boolean;
  readonly readOnly: true;
  readonly granted: false;
  readonly signsIn: false;
  readonly savesSettings: false;
  readonly autoMarked: false;
  readonly changesPermissions: false;
  readonly view: PickerView;
};

export type OrganizationWarningRecordContextResponse =
  | {
      readonly status: "review-intent";
      readonly organization: string;
      readonly recordStatus: OrganizationRecordStatus;
      readonly recordedMembership: OwnOrganization["membership"] | null;
      readonly currentCheck: OrganizationCurrentCheck;
      readonly context: OrganizationWarningRecordContext;
      readonly readOnly: true;
      readonly granted: false;
      readonly autoMarked: false;
    }
  | {
      readonly status: "overview";
      readonly organization: string | null;
      readonly context: OrganizationWarningRecordContext;
      readonly view: PickerView;
      readonly readOnly: true;
      readonly granted: false;
      readonly autoMarked: false;
    }
  | {
      readonly status: "needs-choice";
      readonly message: string;
      readonly context: OrganizationWarningRecordContext;
      readonly readOnly: true;
      readonly granted: false;
      readonly autoMarked: false;
    }
  | {
      readonly status: "refused";
      readonly message: string;
      readonly context: OrganizationWarningRecordContext;
      readonly readOnly: true;
      readonly granted: false;
      readonly autoMarked: false;
    }
  | {
      readonly status: "refreshed";
      readonly message: string;
      readonly removedDuringReview: boolean;
      readonly recordChangedDuringReview: boolean;
      readonly context: OrganizationWarningRecordContext;
      readonly view: PickerView;
      readonly readOnly: true;
      readonly granted: false;
      readonly autoMarked: false;
    };

type LocalRecordSummary = {
  readonly recordStatus: OrganizationRecordStatus;
  readonly recordedMembership: OwnOrganization["membership"] | null;
  readonly matchedLogins: readonly string[];
  readonly hasConflictingRecords: boolean;
};

type FactSummary = {
  readonly observations: readonly Membership[];
  readonly resolvedFactMembership: Membership | null;
  readonly hasConflictingFacts: boolean;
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

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function inspectLocalRecords(
  login: string | null,
  organizations: readonly OwnOrganization[],
): LocalRecordSummary {
  if (login === null) {
    return {
      recordStatus: "new-candidate",
      recordedMembership: null,
      matchedLogins: Object.freeze([]),
      hasConflictingRecords: false,
    };
  }

  const matchedLogins: string[] = [];
  let sawConfirmed = false;
  let sawUnchecked = false;

  for (const organization of organizations) {
    if (normalizedLogin(organization.login) !== login) continue;
    matchedLogins.push(organization.login);
    if (organization.membership === "confirmed") {
      sawConfirmed = true;
    } else {
      sawUnchecked = true;
    }
  }

  if (matchedLogins.length === 0) {
    return {
      recordStatus: "new-candidate",
      recordedMembership: null,
      matchedLogins: Object.freeze([]),
      hasConflictingRecords: false,
    };
  }

  // Fail closed: any unchecked record keeps prior recorded membership unchecked.
  const hasConflictingRecords = sawConfirmed && sawUnchecked;
  const recordedMembership: OwnOrganization["membership"] = sawUnchecked
    ? "unchecked"
    : "confirmed";

  return {
    recordStatus: "previously-marked",
    recordedMembership,
    matchedLogins: Object.freeze(matchedLogins),
    hasConflictingRecords,
  };
}

function inspectFacts(
  login: string | null,
  facts: readonly OrganizationMembershipFact[],
): FactSummary {
  if (login === null || facts.length === 0) {
    return {
      observations: Object.freeze([]),
      resolvedFactMembership: null,
      hasConflictingFacts: false,
    };
  }

  const observations: Membership[] = [];
  let sawMember = false;
  let sawNotMember = false;
  let sawUnavailable = false;

  for (const fact of facts) {
    if (normalizedLogin(fact.login) !== login) continue;
    const state: unknown = fact.membership;
    if (state === "not-member") {
      observations.push("not-member");
      sawNotMember = true;
    } else if (state === "member") {
      observations.push("member");
      sawMember = true;
    } else {
      observations.push("unavailable");
      sawUnavailable = true;
    }
  }

  if (observations.length === 0) {
    return {
      observations: Object.freeze([]),
      resolvedFactMembership: null,
      hasConflictingFacts: false,
    };
  }

  const distinctCount =
    Number(sawMember) + Number(sawNotMember) + Number(sawUnavailable);
  const resolvedFactMembership: Membership = sawNotMember
    ? "not-member"
    : sawMember && !sawUnavailable
      ? "member"
      : "unavailable";

  return {
    observations: Object.freeze(observations),
    resolvedFactMembership,
    hasConflictingFacts: distinctCount > 1,
  };
}

function currentCheckFor(
  login: string | null,
  outcome: MarkResult,
): OrganizationCurrentCheck {
  if (login === null || outcome.status === "refused") return "refused";
  if (outcome.status === "needs-confirmation") return "unavailable";
  if (outcome.warning !== null) return "unavailable";
  const matched = outcome.organizations.find(
    (entry) => normalizedLogin(entry.login) === login,
  );
  if (matched === undefined) return "unknown";
  return matched.membership === "confirmed"
    ? "confirmed"
    : "unchecked" === matched.membership
      ? "unavailable"
      : "unknown";
}

function recordSectionNodes(
  login: string | null,
  localRecord: LocalRecordSummary,
  currentCheck: OrganizationCurrentCheck,
  factSummary: FactSummary,
): ViewNode[] {
  if (login === null) {
    return [
      el(
        "p",
        {},
        "No local organization record can be matched because this login is invalid.",
      ),
    ];
  }

  const items: ViewNode[] = [];
  if (localRecord.recordStatus === "previously-marked") {
    items.push(
      el(
        "p",
        {},
        `Previously marked organization: ${login} is already present in the supplied local organization list.`,
      ),
      el(
        "p",
        {},
        `Prior recorded membership: ${localRecord.recordedMembership}. Current check: ${currentCheck}. Prior recorded information is separate from the current ${currentCheck} result and does not confirm current membership.`,
      ),
    );
    if (
      localRecord.matchedLogins.length > 1 ||
      localRecord.matchedLogins[0] !== login
    ) {
      items.push(
        el(
          "p",
          {},
          `Matched local spellings for ${login}: ${localRecord.matchedLogins.join(", ")}.`,
        ),
      );
    }
    if (localRecord.hasConflictingRecords) {
      items.push(
        el(
          "p",
          {},
          `Conflicting local records were found for ${login} (confirmed and unchecked); prior recorded membership is treated as unchecked.`,
        ),
      );
    }
  } else {
    items.push(
      el(
        "p",
        {},
        `New candidate: ${login} is not currently recorded in the supplied local organization list. No provider is automatically considered your own.`,
      ),
      el(
        "p",
        {},
        `Prior recorded membership: none. Current check: ${currentCheck}.`,
      ),
    );
  }

  if (factSummary.observations.length > 0) {
    items.push(
      el(
        "p",
        {},
        `Supplied observations for ${login}: ${factSummary.observations.join(", ")}. Resolved observation: ${factSummary.resolvedFactMembership}.`,
      ),
    );
    if (factSummary.hasConflictingFacts) {
      items.push(
        el(
          "p",
          {},
          `Conflicting observations disagree for ${login}; this does not imply membership and does not change the current ${currentCheck} result or the local record.`,
        ),
      );
    }
  }

  return items;
}

function buildContextView(
  login: string | null,
  review: OrganizationWarningReview,
  localRecord: LocalRecordSummary,
  currentCheck: OrganizationCurrentCheck,
  factSummary: FactSummary,
): PickerView {
  const reviewView =
    currentCheck === "unavailable" ||
    (review.outcome.status === "marked" && review.outcome.warning !== null)
      ? {
          ...review.view,
          body: Object.freeze([
            el(
              "p",
              {},
              login === null
                ? "GitHub membership could not be checked."
                : localRecord.recordedMembership === "confirmed"
                  ? `GitHub membership for ${login} could not be checked. Previously recorded confirmed membership stays in the local list, but it is not a current check. New downloads and updates from ${login} can follow your organization approval choice.`
                  : `GitHub membership for ${login} could not be checked. This result does not confirm that you are a member. New downloads and updates from ${login} can follow your organization approval choice.`,
            ),
            ...review.view.body.slice(1),
          ]),
          announcement:
            login === null
              ? "GitHub membership could not be checked."
              : localRecord.recordedMembership === "confirmed"
                ? `GitHub membership for ${login} could not be checked. Previously recorded confirmed membership stays in the local list, but it is not a current check. New downloads and updates from ${login} can follow your organization approval choice.`
                : `GitHub membership for ${login} could not be checked. This result does not confirm that you are a member. New downloads and updates from ${login} can follow your organization approval choice.`,
        }
      : review.view;
  const sectionBody = recordSectionNodes(
    login,
    localRecord,
    currentCheck,
    factSummary,
  );
  const body: ViewNode[] = [
    el(
      "section",
      {
        "data-record-status": localRecord.recordStatus,
        "data-current-check": currentCheck,
      },
      el("h2", {}, "Local organization record context"),
      ...sectionBody,
    ),
    ...reviewView.body,
    actionForm(
      ORGANIZATION_WARNING_OVERVIEW_ACTION,
      login === null ? {} : { organization: login },
      el("button", { type: "submit" }, "Back to organization overview"),
    ),
  ];

  const recordAnnouncement =
    login === null
      ? "Invalid organization login."
      : localRecord.recordStatus === "previously-marked"
        ? `Previously marked organization ${login}; prior recorded membership: ${localRecord.recordedMembership}; current check: ${currentCheck}.`
        : `New candidate ${login}; not currently recorded in the local organization list; current check: ${currentCheck}.`;
  const conflictNote =
    localRecord.hasConflictingRecords || factSummary.hasConflictingFacts
      ? " Conflicting records or observations were found."
      : "";
  const announcement =
    `${recordAnnouncement}${conflictNote} ${reviewView.announcement ?? ""}`.trim();

  return Object.freeze({
    title: review.view.title,
    body: Object.freeze(body),
    announcement,
  });
}

function recordsMatch(
  previous: LocalRecordSummary,
  current: LocalRecordSummary,
): boolean {
  return (
    previous.recordStatus === current.recordStatus &&
    previous.recordedMembership === current.recordedMembership &&
    previous.hasConflictingRecords === current.hasConflictingRecords
  );
}

/**
 * Show what the supplied local organization list already records about the
 * exact normalized login alongside the existing warning view.
 */
export function organizationWarningRecordContext(
  displayedLogin: string,
  outcome: MarkResult,
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
): OrganizationWarningRecordContext {
  const login = normalizedLogin(displayedLogin);
  const review = organizationWarningView(displayedLogin, outcome);
  const localRecord = inspectLocalRecords(login, organizations);
  const factSummary = inspectFacts(login, facts);
  const currentCheck = currentCheckFor(login, outcome);
  const view = buildContextView(
    login,
    review,
    localRecord,
    currentCheck,
    factSummary,
  );

  return Object.freeze({
    organization: login,
    displayedLogin,
    outcome,
    review,
    recordStatus: localRecord.recordStatus,
    recordedMembership: localRecord.recordedMembership,
    matchedLogins: localRecord.matchedLogins,
    hasConflictingRecords: localRecord.hasConflictingRecords,
    currentCheck,
    observations: factSummary.observations,
    resolvedFactMembership: factSummary.resolvedFactMembership,
    hasConflictingFacts: factSummary.hasConflictingFacts,
    readOnly: true as const,
    granted: false as const,
    signsIn: false as const,
    savesSettings: false as const,
    autoMarked: false as const,
    changesPermissions: false as const,
    view,
  });
}

/**
 * Handle a warning form submission or overview navigation request while
 * re-checking the current local organization list for removals or changes.
 */
export function readOrganizationWarningRecordContext(
  values: ActionValues,
  context: OrganizationWarningRecordContext,
  currentLogin: string,
  currentOrganizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
): OrganizationWarningRecordContextResponse {
  const action = singleValue(values, "action");
  const refreshedContext = organizationWarningRecordContext(
    context.displayedLogin,
    context.outcome,
    currentOrganizations,
    facts,
  );

  if (
    action === ORGANIZATION_WARNING_OVERVIEW_ACTION ||
    action === "cancel" ||
    singleValue(values, "cancel") === "yes"
  ) {
    return Object.freeze({
      status: "overview",
      organization: context.organization,
      context: refreshedContext,
      view: organizationMembershipOverview(currentOrganizations, facts),
      readOnly: true as const,
      granted: false as const,
      autoMarked: false as const,
    });
  }

  const login = context.organization;
  if (login === null || context.outcome.status === "refused") {
    const response = readOrganizationWarning(
      values,
      context.review,
      currentLogin,
    );
    return Object.freeze({
      status: "refused",
      message: response.status === "refused" ? response.message : "Refused.",
      context: refreshedContext,
      readOnly: true as const,
      granted: false as const,
      autoMarked: false as const,
    });
  }

  const previousLocalRecord: LocalRecordSummary = {
    recordStatus: context.recordStatus,
    recordedMembership: context.recordedMembership,
    matchedLogins: context.matchedLogins,
    hasConflictingRecords: context.hasConflictingRecords,
  };
  const currentLocalRecord: LocalRecordSummary = {
    recordStatus: refreshedContext.recordStatus,
    recordedMembership: refreshedContext.recordedMembership,
    matchedLogins: refreshedContext.matchedLogins,
    hasConflictingRecords: refreshedContext.hasConflictingRecords,
  };

  const removedDuringReview =
    previousLocalRecord.recordStatus === "previously-marked" &&
    currentLocalRecord.recordStatus === "new-candidate";
  const recordChangedDuringReview = !recordsMatch(
    previousLocalRecord,
    currentLocalRecord,
  );

  if (removedDuringReview || recordChangedDuringReview) {
    const message = removedDuringReview
      ? `${login} was removed from the local organization list during review. Review the updated new candidate context before continuing. No organization was marked and no permissions were granted.`
      : `The local organization record for ${login} changed during review. Review the updated record context before continuing. No organization was marked and no permissions were granted.`;
    const view: PickerView = Object.freeze({
      ...refreshedContext.view,
      body: Object.freeze([
        el("p", {}, message),
        ...refreshedContext.view.body,
      ]),
      announcement:
        `${message} ${refreshedContext.view.announcement ?? ""}`.trim(),
    });
    return Object.freeze({
      status: "refreshed",
      message,
      removedDuringReview,
      recordChangedDuringReview,
      context: refreshedContext,
      view,
      readOnly: true as const,
      granted: false as const,
      autoMarked: false as const,
    });
  }

  const warningResponse = readOrganizationWarning(
    values,
    context.review,
    currentLogin,
  );

  if (warningResponse.status === "refused") {
    return Object.freeze({
      status: "refused",
      message: warningResponse.message,
      context: refreshedContext,
      readOnly: true as const,
      granted: false as const,
      autoMarked: false as const,
    });
  }

  if (warningResponse.status === "needs-choice") {
    return Object.freeze({
      status: "needs-choice",
      message: warningResponse.message,
      context: refreshedContext,
      readOnly: true as const,
      granted: false as const,
      autoMarked: false as const,
    });
  }

  if (warningResponse.status === "refreshed") {
    return Object.freeze({
      status: "refreshed",
      message: warningResponse.message,
      removedDuringReview: false,
      recordChangedDuringReview: false,
      context: refreshedContext,
      view: refreshedContext.view,
      readOnly: true as const,
      granted: false as const,
      autoMarked: false as const,
    });
  }

  return Object.freeze({
    status: "review-intent",
    organization: warningResponse.organization,
    recordStatus: refreshedContext.recordStatus,
    recordedMembership: refreshedContext.recordedMembership,
    currentCheck: refreshedContext.currentCheck,
    context: refreshedContext,
    readOnly: true as const,
    granted: false as const,
    autoMarked: false as const,
  });
}

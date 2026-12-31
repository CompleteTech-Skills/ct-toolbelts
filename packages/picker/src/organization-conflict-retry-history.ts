/**
 * Read-only comparison of contradictory membership observations before and
 * after a single-organization retry review. Uses only supplied local data,
 * without sign-in, provider requests, persisted settings, changing markings,
 * or granting any rights.
 */

import {
  noOrganizations,
  type Membership,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  reviewOrganizationCheckRetries,
  type OrganizationCheckRetryOutcome,
  type OrganizationCheckRetryReview,
  type OrganizationCheckRetryStatus,
} from "./organization-check-retry-review.ts";
import {
  organizationReviewConflictingFacts,
  type OrganizationMembershipObservation,
} from "./organization-review-conflicting-facts.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type OrganizationFactKind =
  "absent" | "member" | "unavailable" | "conflict" | "not-member";

export type OrganizationConflictRetryOutcomeKind =
  | "conflict-resolved"
  | "conflict-unchanged"
  | "conflict-unavailable"
  | "state-updated"
  | "state-preserved";

export type OrganizationConflictRetryHistoryEntry = {
  readonly login: string;
  readonly recorded: OwnOrganization["membership"];
  readonly beforeKind: OrganizationFactKind;
  readonly beforeObservations: readonly Membership[];
  readonly beforeResolved: Membership;
  readonly retryStatus: OrganizationCheckRetryStatus;
  readonly afterKind: OrganizationFactKind;
  readonly afterObservations: readonly Membership[];
  readonly afterResolved: Membership;
  readonly outcome: OrganizationConflictRetryOutcomeKind;
  readonly hadConflict: boolean;
  readonly conflictRemains: boolean;
  readonly unavailableCheck: boolean;
  readonly stillNeedsCheck: boolean;
  readonly remainingWarnings: readonly string[];
  readonly hasWarning: boolean;
  readonly summary: string;
};

export type OrganizationConflictRetryHistory = {
  readonly granted: false;
  readonly warningCount: number;
  readonly organizationsWithWarnings: number;
  readonly conflictCountBefore: number;
  readonly conflictCountAfter: number;
  readonly unavailableCountBefore: number;
  readonly unavailableCountAfter: number;
  readonly stillNeedsCheckCount: number;
  readonly entries: readonly OrganizationConflictRetryHistoryEntry[];
  readonly beforeView: PickerView;
  readonly retryReview: OrganizationCheckRetryReview;
  readonly afterView: PickerView;
  readonly view: PickerView;
};

type ClassifiedFacts = {
  readonly kind: OrganizationFactKind;
  readonly observations: readonly Membership[];
  readonly resolved: Membership;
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

function normalizeOrganizations(
  organizations: readonly OwnOrganization[],
): readonly OwnOrganization[] {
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
  return Object.freeze(
    logins.map((login) =>
      Object.freeze({
        login,
        membership: recordedByLogin.get(login) ?? "unchecked",
      }),
    ),
  );
}

/**
 * Classify supplied observations for one normalized login, keeping
 * contradictory facts ("conflict") separate from a plain "unavailable" check
 * and from an explicit "not-member" report.
 */
function classifyFacts(
  facts: readonly { readonly login: string; readonly membership: Membership }[],
  login: string,
): ClassifiedFacts {
  const observations: Membership[] = [];
  let sawMember = false;
  let sawUnavailable = false;
  let sawNotMember = false;
  for (const fact of facts) {
    if (normalizedLogin(fact.login) !== login) continue;
    const membership: unknown = fact.membership;
    if (membership === "not-member") {
      observations.push("not-member");
      sawNotMember = true;
      continue;
    }
    if (membership === "member") {
      observations.push("member");
      sawMember = true;
    } else {
      observations.push("unavailable");
      sawUnavailable = true;
    }
  }
  if (observations.length === 0) {
    return Object.freeze({
      kind: "absent",
      observations: Object.freeze([]),
      resolved: "unavailable",
    });
  }
  if (sawNotMember) {
    return Object.freeze({
      kind: "not-member",
      observations: Object.freeze(observations),
      resolved: "not-member",
    });
  }
  if (sawMember && !sawUnavailable) {
    return Object.freeze({
      kind: "member",
      observations: Object.freeze(observations),
      resolved: "member",
    });
  }
  if (sawMember && sawUnavailable) {
    return Object.freeze({
      kind: "conflict",
      observations: Object.freeze(observations),
      resolved: "unavailable",
    });
  }
  return Object.freeze({
    kind: "unavailable",
    observations: Object.freeze(observations),
    resolved: "unavailable",
  });
}

function recordedLabel(membership: OwnOrganization["membership"]): string {
  return membership === "confirmed" ? "confirmed" : "unchecked";
}

function plural(count: number, singular: string, pluralWord: string): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

function determineOutcome(
  beforeKind: OrganizationFactKind,
  retryStatus: OrganizationCheckRetryStatus,
  afterKind: OrganizationFactKind,
): OrganizationConflictRetryOutcomeKind {
  if (beforeKind === "conflict") {
    if (afterKind === "conflict" || retryStatus === "not-retried") {
      return "conflict-unchanged";
    }
    if (retryStatus === "unavailable") {
      return "conflict-unavailable";
    }
    return "conflict-resolved";
  }
  if (retryStatus === "not-retried") {
    return "state-preserved";
  }
  if (afterKind === beforeKind) {
    return "state-preserved";
  }
  return "state-updated";
}

function buildRemainingWarnings(
  recorded: OwnOrganization["membership"],
  beforeKind: OrganizationFactKind,
  retryStatus: OrganizationCheckRetryStatus,
  afterKind: OrganizationFactKind,
  retryWarning: string | null,
): readonly string[] {
  const warnings: string[] = [];

  if (beforeKind === "conflict") {
    if (retryStatus === "not-retried") {
      warnings.push(
        "The retry yielded no evidence for this organization. The contradictory membership observations remain unresolved.",
      );
    } else if (afterKind === "conflict") {
      warnings.push(
        "The retry supplied contradictory membership observations again (member and unavailable). The conflict remains unresolved.",
      );
    } else if (retryStatus === "unavailable") {
      warnings.push(
        "The earlier contradictory observations remain unresolved because the retry check was unavailable. This unavailable check is separate from the earlier conflict.",
      );
    }
  } else if (afterKind === "conflict") {
    warnings.push(
      "The retry supplied contradictory membership observations (member and unavailable).",
    );
  }

  if (retryWarning !== null && !warnings.includes(retryWarning)) {
    warnings.push(retryWarning);
  }

  if (
    retryStatus === "not-retried" &&
    beforeKind === "unavailable" &&
    warnings.every((warning) => !/could not be checked/i.test(warning))
  ) {
    warnings.push(
      recorded === "confirmed"
        ? "GitHub membership could not be checked before this retry (not retried). This organization remains marked with previously confirmed membership."
        : "GitHub membership could not be checked before this retry (not retried). It remains marked without confirmed membership.",
    );
  }

  if (
    retryStatus === "not-retried" &&
    beforeKind === "not-member" &&
    warnings.every((warning) => !/not a member/i.test(warning))
  ) {
    warnings.push(
      recorded === "unchecked"
        ? "GitHub previously reported that the user is not a member of this organization (unchecked, not retried). Review whether to remove this mark; no marking was changed."
        : "GitHub previously reported that the user is not a member of this organization (not retried). Review whether to remove this mark; no marking was changed.",
    );
  }

  return Object.freeze(warnings);
}

function buildSummary(
  login: string,
  recorded: OwnOrganization["membership"],
  beforeKind: OrganizationFactKind,
  retryStatus: OrganizationCheckRetryStatus,
  afterKind: OrganizationFactKind,
  outcome: OrganizationConflictRetryOutcomeKind,
): string {
  const saved = recordedLabel(recorded);
  switch (outcome) {
    case "conflict-resolved":
      return `${login} (saved: ${saved}): earlier conflict resolved by supplied retry (${afterKind}). No saved mark was changed.`;
    case "conflict-unavailable":
      return `${login} (saved: ${saved}): earlier conflict remains unresolved after an unavailable retry check; the unavailable check is recorded separately. No saved mark was changed.`;
    case "conflict-unchanged":
      return retryStatus === "not-retried"
        ? `${login} (saved: ${saved}): retry yielded no evidence (not retried); the earlier conflict remains unchanged. No saved mark was changed.`
        : `${login} (saved: ${saved}): retry also supplied contradictory observations; the conflict remains unchanged. No saved mark was changed.`;
    case "state-updated":
      return `${login} (saved: ${saved}): before was ${beforeKind}, retry reported ${retryStatus}, after is ${afterKind}. No saved mark was changed.`;
    case "state-preserved":
      return retryStatus === "not-retried"
        ? `${login} (saved: ${saved}): not retried; preserved visible state (${afterKind}).`
        : `${login} (saved: ${saved}): retry confirmed the same visible state (${afterKind}).`;
  }
}

function buildView(
  entries: readonly OrganizationConflictRetryHistoryEntry[],
  warningCount: number,
  organizationsWithWarnings: number,
  conflictCountBefore: number,
  conflictCountAfter: number,
  unavailableCountBefore: number,
  unavailableCountAfter: number,
  stillNeedsCheckCount: number,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "This read-only comparison shows what happened to contradictory membership observations before and after a supplied retry review. It does not sign in, call GitHub, persist settings, change marked organizations, or grant any rights.",
    ),
  ];

  if (entries.length === 0) {
    const emptyMessage =
      "No organizations are marked as yours. No provider, including CompleteTech-Skills, is marked or receives special treatment.";
    body.push(el("p", {}, emptyMessage));
    return Object.freeze({
      title: "Organization conflict retry history",
      body: Object.freeze(body),
      announcement: emptyMessage,
    });
  }

  body.push(
    el(
      "p",
      {},
      `Summary: ${plural(conflictCountBefore, "conflict", "conflicts")} before, ${plural(conflictCountAfter, "conflict", "conflicts")} after; ${plural(unavailableCountBefore, "unavailable check", "unavailable checks")} before, ${plural(unavailableCountAfter, "unavailable check", "unavailable checks")} after; ${plural(warningCount, "remaining warning", "remaining warnings")} across ${plural(organizationsWithWarnings, "organization", "organizations")}; ${stillNeedsCheckCount} still ${stillNeedsCheckCount === 1 ? "needs" : "need"} a check.`,
    ),
    el(
      "ul",
      {},
      ...entries.map((entry) => {
        const children: ViewNode[] = [
          el("strong", {}, entry.login),
          ` — ${entry.summary}`,
        ];
        if (entry.remainingWarnings.length > 0) {
          children.push(
            ` Remaining ${entry.remainingWarnings.length === 1 ? "warning" : "warnings"} (${entry.remainingWarnings.length}): ${entry.remainingWarnings.join(" ")}`,
          );
        }
        return el("li", {}, ...children);
      }),
    ),
  );

  const announcement = `Compared ${plural(entries.length, "organization", "organizations")}: ${plural(conflictCountAfter, "conflict", "conflicts")} remaining, ${plural(unavailableCountAfter, "unavailable check", "unavailable checks")}, ${plural(warningCount, "remaining warning", "remaining warnings")}.`;

  return Object.freeze({
    title: "Organization conflict retry history",
    body: Object.freeze(body),
    announcement,
  });
}

/**
 * Compare organization-review-conflicting-facts before and after
 * organization-check-retry-review using only supplied local observations.
 */
export function compareOrganizationConflictRetryHistory(
  organizations: readonly OwnOrganization[] = noOrganizations,
  beforeFacts: readonly OrganizationMembershipObservation[] = [],
  retryOutcomes: readonly OrganizationCheckRetryOutcome[] = [],
): OrganizationConflictRetryHistory {
  const normalizedOrgs = normalizeOrganizations(organizations);
  const beforeView = organizationReviewConflictingFacts(
    normalizedOrgs,
    beforeFacts,
  );
  const retryReview = reviewOrganizationCheckRetries(
    normalizedOrgs,
    retryOutcomes,
  );
  const retryEntryByLogin = new Map(
    retryReview.entries.map((entry) => [entry.login, entry]),
  );

  const combinedAfterFacts: OrganizationMembershipObservation[] = [];
  const entries = Object.freeze(
    normalizedOrgs.map((organization) => {
      const login = organization.login;
      const before = classifyFacts(beforeFacts, login);
      const retryEntry = retryEntryByLogin.get(login);
      const retryStatus: OrganizationCheckRetryStatus =
        retryEntry?.status ?? "not-retried";
      const retryFacts = classifyFacts(retryOutcomes, login);

      const after = retryStatus === "not-retried" ? before : retryFacts;
      for (const membership of after.observations) {
        combinedAfterFacts.push({ login, membership });
      }

      const outcome = determineOutcome(before.kind, retryStatus, after.kind);
      const hadConflict = before.kind === "conflict";
      const conflictRemains =
        after.kind === "conflict" ||
        (hadConflict && retryStatus === "unavailable");
      const unavailableCheck = after.kind === "unavailable";
      const stillNeedsCheck =
        (retryEntry?.stillNeedsCheck ?? false) ||
        after.kind === "conflict" ||
        after.kind === "unavailable";
      const retryWarning =
        retryStatus === "not-retried" &&
        (before.kind === "member" || before.kind === "not-member")
          ? null
          : (retryEntry?.warning ?? null);
      const remainingWarnings = buildRemainingWarnings(
        organization.membership,
        before.kind,
        retryStatus,
        after.kind,
        retryWarning,
      );

      return Object.freeze({
        login,
        recorded: organization.membership,
        beforeKind: before.kind,
        beforeObservations: before.observations,
        beforeResolved: before.resolved,
        retryStatus,
        afterKind: after.kind,
        afterObservations: after.observations,
        afterResolved: after.resolved,
        outcome,
        hadConflict,
        conflictRemains,
        unavailableCheck,
        stillNeedsCheck,
        remainingWarnings,
        hasWarning: remainingWarnings.length > 0,
        summary: buildSummary(
          login,
          organization.membership,
          before.kind,
          retryStatus,
          after.kind,
          outcome,
        ),
      });
    }),
  );

  const afterView = organizationReviewConflictingFacts(
    normalizedOrgs,
    combinedAfterFacts,
  );

  const warningCount = entries.reduce(
    (sum, entry) => sum + entry.remainingWarnings.length,
    0,
  );
  const organizationsWithWarnings = entries.filter(
    (entry) => entry.hasWarning,
  ).length;
  const conflictCountBefore = entries.filter(
    (entry) => entry.hadConflict,
  ).length;
  const conflictCountAfter = entries.filter(
    (entry) => entry.conflictRemains,
  ).length;
  const unavailableCountBefore = entries.filter(
    (entry) => entry.beforeKind === "unavailable",
  ).length;
  const unavailableCountAfter = entries.filter(
    (entry) => entry.unavailableCheck,
  ).length;
  const stillNeedsCheckCount = entries.filter(
    (entry) => entry.stillNeedsCheck,
  ).length;

  return Object.freeze({
    granted: false,
    warningCount,
    organizationsWithWarnings,
    conflictCountBefore,
    conflictCountAfter,
    unavailableCountBefore,
    unavailableCountAfter,
    stillNeedsCheckCount,
    entries,
    beforeView,
    retryReview,
    afterView,
    view: buildView(
      entries,
      warningCount,
      organizationsWithWarnings,
      conflictCountBefore,
      conflictCountAfter,
      unavailableCountBefore,
      unavailableCountAfter,
      stillNeedsCheckCount,
    ),
  });
}

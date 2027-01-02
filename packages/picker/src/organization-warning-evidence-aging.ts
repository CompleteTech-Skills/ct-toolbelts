/**
 * Read-only picker section showing which organization membership warnings still
 * depend on an earlier check when only part of a review has been repeated.
 * Combines the existing overview and retry review results using explicit batch
 * membership, without inferring membership from elapsed time or from an
 * organization name.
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
  organizationMembershipOverview,
  type OrganizationMembershipFact,
} from "./organization-membership-overview.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type OrganizationWarningEvidenceAge =
  "checked-again" | "carried-forward" | "never-checked";

export type OrganizationWarningOverviewMembership = Membership | "none";

export type OrganizationWarningEvidenceAgingEntry = {
  readonly login: string;
  readonly recorded: OwnOrganization["membership"];
  readonly overviewMembership: OrganizationWarningOverviewMembership;
  readonly retryStatus: OrganizationCheckRetryStatus;
  readonly aging: OrganizationWarningEvidenceAge;
  readonly stillDependsOnEarlierCheck: boolean;
  readonly stillNeedsCheck: boolean;
  readonly warning: string | null;
  readonly message: string;
};

export type OrganizationWarningEvidenceAging = {
  readonly granted: false;
  readonly entries: readonly OrganizationWarningEvidenceAgingEntry[];
  readonly checkedAgain: readonly OrganizationWarningEvidenceAgingEntry[];
  readonly carriedForward: readonly OrganizationWarningEvidenceAgingEntry[];
  readonly neverChecked: readonly OrganizationWarningEvidenceAgingEntry[];
  readonly dependsOnEarlierCheck: readonly OrganizationWarningEvidenceAgingEntry[];
  readonly overview: PickerView;
  readonly retryReview: OrganizationCheckRetryReview;
  readonly section: ViewElement;
  readonly view: PickerView;
};

export type OrganizationWarningEvidenceAgingInput = {
  readonly organizations?: readonly OwnOrganization[];
  readonly initialFacts?: readonly OrganizationMembershipFact[];
  readonly retryOutcomes?: readonly OrganizationCheckRetryOutcome[];
  /**
   * Explicit logins belonging to the repeated batch. When provided, only
   * outcomes for logins listed here count as fresh evidence. When omitted, the
   * explicit batch membership is the set of valid logins in retryOutcomes.
   */
  readonly retriedBatchLogins?: readonly string[];
  /**
   * Optional earlier aging result used to keep carried-forward status across
   * multiple partial passes. Because removed organizations are absent from a
   * pass's entries, a removed and reintroduced name starts as never checked.
   */
  readonly previous?: OrganizationWarningEvidenceAging;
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

function recordedLabel(membership: OwnOrganization["membership"]): string {
  return membership === "confirmed" ? "confirmed" : "unchecked";
}

function agingLabel(aging: OrganizationWarningEvidenceAge): string {
  switch (aging) {
    case "checked-again":
      return "checked again";
    case "carried-forward":
      return "carried forward";
    case "never-checked":
      return "never checked";
  }
}

function resolveOverviewMembership(
  facts: readonly OrganizationMembershipFact[],
  login: string,
): OrganizationWarningOverviewMembership {
  let sawAny = false;
  let sawMember = false;
  let sawUnavailable = false;
  for (const fact of facts) {
    if (normalizedLogin(fact.login) !== login) continue;
    sawAny = true;
    const state: unknown = fact.membership;
    if (state === "not-member") return "not-member";
    if (state === "member") {
      sawMember = true;
    } else {
      sawUnavailable = true;
    }
  }
  if (!sawAny) return "none";
  return sawMember && !sawUnavailable ? "member" : "unavailable";
}

function freezeNode(node: ViewNode): ViewNode {
  if (typeof node === "string") return node;
  const children = Object.freeze(node.children.map(freezeNode));
  const attrs = Object.freeze({ ...node.attrs });
  return Object.freeze({ tag: node.tag, attrs, children });
}

function freezeElement(element: ViewElement): ViewElement {
  return freezeNode(element) as ViewElement;
}

function extractCoverageSection(overview: PickerView): ViewElement | null {
  for (const node of overview.body) {
    if (typeof node === "string" || node.tag !== "section") continue;
    const firstChild = node.children[0];
    if (
      typeof firstChild !== "string" &&
      firstChild?.tag === "h2" &&
      firstChild.children[0] === "Review batch coverage"
    ) {
      return freezeElement(node);
    }
  }
  return null;
}

function warningForEntry(
  recorded: OwnOrganization["membership"],
  overviewMembership: OrganizationWarningOverviewMembership,
  retryStatus: OrganizationCheckRetryStatus,
  retryWarning: string | null,
  aging: OrganizationWarningEvidenceAge,
): string | null {
  if (aging === "checked-again") {
    return retryWarning;
  }
  if (aging === "never-checked") {
    return recorded === "confirmed"
      ? "GitHub membership could not be checked because no observation was supplied in the overview or repeated batch. This organization remains marked with previously confirmed membership; no marking was changed."
      : "GitHub membership could not be checked because no observation was supplied in the overview or repeated batch (unchecked). It remains marked without confirmed membership.";
  }
  if (overviewMembership === "not-member") {
    return recorded === "unchecked"
      ? "Carried forward from an earlier check: GitHub reports that the user is not a member of this organization (unchecked). Review whether to remove this mark; no marking was changed."
      : "Carried forward from an earlier check: GitHub reports that the user is not a member of this organization. Review whether to remove this mark; no marking was changed.";
  }
  if (overviewMembership === "unavailable") {
    return recorded === "confirmed"
      ? "Carried forward from an earlier check: GitHub membership could not be checked. This organization remains marked with previously confirmed membership; no marking was changed."
      : "Carried forward from an earlier check: GitHub membership could not be checked (unchecked). It remains marked without confirmed membership.";
  }
  return recorded === "unchecked"
    ? "Carried forward from an earlier check: the earlier check confirmed membership, but the saved mark is still unchecked because this read-only review does not change markings."
    : null;
}

function messageForEntry(
  login: string,
  recorded: OwnOrganization["membership"],
  overviewMembership: OrganizationWarningOverviewMembership,
  retryStatus: OrganizationCheckRetryStatus,
  aging: OrganizationWarningEvidenceAge,
): string {
  const saved = recordedLabel(recorded);
  const label = agingLabel(aging);
  if (aging === "checked-again") {
    return `${login} (${label}): recorded ${saved}; earlier ${overviewMembership}; retry ${retryStatus}. Fresh evidence came from the explicit repeated batch.`;
  }
  if (aging === "carried-forward") {
    return `${login} (${label}): recorded ${saved}; earlier ${overviewMembership}; retry ${retryStatus}. Still depends on an earlier check.`;
  }
  return `${login} (${label}): recorded ${saved}; earlier ${overviewMembership}; retry ${retryStatus}. No check has been supplied for this organization.`;
}

function renderGroup(
  heading: string,
  emptyText: string,
  entries: readonly OrganizationWarningEvidenceAgingEntry[],
): ViewElement {
  if (entries.length === 0) {
    return freezeElement(
      el("section", {}, el("h3", {}, heading), el("p", {}, emptyText)),
    );
  }
  return freezeElement(
    el(
      "section",
      {},
      el("h3", {}, heading),
      el(
        "ul",
        {},
        ...entries.map((entry) => {
          const children: ViewNode[] = [
            el("strong", {}, entry.login),
            ` — ${agingLabel(entry.aging)}. Recorded: ${recordedLabel(entry.recorded)}; earlier: ${entry.overviewMembership}; retry: ${entry.retryStatus}.`,
          ];
          if (entry.warning !== null) {
            children.push(" ", entry.warning);
          }
          return el("li", {}, ...children);
        }),
      ),
    ),
  );
}

function buildSection(
  entries: readonly OrganizationWarningEvidenceAgingEntry[],
  checkedAgain: readonly OrganizationWarningEvidenceAgingEntry[],
  carriedForward: readonly OrganizationWarningEvidenceAgingEntry[],
  neverChecked: readonly OrganizationWarningEvidenceAgingEntry[],
  coverageSection: ViewElement | null,
): ViewElement {
  const children: ViewNode[] = [
    el("h2", {}, "Organization warning evidence aging"),
    el(
      "p",
      {},
      "This read-only review does not sign in, save settings, call GitHub, or change markings. Membership is not inferred from elapsed time or from an organization name.",
    ),
  ];

  if (coverageSection !== null) {
    children.push(coverageSection);
  }

  if (entries.length === 0) {
    children.push(
      el(
        "p",
        {},
        "No organizations are marked as yours. No provider is automatically considered your own.",
      ),
    );
    return freezeElement(el("section", {}, ...children));
  }

  children.push(
    el(
      "p",
      {},
      "New downloads and updates can follow your organization approval choice only when this organization is marked.",
    ),
    renderGroup(
      "Checked again",
      "No organizations were checked again in the repeated batch.",
      checkedAgain,
    ),
    renderGroup(
      "Carried forward",
      "No organizations are carried forward from an earlier check.",
      carriedForward,
    ),
    renderGroup(
      "Never checked",
      "No organizations are never checked.",
      neverChecked,
    ),
  );

  return freezeElement(el("section", {}, ...children));
}

function buildView(
  entries: readonly OrganizationWarningEvidenceAgingEntry[],
  checkedAgain: readonly OrganizationWarningEvidenceAgingEntry[],
  carriedForward: readonly OrganizationWarningEvidenceAgingEntry[],
  neverChecked: readonly OrganizationWarningEvidenceAgingEntry[],
  section: ViewElement,
): PickerView {
  if (entries.length === 0) {
    const emptyMessage =
      "No organizations are marked as yours. No provider is automatically considered your own.";
    return Object.freeze({
      title: "Organization warning evidence aging",
      body: Object.freeze([section]),
      announcement: emptyMessage,
    });
  }

  const announcement =
    `Reviewed ${entries.length} ${entries.length === 1 ? "organization" : "organizations"}: ` +
    `${checkedAgain.length} checked again, ${carriedForward.length} carried forward, ` +
    `${neverChecked.length} never checked.`;

  return Object.freeze({
    title: "Organization warning evidence aging",
    body: Object.freeze([section]),
    announcement,
  });
}

/**
 * Combine the existing organization membership overview and retry review into
 * a frozen, read-only evidence-aging view using explicit batch membership.
 */
export function reviewOrganizationWarningEvidenceAging(
  input: OrganizationWarningEvidenceAgingInput = {},
): OrganizationWarningEvidenceAging {
  const organizations = input.organizations ?? noOrganizations;
  const initialFacts = input.initialFacts ?? [];
  const retryOutcomes = input.retryOutcomes ?? [];

  const explicitBatchLogins =
    input.retriedBatchLogins !== undefined
      ? new Set(
          input.retriedBatchLogins
            .map((login) => normalizedLogin(login))
            .filter((login): login is string => login !== null),
        )
      : null;

  const scopedRetryOutcomes =
    explicitBatchLogins === null
      ? retryOutcomes
      : retryOutcomes.filter((outcome) => {
          const login = normalizedLogin(outcome.login);
          return login !== null && explicitBatchLogins.has(login);
        });

  const normalizedOrganizations: OwnOrganization[] = [];
  const recordedByLogin = new Map<string, OwnOrganization["membership"]>();
  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const previous = recordedByLogin.get(login);
    if (previous === undefined) {
      recordedByLogin.set(login, organization.membership);
      normalizedOrganizations.push({
        login,
        membership: organization.membership,
      });
    } else if (
      previous === "unchecked" ||
      organization.membership === "unchecked"
    ) {
      recordedByLogin.set(login, "unchecked");
    }
  }

  const dedupedOrganizations = [...recordedByLogin.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([login, membership]) => ({ login, membership }));

  const overview = organizationMembershipOverview(
    dedupedOrganizations,
    initialFacts,
  );
  const retryReview = reviewOrganizationCheckRetries(
    dedupedOrganizations,
    scopedRetryOutcomes,
  );

  const previousByLogin = new Map<
    string,
    OrganizationWarningEvidenceAgingEntry
  >();
  if (input.previous !== undefined) {
    for (const entry of input.previous.entries) {
      const login = normalizedLogin(entry.login);
      if (login !== null) {
        previousByLogin.set(login, entry);
      }
    }
  }

  const retryByLogin = new Map(
    retryReview.entries.map((entry) => [entry.login, entry]),
  );

  const entries = Object.freeze(
    dedupedOrganizations.map(({ login, membership: recorded }) => {
      const retryEntry = retryByLogin.get(login);
      const retryStatus: OrganizationCheckRetryStatus =
        retryEntry?.status ?? "not-retried";
      const currentOverviewMembership = resolveOverviewMembership(
        initialFacts,
        login,
      );
      const previousEntry = previousByLogin.get(login);
      const hasCurrentOverview = currentOverviewMembership !== "none";
      const carriedFromPrevious =
        previousEntry !== undefined &&
        (previousEntry.aging === "checked-again" ||
          previousEntry.aging === "carried-forward");
      const overviewMembership: OrganizationWarningOverviewMembership =
        hasCurrentOverview
          ? currentOverviewMembership
          : carriedFromPrevious
            ? previousEntry.retryStatus === "confirmed"
              ? "member"
              : previousEntry.retryStatus === "not-member"
                ? "not-member"
                : previousEntry.retryStatus === "unavailable"
                  ? "unavailable"
                  : previousEntry.overviewMembership
            : "none";

      let aging: OrganizationWarningEvidenceAge;
      if (retryStatus !== "not-retried") {
        aging = "checked-again";
      } else if (hasCurrentOverview || carriedFromPrevious) {
        aging = "carried-forward";
      } else {
        aging = "never-checked";
      }

      const stillDependsOnEarlierCheck = aging === "carried-forward";
      const stillNeedsCheck =
        aging === "never-checked"
          ? recorded === "unchecked"
          : (retryEntry?.stillNeedsCheck ?? false) ||
            (aging === "carried-forward" &&
              overviewMembership === "unavailable");

      const warning = warningForEntry(
        recorded,
        overviewMembership,
        retryStatus,
        retryEntry?.warning ?? null,
        aging,
      );
      const message = messageForEntry(
        login,
        recorded,
        overviewMembership,
        retryStatus,
        aging,
      );

      return Object.freeze({
        login,
        recorded,
        overviewMembership,
        retryStatus,
        aging,
        stillDependsOnEarlierCheck,
        stillNeedsCheck,
        warning,
        message,
      });
    }),
  );

  const checkedAgain = Object.freeze(
    entries.filter((entry) => entry.aging === "checked-again"),
  );
  const carriedForward = Object.freeze(
    entries.filter((entry) => entry.aging === "carried-forward"),
  );
  const neverChecked = Object.freeze(
    entries.filter((entry) => entry.aging === "never-checked"),
  );
  const dependsOnEarlierCheck = Object.freeze(
    entries.filter((entry) => entry.stillDependsOnEarlierCheck),
  );

  const section = buildSection(
    entries,
    checkedAgain,
    carriedForward,
    neverChecked,
    extractCoverageSection(overview),
  );
  const view = buildView(
    entries,
    checkedAgain,
    carriedForward,
    neverChecked,
    section,
  );

  return Object.freeze({
    granted: false,
    entries,
    checkedAgain,
    carriedForward,
    neverChecked,
    dependsOnEarlierCheck,
    overview,
    retryReview,
    section,
    view,
  });
}

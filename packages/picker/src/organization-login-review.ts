/**
 * Read-only organization membership review that pairs each canonical login from
 * the organization model with an optional caller-supplied display label while
 * retaining membership outcomes throughout list review and label refreshes.
 * Never signs in, writes settings, marks organizations, or grants permissions.
 */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION =
  "organization-login-review-select";

export type OrganizationLabelKind = "missing" | "unique" | "shared";

export type OrganizationLoginContextEntry = {
  readonly login: string;
  readonly suppliedLogins: readonly string[];
  readonly membership: OwnOrganization["membership"];
  readonly hasUncheckedMembership: boolean;
  readonly displayLabel: string | null;
  readonly labelKind: OrganizationLabelKind;
  readonly renamedFrom: string | null;
  readonly labelChanged: boolean;
  readonly sharedWith: readonly string[];
  readonly warning: string | null;
  readonly statusSummary: string;
};

export type OrganizationLoginReviewInput = {
  readonly organizations?: readonly OwnOrganization[];
  readonly labelsByLogin?: Readonly<Record<string, string | undefined>>;
};

export type OrganizationLoginReviewOptions = {
  readonly selectedLogin?: string | null;
};

export type OrganizationLoginReviewState = {
  readonly readOnly: true;
  readonly signsIn: false;
  readonly savesSettings: false;
  readonly changesPermissions: false;
  readonly entries: readonly OrganizationLoginContextEntry[];
  readonly ignoredInvalidCount: number;
  readonly uncheckedCount: number;
  readonly confirmedCount: number;
  readonly missingLabelCount: number;
  readonly sharedLabelCount: number;
  readonly renamedLabelCount: number;
  readonly selectedLogin: string | null;
  readonly view: PickerView;
};

export type OrganizationLoginReviewRefreshResult = {
  readonly state: OrganizationLoginReviewState;
  readonly labelsOnlyChanged: boolean;
  readonly membershipChanged: boolean;
  readonly organizationSetChanged: boolean;
  readonly renamedLogins: readonly string[];
  readonly warningBindingPreserved: boolean;
};

type GroupedOrganization = {
  readonly login: string;
  readonly suppliedLogins: string[];
  membership: OwnOrganization["membership"];
};

const UNSAFE_TEXT_PATTERN =
  /[\p{Cc}\u061c\u180e\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu;
const NON_DISPLAYING_LABEL_PATTERN =
  /[\p{Cf}\p{Z}\p{M}\u115f\u1160\u3164\uffa0]/gu;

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

function cleanDisplayLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(UNSAFE_TEXT_PATTERN, "").trim();
  const meaningfulText = cleaned.replace(NON_DISPLAYING_LABEL_PATTERN, "");
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(meaningfulText) ? cleaned : null;
}

function normalizedLabelKey(label: string): string {
  return label.replace(/\s+/g, " ").toLowerCase();
}

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function normalizeLabelsMap(
  labelsByLogin: Readonly<Record<string, string | undefined>> | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  if (labelsByLogin === undefined) return map;
  for (const [rawLogin, rawLabel] of Object.entries(labelsByLogin)) {
    const login = normalizedLogin(rawLogin);
    if (login === null) continue;
    const cleaned = cleanDisplayLabel(rawLabel);
    if (cleaned === null) continue;
    if (!map.has(login)) {
      map.set(login, cleaned);
    }
  }
  return map;
}

function groupByNormalizedLogin(organizations: readonly OwnOrganization[]): {
  groups: GroupedOrganization[];
  ignoredInvalidCount: number;
} {
  const byLogin = new Map<string, GroupedOrganization>();
  const order: GroupedOrganization[] = [];
  let ignoredInvalidCount = 0;

  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    if (login === null) {
      ignoredInvalidCount += 1;
      continue;
    }
    const existing = byLogin.get(login);
    if (existing === undefined) {
      const group: GroupedOrganization = {
        login,
        suppliedLogins: [organization.login],
        membership:
          organization.membership === "confirmed" ? "confirmed" : "unchecked",
      };
      byLogin.set(login, group);
      order.push(group);
      continue;
    }
    if (!existing.suppliedLogins.includes(organization.login)) {
      existing.suppliedLogins.push(organization.login);
    }
    // Fail closed: any unchecked variant keeps the grouped membership unchecked.
    if (organization.membership !== "confirmed") {
      existing.membership = "unchecked";
    }
  }

  return { groups: order, ignoredInvalidCount };
}

function warningFor(
  login: string,
  membership: OwnOrganization["membership"],
): string | null {
  if (membership === "confirmed") return null;
  return `GitHub membership for ${login} could not be checked (unchecked).`;
}

function labelPhrase(entry: {
  readonly displayLabel: string | null;
  readonly labelKind: OrganizationLabelKind;
  readonly renamedFrom: string | null;
  readonly sharedWith: readonly string[];
}): string {
  const parts: string[] = [];
  if (entry.displayLabel === null) {
    parts.push("no display label supplied");
    if (entry.renamedFrom !== null) {
      parts.push(`label removed (was "${entry.renamedFrom}")`);
    }
  } else {
    parts.push(`display label "${entry.displayLabel}"`);
    if (entry.labelKind === "shared") {
      parts.push(`shared with ${entry.sharedWith.join(", ")}`);
    }
    if (entry.renamedFrom !== null) {
      parts.push(`renamed from "${entry.renamedFrom}"`);
    }
  }
  return parts.join("; ");
}

function countText(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function buildView(
  entries: readonly OrganizationLoginContextEntry[],
  selectedLogin: string | null,
  counts: {
    readonly uncheckedCount: number;
    readonly missingLabelCount: number;
    readonly sharedLabelCount: number;
    readonly renamedLabelCount: number;
  },
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Each organization is grouped only by its normalized login. Display labels are optional context and never determine identity or membership.",
    ),
  ];

  if (entries.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No organizations are marked as yours. No provider is automatically considered your own.",
      ),
    );
    return {
      title: "Organization login review",
      body,
      announcement:
        "No organizations are marked as yours. No provider is automatically considered your own.",
    };
  }

  for (const entry of entries) {
    const selected = entry.login === selectedLogin;
    const headingText = `${entry.login} — ${labelPhrase(entry)}`;
    const sectionChildren: ViewNode[] = [
      el("h2", {}, headingText),
      el(
        "p",
        {},
        entry.warning !== null
          ? `Warning: ${entry.warning}`
          : `GitHub membership for ${entry.login} was confirmed.`,
      ),
    ];

    if (entry.suppliedLogins.length > 1) {
      sectionChildren.push(
        el(
          "p",
          {},
          `Grouped login variants: ${entry.suppliedLogins.join(", ")}.`,
        ),
      );
    }

    if (entry.labelKind === "shared") {
      sectionChildren.push(
        el(
          "p",
          {},
          `Shared label warning: "${entry.displayLabel}" is also used by ${entry.sharedWith.join(", ")}. Confirm the canonical login (${entry.login}).`,
        ),
      );
    }

    if (entry.labelKind === "missing") {
      sectionChildren.push(
        el(
          "p",
          {},
          `Missing label: no caller-supplied display label is present for ${entry.login}.`,
        ),
      );
    }

    if (entry.renamedFrom !== null) {
      const boundText =
        entry.warning !== null
          ? `The warning and membership outcome remain bound to ${entry.login}.`
          : `The membership outcome remains bound to ${entry.login}.`;
      sectionChildren.push(
        el(
          "p",
          {},
          entry.displayLabel !== null
            ? `Renamed display label: "${entry.renamedFrom}" changed to "${entry.displayLabel}" for ${entry.login}. ${boundText}`
            : `Display label removed: "${entry.renamedFrom}" is no longer supplied for ${entry.login}. ${boundText}`,
        ),
      );
    }

    sectionChildren.push(
      actionForm(
        ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION,
        { organization: entry.login },
        el(
          "button",
          {
            type: "submit",
            id: `select-${entry.login}`,
            ...(selected ? { "aria-current": "true" } : {}),
          },
          selected ? `Selected: ${entry.login}` : `Select ${entry.login}`,
        ),
      ),
    );

    body.push(
      el(
        "section",
        {
          "data-login": entry.login,
          "data-label-kind": entry.labelKind,
          "data-membership": entry.membership,
        },
        ...sectionChildren,
      ),
    );
  }

  const summaryParts = [
    countText(entries.length, "organization", "organizations"),
    `${counts.uncheckedCount} unchecked`,
    `${counts.missingLabelCount} missing label`,
    `${counts.sharedLabelCount} shared label`,
  ];
  if (counts.renamedLabelCount > 0) {
    summaryParts.push(`${counts.renamedLabelCount} renamed label`);
  }

  return {
    title: "Organization login review",
    body,
    announcement: `Showing ${summaryParts.join(", ")}.`,
  };
}

function buildState(
  input: OrganizationLoginReviewInput | undefined,
  previous: OrganizationLoginReviewState | undefined,
  requestedSelectedLogin: string | null,
): OrganizationLoginReviewState {
  const organizations = input?.organizations ?? noOrganizations;
  const labels = normalizeLabelsMap(input?.labelsByLogin);
  const { groups, ignoredInvalidCount } = groupByNormalizedLogin(organizations);

  const previousByLogin = new Map<string, OrganizationLoginContextEntry>();
  if (previous !== undefined) {
    for (const entry of previous.entries) {
      previousByLogin.set(entry.login, entry);
    }
  }

  // Group distinct canonical logins by normalized display label.
  const loginsByLabelKey = new Map<string, string[]>();
  for (const group of groups) {
    const label = labels.get(group.login) ?? null;
    if (label === null) continue;
    const key = normalizedLabelKey(label);
    const bucket = loginsByLabelKey.get(key);
    if (bucket === undefined) {
      loginsByLabelKey.set(key, [group.login]);
    } else {
      bucket.push(group.login);
    }
  }

  const entries: OrganizationLoginContextEntry[] = groups.map((group) => {
    const displayLabel = labels.get(group.login) ?? null;
    const sharedWith =
      displayLabel === null
        ? []
        : (loginsByLabelKey.get(normalizedLabelKey(displayLabel)) ?? []).filter(
            (other) => other !== group.login,
          );
    const labelKind: OrganizationLabelKind =
      displayLabel === null
        ? "missing"
        : sharedWith.length > 0
          ? "shared"
          : "unique";

    const prior = previousByLogin.get(group.login);
    const priorLabel = prior?.displayLabel ?? null;
    const labelChanged = prior !== undefined && priorLabel !== displayLabel;
    const renamedFrom =
      prior !== undefined && priorLabel !== null && priorLabel !== displayLabel
        ? priorLabel
        : null;

    const warning = warningFor(group.login, group.membership);
    const statusSummary = `${group.login} (${labelPhrase({
      displayLabel,
      labelKind,
      renamedFrom,
      sharedWith,
    })}) — ${
      group.membership === "confirmed"
        ? "GitHub membership confirmed."
        : "GitHub membership could not be checked (unchecked)."
    }`;

    return Object.freeze({
      login: group.login,
      suppliedLogins: Object.freeze([...group.suppliedLogins]),
      membership: group.membership,
      hasUncheckedMembership: group.membership === "unchecked",
      displayLabel,
      labelKind,
      renamedFrom,
      labelChanged,
      sharedWith: Object.freeze(sharedWith),
      warning,
      statusSummary,
    });
  });

  const uncheckedCount = entries.filter(
    (entry) => entry.membership === "unchecked",
  ).length;
  const confirmedCount = entries.length - uncheckedCount;
  const missingLabelCount = entries.filter(
    (entry) => entry.labelKind === "missing",
  ).length;
  const sharedLabelCount = entries.filter(
    (entry) => entry.labelKind === "shared",
  ).length;
  const renamedLabelCount = entries.filter(
    (entry) => entry.renamedFrom !== null,
  ).length;

  const requested = normalizedLogin(requestedSelectedLogin);
  const selectedLogin =
    requested !== null && entries.some((entry) => entry.login === requested)
      ? requested
      : entries.length > 0
        ? entries[0].login
        : null;

  return Object.freeze({
    readOnly: true as const,
    signsIn: false as const,
    savesSettings: false as const,
    changesPermissions: false as const,
    entries: Object.freeze(entries),
    ignoredInvalidCount,
    uncheckedCount,
    confirmedCount,
    missingLabelCount,
    sharedLabelCount,
    renamedLabelCount,
    selectedLogin,
    view: buildView(entries, selectedLogin, {
      uncheckedCount,
      missingLabelCount,
      sharedLabelCount,
      renamedLabelCount,
    }),
  });
}

/** Build a read-only organization review pairing canonical logins with optional labels. */
export function createOrganizationLoginReview(
  input: OrganizationLoginReviewInput = {},
  options: OrganizationLoginReviewOptions = {},
): OrganizationLoginReviewState {
  return buildState(input, undefined, options.selectedLogin ?? null);
}

/**
 * Refresh the organization login review against updated organizations or labels.
 * Grouping and warning bindings always stay keyed by canonical normalized login,
 * so changing labels alone never reassigns an organization warning.
 */
export function refreshOrganizationLoginReview(
  previous: OrganizationLoginReviewState,
  input: OrganizationLoginReviewInput = {},
): OrganizationLoginReviewRefreshResult {
  const state = buildState(input, previous, previous.selectedLogin);

  const prevByLogin = new Map(
    previous.entries.map((entry) => [entry.login, entry]),
  );
  const nextByLogin = new Map(
    state.entries.map((entry) => [entry.login, entry]),
  );

  const organizationSetChanged =
    prevByLogin.size !== nextByLogin.size ||
    [...prevByLogin.keys()].some((login) => !nextByLogin.has(login));

  let membershipChanged = false;
  let anyLabelChanged = false;
  const renamedLogins: string[] = [];
  let warningBindingPreserved = true;

  for (const next of state.entries) {
    const prev = prevByLogin.get(next.login);
    if (prev === undefined) continue;
    if (prev.membership !== next.membership) {
      membershipChanged = true;
    }
    if (prev.displayLabel !== next.displayLabel) {
      anyLabelChanged = true;
    }
    if (next.renamedFrom !== null) {
      renamedLogins.push(next.login);
    }
    if (
      prev.membership === "unchecked" &&
      (next.membership !== "unchecked" || next.warning !== prev.warning)
    ) {
      warningBindingPreserved = false;
    }
  }

  return Object.freeze({
    state,
    labelsOnlyChanged:
      !organizationSetChanged && !membershipChanged && anyLabelChanged,
    membershipChanged,
    organizationSetChanged,
    renamedLogins: Object.freeze(renamedLogins),
    warningBindingPreserved,
  });
}

/** Apply a read-only selection action without modifying organization data or permissions. */
export function handleOrganizationLoginReviewAction(
  values: ActionValues,
  previous: OrganizationLoginReviewState,
): OrganizationLoginReviewState {
  if (
    singleValue(values, "action") !== ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION
  ) {
    return previous;
  }
  const requested = normalizedLogin(singleValue(values, "organization"));
  if (
    requested === null ||
    !previous.entries.some((entry) => entry.login === requested)
  ) {
    return previous;
  }
  return Object.freeze({
    ...previous,
    selectedLogin: requested,
    view: buildView(previous.entries, requested, {
      uncheckedCount: previous.uncheckedCount,
      missingLabelCount: previous.missingLabelCount,
      sharedLabelCount: previous.sharedLabelCount,
      renamedLabelCount: previous.renamedLabelCount,
    }),
  });
}

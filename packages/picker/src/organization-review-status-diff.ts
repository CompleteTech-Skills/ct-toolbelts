/** Read-only picker section explaining changes between two marked-organization lists. */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export const ORGANIZATION_REVIEW_STATUS_DIFF_WARNING =
  "GitHub membership could not be checked. This organization is marked without confirmed membership.";

export type OrganizationReviewStatusDiff = {
  readonly added: readonly OwnOrganization[];
  readonly removed: readonly OwnOrganization[];
  readonly confirmed: readonly string[];
  readonly becameUnchecked: readonly string[];
  readonly stillUnchecked: readonly string[];
  readonly unchangedConfirmed: readonly string[];
  readonly remainingUnchecked: readonly string[];
  readonly hasChanges: boolean;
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

function indexOrganizations(
  list: readonly OwnOrganization[],
): Map<string, OwnOrganization["membership"]> {
  const map = new Map<string, OwnOrganization["membership"]>();
  for (const organization of list) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const existing = map.get(login);
    if (existing === undefined) {
      map.set(login, organization.membership);
    } else if (
      existing === "confirmed" &&
      organization.membership === "unchecked"
    ) {
      // If a snapshot contains conflicting duplicates, avoid overstating confirmation.
      map.set(login, "unchecked");
    }
  }
  return map;
}

function freezeEntries(
  entries: readonly OwnOrganization[],
): readonly OwnOrganization[] {
  return Object.freeze(
    entries.map((entry) =>
      Object.freeze({ login: entry.login, membership: entry.membership }),
    ),
  );
}

/**
 * Compare two supplied lists of marked organizations without mutating inputs.
 * Logins are normalized consistently with own-organization rules, so order or
 * capitalization differences alone are never reported as additions or removals.
 */
export function diffOrganizationReviewStatus(
  before: readonly OwnOrganization[] = noOrganizations,
  after: readonly OwnOrganization[] = noOrganizations,
): OrganizationReviewStatusDiff {
  const previous = indexOrganizations(before);
  const current = indexOrganizations(after);

  const added: OwnOrganization[] = [];
  const removed: OwnOrganization[] = [];
  const confirmed: string[] = [];
  const becameUnchecked: string[] = [];
  const stillUnchecked: string[] = [];
  const unchangedConfirmed: string[] = [];
  const remainingUnchecked: string[] = [];

  const allLogins = [
    ...new Set([...previous.keys(), ...current.keys()]),
  ].sort();

  for (const login of allLogins) {
    const beforeState = previous.get(login);
    const afterState = current.get(login);

    if (afterState === "unchecked") {
      remainingUnchecked.push(login);
    }

    if (beforeState === undefined && afterState !== undefined) {
      added.push({ login, membership: afterState });
    } else if (beforeState !== undefined && afterState === undefined) {
      removed.push({ login, membership: beforeState });
    } else if (beforeState !== undefined && afterState !== undefined) {
      if (beforeState === "unchecked" && afterState === "confirmed") {
        confirmed.push(login);
      } else if (beforeState === "confirmed" && afterState === "unchecked") {
        becameUnchecked.push(login);
      } else if (afterState === "unchecked") {
        stillUnchecked.push(login);
      } else {
        unchangedConfirmed.push(login);
      }
    }
  }

  return Object.freeze({
    added: freezeEntries(added),
    removed: freezeEntries(removed),
    confirmed: Object.freeze(confirmed),
    becameUnchecked: Object.freeze(becameUnchecked),
    stillUnchecked: Object.freeze(stillUnchecked),
    unchangedConfirmed: Object.freeze(unchangedConfirmed),
    remainingUnchecked: Object.freeze(remainingUnchecked),
    hasChanges:
      added.length > 0 ||
      removed.length > 0 ||
      confirmed.length > 0 ||
      becameUnchecked.length > 0,
  });
}

function membershipLabel(membership: OwnOrganization["membership"]): string {
  return membership === "confirmed"
    ? "membership confirmed"
    : "unchecked (membership could not be checked)";
}

function renderEntryGroup(
  heading: string,
  items: readonly ViewElement[],
): ViewElement {
  return el("div", {}, el("h3", {}, heading), el("ul", {}, ...items));
}

function buildAnnouncement(
  diff: OrganizationReviewStatusDiff,
  isEmptyBoth: boolean,
): string {
  if (isEmptyBoth) {
    return "No organizations are marked as yours in either snapshot. No provider is automatically considered your own.";
  }

  const parts: string[] = [];
  if (!diff.hasChanges) {
    parts.push("No organization list or membership status changes.");
  } else {
    const changeParts: string[] = [];
    if (diff.added.length > 0)
      changeParts.push(`${diff.added.length} newly listed`);
    if (diff.removed.length > 0)
      changeParts.push(`${diff.removed.length} removed`);
    if (diff.confirmed.length > 0) {
      changeParts.push(`${diff.confirmed.length} newly confirmed`);
    }
    if (diff.becameUnchecked.length > 0) {
      changeParts.push(
        `${diff.becameUnchecked.length} changed back to unchecked`,
      );
    }
    parts.push(`Organization status changes: ${changeParts.join(", ")}.`);
  }

  if (diff.remainingUnchecked.length > 0) {
    parts.push(
      `${diff.remainingUnchecked.length} ${diff.remainingUnchecked.length === 1 ? "entry remains" : "entries remain"} unchecked.`,
    );
  }
  return parts.join(" ");
}

/** Build a read-only picker section summarizing differences between two snapshots. */
export function organizationReviewStatusDiffSection(
  before: readonly OwnOrganization[] = noOrganizations,
  after: readonly OwnOrganization[] = noOrganizations,
): ViewElement {
  const diff = diffOrganizationReviewStatus(before, after);
  const previousCount = indexOrganizations(before).size;
  const currentCount = indexOrganizations(after).size;
  const isEmptyBoth = previousCount === 0 && currentCount === 0;

  const children: ViewElement[] = [
    el("h2", {}, "Organization review status changes"),
    el(
      "p",
      {},
      "This read-only comparison explains changes between two supplied lists of organizations marked as yours. It does not contact GitHub, alter membership, persist settings, or make permission decisions.",
    ),
  ];

  if (isEmptyBoth) {
    children.push(
      el(
        "p",
        {},
        "No organizations are marked as yours in either snapshot. No provider is automatically considered your own.",
      ),
    );
    return el("section", {}, ...children);
  }

  if (!diff.hasChanges) {
    children.push(
      el(
        "p",
        {},
        "No changes detected between the supplied lists. Capitalization and order differences are not treated as additions or removals.",
      ),
    );
  } else {
    if (diff.added.length > 0) {
      children.push(
        renderEntryGroup(
          "Newly listed organizations",
          diff.added.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, entry.login),
              ` — newly listed (${membershipLabel(entry.membership)}).`,
            ),
          ),
        ),
      );
    }

    if (diff.removed.length > 0) {
      children.push(
        renderEntryGroup(
          "Removed organizations",
          diff.removed.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, entry.login),
              ` — removed (was ${membershipLabel(entry.membership)}).`,
            ),
          ),
        ),
      );
    }

    if (diff.confirmed.length > 0) {
      children.push(
        renderEntryGroup(
          "Unchanged logins now confirmed",
          diff.confirmed.map((login) =>
            el(
              "li",
              {},
              el("strong", {}, login),
              " — unchanged login; membership changed from unchecked to confirmed.",
            ),
          ),
        ),
      );
    }

    if (diff.becameUnchecked.length > 0) {
      children.push(
        renderEntryGroup(
          "Unchanged logins changed back to unchecked",
          diff.becameUnchecked.map((login) =>
            el(
              "li",
              {},
              el("strong", {}, login),
              " — unchanged login; membership changed from confirmed to unchecked.",
            ),
          ),
        ),
      );
    }
  }

  if (diff.remainingUnchecked.length > 0) {
    const addedUncheckedSet = new Set(
      diff.added
        .filter((entry) => entry.membership === "unchecked")
        .map((entry) => entry.login),
    );
    const becameUncheckedSet = new Set(diff.becameUnchecked);

    children.push(
      el(
        "div",
        {},
        el("h3", {}, "Entries remaining unchecked"),
        el("p", {}, ORGANIZATION_REVIEW_STATUS_DIFF_WARNING),
        el(
          "ul",
          {},
          ...diff.remainingUnchecked.map((login) => {
            const detail = addedUncheckedSet.has(login)
              ? "newly listed without confirmed membership."
              : becameUncheckedSet.has(login)
                ? "previously confirmed, now unchecked."
                : "unchanged and still unchecked.";
            return el("li", {}, el("strong", {}, login), ` — ${detail}`);
          }),
        ),
      ),
    );
  } else {
    children.push(
      el("p", {}, "No organizations in the updated list remain unchecked."),
    );
  }

  return el("section", {}, ...children);
}

/** Wrap the status diff section in a standalone read-only PickerView. */
export function organizationReviewStatusDiffView(
  before: readonly OwnOrganization[] = noOrganizations,
  after: readonly OwnOrganization[] = noOrganizations,
): PickerView {
  const diff = diffOrganizationReviewStatus(before, after);
  const isEmptyBoth =
    indexOrganizations(before).size === 0 &&
    indexOrganizations(after).size === 0;
  return {
    title: "Organization review status changes",
    body: [organizationReviewStatusDiffSection(before, after)],
    announcement: buildAnnouncement(diff, isEmptyBoth),
  };
}

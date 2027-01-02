/** Offline picker view giving update review change links distinct accessible names. */

import {
  buildDistinctComparisonTargets,
  type ComparisonTargetMember,
  type DistinctComparisonTarget,
  type IndividualReviewNotice,
  type NoticeReviewRow,
} from "./notice-distinct-comparison-targets.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type AccessibleChangeLink = {
  readonly key: string;
  readonly repository: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
  readonly members: readonly ComparisonTargetMember[];
  readonly accessibleName: string;
  readonly linkText: string;
};

export type NoticeChangeLinkAccessibilityResult = {
  readonly links: readonly AccessibleChangeLink[];
  readonly notices: readonly IndividualReviewNotice[];
  readonly textOnlyNotices: readonly IndividualReviewNotice[];
};

export type NoticeChangeLinkAccessibilityOptions = {
  readonly title?: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function shortVersion(value: string): string {
  if (value.startsWith("sha256:")) {
    const hex = value.slice("sha256:".length);
    return hex.length > 12 ? `sha256:${hex.slice(0, 12)}` : value;
  }
  return value.length > 12 ? value.slice(0, 12) : value;
}

function sortMembers(
  members: readonly ComparisonTargetMember[],
): readonly ComparisonTargetMember[] {
  return [...members].sort(
    (left, right) =>
      compareText(left.name, right.name) ||
      compareText(left.folder ?? "", right.folder ?? "") ||
      compareText(left.id, right.id),
  );
}

function memberLabel(member: ComparisonTargetMember): string {
  const name = safeText(member.name);
  return member.folder === null ? name : `${name} (${safeText(member.folder)})`;
}

function collidingShortVersions(
  targets: readonly DistinctComparisonTarget[],
): ReadonlySet<string> {
  const fullByShort = new Map<string, Set<string>>();
  for (const target of targets) {
    for (const version of [target.previousVersion, target.currentVersion]) {
      const short = shortVersion(version);
      const seen = fullByShort.get(short) ?? new Set<string>();
      seen.add(version);
      fullByShort.set(short, seen);
    }
  }
  const colliding = new Set<string>();
  for (const [short, fulls] of fullByShort) {
    if (fulls.size > 1) {
      colliding.add(short);
    }
  }
  return colliding;
}

function displayVersionPair(
  target: DistinctComparisonTarget,
  collisions: ReadonlySet<string>,
): readonly [string, string] {
  const prevShort = shortVersion(target.previousVersion);
  const currShort = shortVersion(target.currentVersion);
  if (
    prevShort === currShort ||
    collisions.has(prevShort) ||
    collisions.has(currShort)
  ) {
    return [target.previousVersion, target.currentVersion];
  }
  return [prevShort, currShort];
}

function buildAccessibleName(
  target: DistinctComparisonTarget,
  members: readonly ComparisonTargetMember[],
  previousLabel: string,
  currentLabel: string,
): string {
  const items = members.map(memberLabel).join(", ");
  const repository = safeText(target.repository);
  return `Compare changes for ${items} in ${repository} from ${previousLabel} to ${currentLabel}`;
}

function disambiguateAccessibleNames(
  targets: readonly DistinctComparisonTarget[],
): readonly AccessibleChangeLink[] {
  const collisions = collidingShortVersions(targets);
  const drafts = targets.map((target) => {
    const members = sortMembers(target.members);
    const [previousLabel, currentLabel] = displayVersionPair(
      target,
      collisions,
    );
    const accessibleName = buildAccessibleName(
      target,
      members,
      previousLabel,
      currentLabel,
    );
    return { target, members, accessibleName };
  });

  const counts = new Map<string, number>();
  for (const draft of drafts) {
    counts.set(
      draft.accessibleName,
      (counts.get(draft.accessibleName) ?? 0) + 1,
    );
  }

  return Object.freeze(
    drafts.map(({ target, members, accessibleName }) => {
      const finalName =
        (counts.get(accessibleName) ?? 0) > 1
          ? buildAccessibleName(
              target,
              members,
              target.previousVersion,
              target.currentVersion,
            )
          : accessibleName;
      const count = members.length;
      const linkText =
        count === 1
          ? `Compare versions for ${memberLabel(members[0])}`
          : `Compare versions for ${count} items`;
      return Object.freeze({
        key: target.key,
        repository: target.repository,
        previousVersion: target.previousVersion,
        currentVersion: target.currentVersion,
        changesUrl: target.changesUrl,
        members: Object.freeze(members),
        accessibleName: finalName,
        linkText,
      });
    }),
  );
}

/**
 * Derive accessible change links and readable text-only update warnings from
 * existing notice evidence without following links, mutating inputs, or
 * altering approval decisions.
 */
export function buildNoticeChangeLinkAccessibility(
  rows: readonly NoticeReviewRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
): NoticeChangeLinkAccessibilityResult {
  const result = buildDistinctComparisonTargets(rows, binding);
  return Object.freeze({
    links: disambiguateAccessibleNames(result.targets),
    notices: result.notices,
    textOnlyNotices: result.unlinked,
  });
}

function renderLinkItem(link: AccessibleChangeLink): ViewElement {
  const itemsText = link.members.map(memberLabel).join(", ");
  return el(
    "li",
    {},
    el("h3", {}, `${itemsText} in ${safeText(link.repository)}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, link.previousVersion),
      "; current version: ",
      el("code", {}, link.currentVersion),
      ".",
    ),
    el(
      "p",
      {},
      el(
        "a",
        {
          href: link.changesUrl,
          "aria-label": link.accessibleName,
        },
        link.linkText,
      ),
    ),
  );
}

function renderWarningNotice(item: IndividualReviewNotice): ViewElement {
  const name = safeText(item.name);
  const identity =
    item.kind === "tool" && item.server !== null
      ? `${name} on server ${safeText(item.server)}`
      : name;
  const heading =
    item.folder === null
      ? `${item.kind}: ${identity}`
      : `${item.kind}: ${identity} (${safeText(item.folder)})`;

  const children: ViewNode[] = [el("h3", {}, heading)];
  if (item.repository !== null) {
    children.push(
      el("p", {}, "Repository: ", el("code", {}, item.repository), "."),
    );
  }
  if (item.folder !== null) {
    children.push(
      el("p", {}, "Folder: ", el("code", {}, safeText(item.folder)), "."),
    );
  }
  if (item.previousVersion !== null) {
    children.push(
      el(
        "p",
        {},
        "Previous version: ",
        el("code", {}, item.previousVersion),
        "; current version: ",
        el("code", {}, item.currentVersion),
        ".",
      ),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        "Current version: ",
        el("code", {}, item.currentVersion),
        ".",
      ),
      el("p", {}, "No comparison evidence is available."),
    );
  }

  if (item.changesUrl !== null) {
    children.push(el("p", {}, "Comparison link listed above."));
  } else {
    children.push(el("p", {}, "No comparison link is available."));
  }

  if (item.kind === "tool" && item.changedFields.length > 0) {
    children.push(
      el(
        "p",
        {},
        "Changed fields: ",
        item.changedFields.map((field) => safeText(field)).join(", "),
        ".",
      ),
    );
  }

  return el("li", {}, ...children);
}

/**
 * Render a picker section listing available change links with distinct
 * accessible names alongside visible warnings for every soft-warning notice.
 */
export function noticeChangeLinkAccessibilitySection(
  rows: readonly NoticeReviewRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
  _options: NoticeChangeLinkAccessibilityOptions = {},
): ViewElement | null {
  const result = buildNoticeChangeLinkAccessibility(rows, binding);
  if (result.links.length === 0 && result.notices.length === 0) {
    return null;
  }

  const linkChildren: ViewNode[] = [el("h2", {}, "Change links")];
  if (result.links.length === 0) {
    linkChildren.push(
      el("p", {}, "No comparison links are available for this update review."),
    );
  } else {
    linkChildren.push(
      el(
        "p",
        {},
        `${result.links.length} available comparison ${result.links.length === 1 ? "link" : "links"}.`,
      ),
      el("ol", {}, ...result.links.map(renderLinkItem)),
    );
  }

  return el(
    "div",
    {},
    el("section", {}, ...linkChildren),
    el(
      "section",
      {},
      el("h2", {}, "Update warnings"),
      el("ul", {}, ...result.notices.map(renderWarningNotice)),
    ),
  );
}

/** Render a standalone offline picker view for accessible change links. */
export function noticeChangeLinkAccessibilityView(
  rows: readonly NoticeReviewRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
  options: NoticeChangeLinkAccessibilityOptions = {},
): PickerView {
  const title = options.title ?? "Update review change links";
  const result = buildNoticeChangeLinkAccessibility(rows, binding);
  const content = noticeChangeLinkAccessibilitySection(rows, binding, options);
  const body: ViewNode[] =
    content === null
      ? [
          el("h2", {}, "Change links"),
          el("p", {}, "No update notices need review."),
        ]
      : [content];

  return {
    title,
    body,
    announcement:
      result.links.length === 0
        ? "No comparison links are available."
        : `${result.links.length} available comparison ${result.links.length === 1 ? "link" : "links"}.`,
  };
}

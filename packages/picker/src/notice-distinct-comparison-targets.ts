/** Offline picker view giving one navigable list of distinct comparison links across a mixed update review. */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import {
  createUpdateNotice,
  type ChangedItem,
  type UpdateNotice,
} from "../../core/src/update-notice.ts";
import {
  bindNoticeReviewChanges,
  type NoticeReviewBinding,
  type NoticeReviewEvidence,
} from "./notice-review-binding.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const RETURN_TO_REVIEW_ACTION = "return-to-review";

export type NoticeReviewRow = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly version: string;
  readonly decision: ApprovalDecision;
};

export type ComparisonTargetMember = {
  readonly id: string;
  readonly name: string;
  readonly folder: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
};

export type DistinctComparisonTarget = {
  readonly key: string;
  readonly repository: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
  readonly members: readonly ComparisonTargetMember[];
};

export type IndividualReviewNotice = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly server: string | null;
  readonly repository: string | null;
  readonly folder: string | null;
  readonly previousVersion: string | null;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly changedFields: readonly string[];
  readonly decision: ApprovalDecision;
  readonly notice: UpdateNotice | null;
  readonly targetKey: string | null;
  readonly targetNumber: number | null;
};

export type DistinctComparisonTargetsResult = {
  readonly targets: readonly DistinctComparisonTarget[];
  readonly notices: readonly IndividualReviewNotice[];
  readonly unlinked: readonly IndividualReviewNotice[];
};

export type DistinctComparisonTargetsOptions = {
  readonly title?: string;
  readonly returnAction?: string;
  readonly returnLabel?: string;
  readonly returnHidden?: Readonly<Record<string, string>>;
};

type ValidSkillComparison = {
  readonly repository: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
};

const comparePathPattern =
  /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/compare\/([0-9a-f]{40}|[0-9a-f]{64})\.\.\.([0-9a-f]{40}|[0-9a-f]{64})$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function shortVersion(value: string): string {
  if (value.startsWith("sha256:")) {
    const hex = value.slice("sha256:".length);
    return hex.length > 12 ? `sha256:${hex.slice(0, 12)}` : value;
  }
  return value.length > 12 ? value.slice(0, 12) : value;
}

function versionPair(previous: string, current: string): [string, string] {
  const previousShort = shortVersion(previous);
  const currentShort = shortVersion(current);
  if (previousShort !== currentShort) {
    return [previousShort, currentShort];
  }
  return [previous, current];
}

function evidenceIdentityKey(evidence: NoticeReviewEvidence): string {
  const { identity } = evidence;
  return identity.kind === "skill"
    ? JSON.stringify(["skill", identity.repo, identity.path])
    : JSON.stringify(["tool", identity.server, identity.name]);
}

function skillFolderById(
  binding: NoticeReviewBinding,
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  const folders = new Map<string, string>();
  for (const entry of binding.evidence) {
    const key = evidenceIdentityKey(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (entry.identity.kind === "skill") {
      folders.set(key, safeText(entry.identity.path));
    }
  }
  const unique = new Map<string, string>();
  for (const [key, folder] of folders) {
    if (counts.get(key) === 1) {
      unique.set(key, folder);
    }
  }
  return unique;
}

function validComparison(notice: UpdateNotice): ValidSkillComparison | null {
  if (notice.kind !== "skill" || notice.changesUrl === null) return null;
  if (notice.previousVersion === notice.currentVersion) return null;

  let url: URL;
  try {
    url = new URL(notice.changesUrl);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }

  const match = url.pathname.match(comparePathPattern);
  if (match === null) return null;

  const [, owner, repo, previousVersion, currentVersion] = match;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") {
    return null;
  }
  if (
    previousVersion !== notice.previousVersion ||
    currentVersion !== notice.currentVersion
  ) {
    return null;
  }

  return {
    repository: `github.com/${owner}/${repo}`,
    previousVersion,
    currentVersion,
    changesUrl: notice.changesUrl,
  };
}

function targetKeyFor(comparison: ValidSkillComparison): string {
  return JSON.stringify([
    comparison.repository,
    comparison.previousVersion,
    comparison.currentVersion,
    comparison.changesUrl,
  ]);
}

function memberLabel(member: {
  readonly name: string;
  readonly folder: string | null;
}): string {
  const name = safeText(member.name);
  return member.folder === null ? name : `${name} (${member.folder})`;
}

function targetAccessibleLabel(
  target: DistinctComparisonTarget,
  targetNumber: number,
): string {
  const [previous, current] = versionPair(
    target.previousVersion,
    target.currentVersion,
  );
  if (target.members.length === 1) {
    return `Comparison ${targetNumber}: compare versions for ${memberLabel(target.members[0])} in ${target.repository} from ${previous} to ${current}`;
  }
  return `Comparison ${targetNumber}: compare versions for ${target.repository} from ${previous} to ${current} (${target.members.length} items)`;
}

function returnControl(options: DistinctComparisonTargetsOptions): ViewElement {
  const action = options.returnAction ?? RETURN_TO_REVIEW_ACTION;
  const label = options.returnLabel ?? "Back to update review";
  const hidden = options.returnHidden ?? {};
  return actionForm(action, hidden, el("button", { type: "submit" }, label));
}

function renderTargetRow(
  target: DistinctComparisonTarget,
  targetNumber: number,
): ViewElement {
  const count = target.members.length;
  const heading =
    count === 1
      ? `Link ${targetNumber}: ${target.repository}`
      : `Link ${targetNumber} (${count} items): ${target.repository}`;
  const linkText =
    count === 1 ? "Compare versions" : `Compare versions for ${count} items`;

  return el(
    "li",
    {},
    el("h3", {}, heading),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, target.previousVersion),
      "; current version: ",
      el("code", {}, target.currentVersion),
      ".",
    ),
    el(
      "p",
      {},
      el(
        "a",
        {
          href: target.changesUrl,
          "aria-label": targetAccessibleLabel(target, targetNumber),
        },
        linkText,
      ),
    ),
    el(
      "ul",
      {},
      ...target.members.map((member) => {
        const name = safeText(member.name);
        if (member.folder === null) {
          return el("li", {}, name);
        }
        return el("li", {}, `${name} (`, el("code", {}, member.folder), ")");
      }),
    ),
  );
}

function renderIndividualNotice(item: IndividualReviewNotice): ViewElement {
  const name = safeText(item.name);
  const identity =
    item.kind === "tool" && item.server !== null
      ? `${name} on server ${safeText(item.server)}`
      : name;
  const heading =
    item.folder === null
      ? `${item.kind}: ${identity}`
      : `${item.kind}: ${identity} (${item.folder})`;

  const details: ViewNode[] = [el("h3", {}, heading)];
  if (item.repository !== null) {
    details.push(
      el("p", {}, "Repository: ", el("code", {}, item.repository), "."),
    );
  }
  if (item.folder !== null) {
    details.push(el("p", {}, "Folder: ", el("code", {}, item.folder), "."));
  }
  if (item.previousVersion !== null) {
    details.push(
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
    details.push(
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

  if (item.targetNumber !== null) {
    details.push(
      el("p", {}, `Covered by comparison Link ${item.targetNumber} above.`),
    );
  } else if (item.previousVersion !== null) {
    details.push(el("p", {}, "No comparison is available."));
  }

  if (item.kind === "tool" && item.changedFields.length > 0) {
    details.push(
      el(
        "p",
        {},
        "Changed fields: ",
        item.changedFields.map((field) => safeText(field)).join(", "),
        ".",
      ),
    );
  }

  return el("li", {}, ...details);
}

/**
 * Derive distinct comparison destinations and individual update notices from a
 * mixed review using the existing notice bindings. Groups only identical HTTPS
 * GitHub comparison URLs; reverse ranges, different repositories, tools with
 * local field changes, and rows lacking comparison evidence stay distinct.
 * Never mutates inputs, alters policy decisions, or invents comparison URLs.
 */
export function buildDistinctComparisonTargets(
  rows: readonly NoticeReviewRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
): DistinctComparisonTargetsResult {
  if (rows === undefined || rows === null || rows.length === 0) {
    return Object.freeze({
      targets: Object.freeze([]),
      notices: Object.freeze([]),
      unlinked: Object.freeze([]),
    });
  }

  const bound: ReadonlyMap<string, ChangedItem> =
    binding === undefined || binding === null
      ? new Map<string, ChangedItem>()
      : bindNoticeReviewChanges(rows, binding);
  const folders =
    binding === undefined || binding === null
      ? new Map<string, string>()
      : skillFolderById(binding);

  const targetsByKey = new Map<
    string,
    {
      readonly key: string;
      readonly comparison: ValidSkillComparison;
      readonly targetNumber: number;
      readonly members: ComparisonTargetMember[];
    }
  >();

  const notices: IndividualReviewNotice[] = [];
  const unlinked: IndividualReviewNotice[] = [];

  for (const row of rows) {
    if (row.decision.outcome !== "soft-warning") continue;

    const changed = bound.get(row.id);
    const notice =
      changed === undefined ? null : createUpdateNotice(row.decision, changed);
    const folder =
      row.kind === "skill" && changed !== undefined
        ? (folders.get(row.id) ?? null)
        : null;
    const server =
      notice !== null
        ? notice.server
        : changed?.kind === "tool"
          ? safeText(changed.server)
          : null;
    const repository =
      changed?.kind === "skill" ? safeText(changed.repository) : null;

    let targetKey: string | null = null;
    let targetNumber: number | null = null;

    if (notice !== null) {
      const comparison = validComparison(notice);
      if (comparison !== null) {
        const key = targetKeyFor(comparison);
        let group = targetsByKey.get(key);
        if (group === undefined) {
          group = {
            key,
            comparison,
            targetNumber: targetsByKey.size + 1,
            members: [],
          };
          targetsByKey.set(key, group);
        }
        group.members.push(
          Object.freeze({
            id: row.id,
            name: safeText(notice.name),
            folder,
            previousVersion: notice.previousVersion,
            currentVersion: notice.currentVersion,
          }),
        );
        targetKey = key;
        targetNumber = group.targetNumber;
      }
    }

    const entry: IndividualReviewNotice = Object.freeze({
      id: row.id,
      kind: row.kind,
      name: notice !== null ? safeText(notice.name) : safeText(row.name),
      server,
      repository,
      folder,
      previousVersion: notice !== null ? notice.previousVersion : null,
      currentVersion: notice !== null ? notice.currentVersion : row.version,
      changesUrl:
        targetKey !== null && notice !== null ? notice.changesUrl : null,
      changedFields: notice !== null ? notice.changedFields : Object.freeze([]),
      decision: row.decision,
      notice,
      targetKey,
      targetNumber,
    });
    notices.push(entry);
    if (targetKey === null) {
      unlinked.push(entry);
    }
  }

  const targets = [...targetsByKey.values()].map(
    ({ key, comparison, members }) =>
      Object.freeze({
        key,
        repository: comparison.repository,
        previousVersion: comparison.previousVersion,
        currentVersion: comparison.currentVersion,
        changesUrl: comparison.changesUrl,
        members: Object.freeze(members),
      }),
  );

  return Object.freeze({
    targets: Object.freeze(targets),
    notices: Object.freeze(notices),
    unlinked: Object.freeze(unlinked),
  });
}

/**
 * Render one navigable section containing distinct comparison links followed by
 * individual notices (preserving previous/current versions and showing tools or
 * items without evidence without invented links) and a readable return route.
 */
export function distinctComparisonTargetsSection(
  rows: readonly NoticeReviewRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
  options: DistinctComparisonTargetsOptions = {},
): ViewElement | null {
  const result = buildDistinctComparisonTargets(rows, binding);
  if (result.targets.length === 0 && result.notices.length === 0) {
    return null;
  }

  const children: ViewNode[] = [el("h2", {}, "Change links")];

  if (result.targets.length === 0) {
    children.push(
      el("p", {}, "No comparison links are available for this update review."),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `${result.targets.length} distinct comparison ${result.targets.length === 1 ? "link" : "links"}.`,
      ),
      el(
        "ol",
        {},
        ...result.targets.map((target, index) =>
          renderTargetRow(target, index + 1),
        ),
      ),
    );
  }

  children.push(returnControl(options));

  const sections: ViewNode[] = [
    el("section", {}, ...children),
    el(
      "section",
      {},
      el("h2", {}, "Individual notices"),
      el("ul", {}, ...result.notices.map(renderIndividualNotice)),
    ),
  ];

  return el("div", {}, ...sections);
}

/** Render a standalone offline picker view for distinct comparison links. */
export function distinctComparisonTargetsView(
  rows: readonly NoticeReviewRow[] | null | undefined,
  binding: NoticeReviewBinding | null | undefined,
  options: DistinctComparisonTargetsOptions = {},
): PickerView {
  const title = options.title ?? "Update review change links";
  const result = buildDistinctComparisonTargets(rows, binding);
  const content = distinctComparisonTargetsSection(rows, binding, options);
  const body: ViewNode[] =
    content === null
      ? [
          el("h2", {}, "Change links"),
          el("p", {}, "No update notices need review."),
          returnControl(options),
        ]
      : [content];

  return {
    title,
    body,
    announcement:
      result.targets.length === 0
        ? "No comparison links are available."
        : `${result.targets.length} distinct comparison ${result.targets.length === 1 ? "link" : "links"} available.`,
  };
}

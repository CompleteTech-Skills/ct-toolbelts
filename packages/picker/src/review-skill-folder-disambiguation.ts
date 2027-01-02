/**
 * Compact read-only origin view for an ApprovalRequest that disambiguates
 * skills sharing a provider, repository, and final folder name using the
 * shortest distinguishing folder suffix while keeping the full path, version,
 * trust level, flags, and stable ID visible in details.
 *
 * Adds no approval or permission controls and persists no state.
 */

import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export const REPOSITORY_ROOT_LABEL = ". (repository root)";

export type DisambiguationBucket = "ask" | "covered" | "blocked";

export type DisambiguationStatusLabel =
  "Needs approval" | "Covered" | "Blocked";

export type DisambiguatedSkillRow = {
  readonly id: string;
  readonly name: string;
  readonly repo: string;
  readonly fullPath: string;
  readonly suffix: string;
  readonly isRepositoryRoot: boolean;
  readonly duplicatePath: boolean;
  readonly version: string;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly bucket: DisambiguationBucket;
  readonly statusLabel: DisambiguationStatusLabel;
  readonly outcome: ApprovalItem["decision"]["outcome"];
};

export type SkillFolderDisambiguationGroup = {
  readonly provider: string | null;
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly repo: string;
  readonly finalFolder: string;
  readonly rows: readonly DisambiguatedSkillRow[];
};

export type SkillFolderDisambiguationReport = {
  readonly readOnly: true;
  readonly requestId: string;
  readonly belt: string;
  readonly groupCount: number;
  readonly groups: readonly SkillFolderDisambiguationGroup[];
};

type ClassifiedSkill = {
  readonly item: ApprovalItem;
  readonly repo: string;
  readonly fullPath: string;
  readonly segments: readonly string[];
  readonly isRepositoryRoot: boolean;
  readonly finalFolder: string;
  readonly providerKey: string;
  readonly bucket: DisambiguationBucket;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function bucketRank(bucket: DisambiguationBucket): number {
  if (bucket === "ask") return 0;
  if (bucket === "covered") return 1;
  return 2;
}

function statusLabelFor(
  bucket: DisambiguationBucket,
): DisambiguationStatusLabel {
  if (bucket === "ask") return "Needs approval";
  if (bucket === "covered") return "Covered";
  return "Blocked";
}

function splitPathSegments(path: string): readonly string[] {
  const parts: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    parts.push(segment);
  }
  return parts;
}

function suffixKey(segments: readonly string[], length: number): string {
  if (segments.length === 0) return ".";
  const start = Math.max(0, segments.length - length);
  return segments.slice(start).join("/");
}

/**
 * Compute the shortest distinguishing folder suffix for each path in a group
 * sharing the same final folder name. Comparisons are case-sensitive and
 * independent of input order. When identical paths appear more than once (for
 * example at different revisions), each row receives its full normalized path
 * without merging rows.
 */
function computeSuffixes(
  entries: readonly {
    readonly segments: readonly string[];
    readonly isRepositoryRoot: boolean;
  }[],
): { readonly suffixes: string[]; readonly duplicates: boolean[] } {
  const normalizedKeys = entries.map((entry) =>
    entry.isRepositoryRoot ? "." : entry.segments.join("/"),
  );
  const pathCounts = new Map<string, number>();
  for (const key of normalizedKeys) {
    pathCounts.set(key, (pathCounts.get(key) ?? 0) + 1);
  }

  // Unique normalized path representatives determine distinguishing length
  // independently of duplicate rows and input ordering.
  const uniquePaths = new Map<string, readonly string[]>();
  for (let i = 0; i < entries.length; i += 1) {
    const key = normalizedKeys[i];
    if (!uniquePaths.has(key)) {
      uniquePaths.set(key, entries[i].segments);
    }
  }

  const lengthByPath = new Map<string, number>();
  for (const [key, segments] of uniquePaths) {
    if (segments.length === 0) {
      lengthByPath.set(key, 0);
      continue;
    }
    let length = 1;
    while (length < segments.length) {
      const candidate = suffixKey(segments, length);
      let collides = false;
      for (const [otherKey, otherSegments] of uniquePaths) {
        if (otherKey === key) continue;
        if (suffixKey(otherSegments, length) === candidate) {
          collides = true;
          break;
        }
      }
      if (!collides) break;
      length += 1;
    }
    lengthByPath.set(key, length);
  }

  const suffixes = entries.map((entry, index) => {
    if (entry.isRepositoryRoot) return REPOSITORY_ROOT_LABEL;
    const key = normalizedKeys[index];
    const length = lengthByPath.get(key) ?? entry.segments.length;
    return suffixKey(entry.segments, length);
  });
  const duplicates = normalizedKeys.map(
    (key) => (pathCounts.get(key) ?? 0) > 1,
  );

  return { suffixes, duplicates };
}

/**
 * Group skills that share a provider, repository, and final folder name when
 * at least one entry needs approval. Uses sortForApproval and the existing
 * providerDisplayLabels without mutating the request or persisting state.
 */
export function buildSkillFolderDisambiguation(
  request: ApprovalRequest,
): SkillFolderDisambiguationReport {
  const { ask, covered, blocked } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);

  const grouped = new Map<string, ClassifiedSkill[]>();
  const collect = (
    bucket: DisambiguationBucket,
    items: readonly ApprovalItem[],
  ) => {
    for (const item of items) {
      const origin = item.origin;
      if (
        item.kind !== "skill" ||
        origin?.kind !== "skill" ||
        !origin.repo.trim() ||
        !origin.path.trim()
      ) {
        continue;
      }
      const segments = splitPathSegments(origin.path);
      const isRepositoryRoot = segments.length === 0;
      const finalFolder = isRepositoryRoot
        ? "."
        : segments[segments.length - 1];
      const providerKey = providerGroupKey(item.provider);
      const groupKey = JSON.stringify([providerKey, origin.repo, finalFolder]);
      let bucketEntries = grouped.get(groupKey);
      if (bucketEntries === undefined) {
        bucketEntries = [];
        grouped.set(groupKey, bucketEntries);
      }
      bucketEntries.push({
        item,
        repo: origin.repo,
        fullPath: origin.path,
        segments,
        isRepositoryRoot,
        finalFolder,
        providerKey,
        bucket,
      });
    }
  };

  collect("ask", ask);
  collect("covered", covered);
  collect("blocked", blocked);

  const groups: SkillFolderDisambiguationGroup[] = [];
  for (const entries of grouped.values()) {
    if (
      entries.length < 2 ||
      !entries.some((entry) => entry.bucket === "ask")
    ) {
      continue;
    }
    const { suffixes, duplicates } = computeSuffixes(entries);
    const rows: DisambiguatedSkillRow[] = entries.map((entry, index) =>
      Object.freeze({
        id: entry.item.id,
        name: entry.item.name,
        repo: entry.repo,
        fullPath: entry.fullPath,
        suffix: suffixes[index],
        isRepositoryRoot: entry.isRepositoryRoot,
        duplicatePath: duplicates[index],
        version: entry.item.version,
        trust: entry.item.trust,
        flags: Object.freeze([...entry.item.flags]),
        bucket: entry.bucket,
        statusLabel: statusLabelFor(entry.bucket),
        outcome: entry.item.decision.outcome,
      }),
    );

    rows.sort(
      (left, right) =>
        bucketRank(left.bucket) - bucketRank(right.bucket) ||
        compareCodeUnits(left.suffix, right.suffix) ||
        compareCodeUnits(left.fullPath, right.fullPath) ||
        compareCodeUnits(left.name, right.name) ||
        compareCodeUnits(left.version, right.version) ||
        compareCodeUnits(left.id, right.id),
    );

    const first = entries[0];
    groups.push(
      Object.freeze({
        provider: first.item.provider,
        providerKey: first.providerKey,
        providerLabel:
          labels.get(first.providerKey) ??
          first.item.provider ??
          "Provider not known",
        repo: first.repo,
        finalFolder: first.finalFolder,
        rows: Object.freeze(rows),
      }),
    );
  }

  groups.sort((left, right) => {
    const leftUnknown = left.provider === null;
    const rightUnknown = right.provider === null;
    if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
    return (
      compareCodeUnits(left.provider ?? "", right.provider ?? "") ||
      compareCodeUnits(left.repo, right.repo) ||
      compareCodeUnits(left.finalFolder, right.finalFolder)
    );
  });

  return Object.freeze({
    readOnly: true as const,
    requestId: request.requestId,
    belt: request.belt,
    groupCount: groups.length,
    groups: Object.freeze(groups),
  });
}

function renderRow(row: DisambiguatedSkillRow): ViewElement {
  const flagsText = row.flags.length === 0 ? "No flags" : row.flags.join(", ");
  const fullPathDisplay = row.isRepositoryRoot
    ? `${row.fullPath} (repository root)`
    : row.fullPath;
  const noteParts = row.duplicatePath
    ? [el("small", {}, " — Same folder at another revision or entry")]
    : [];

  return el(
    "li",
    {},
    el("strong", {}, row.statusLabel),
    " · ",
    el("code", {}, row.suffix),
    " — ",
    row.name,
    ...noteParts,
    el(
      "dl",
      {},
      el("dt", {}, "Full path"),
      el("dd", {}, el("code", {}, fullPathDisplay)),
      el("dt", {}, "Version"),
      el("dd", {}, el("code", {}, row.version)),
      el("dt", {}, "Trust"),
      el("dd", {}, row.trust),
      el("dt", {}, "Flags"),
      el("dd", {}, flagsText),
      el("dt", {}, "ID"),
      el("dd", {}, el("code", {}, row.id)),
    ),
  );
}

/**
 * Render a compact read-only section showing the shortest distinguishing folder
 * suffix for skills that share a provider, repository, and final folder name.
 * Returns null when no group needs disambiguation.
 */
export function reviewSkillFolderDisambiguationSection(
  request: ApprovalRequest,
): ViewElement | null {
  const report = buildSkillFolderDisambiguation(request);
  if (report.groupCount === 0) return null;

  const children: ViewElement[] = [
    el("h2", {}, "Disambiguated skill folders"),
    el(
      "p",
      {},
      "Read-only comparison of skills sharing a repository and final folder name within a provider. Each row shows the shortest distinguishing folder suffix with the full path and version below. No approval controls are shown here.",
    ),
  ];

  let activeProviderKey: string | null = null;
  for (const group of report.groups) {
    if (group.providerKey !== activeProviderKey) {
      activeProviderKey = group.providerKey;
      children.push(el("h3", {}, group.providerLabel));
    }
    const headingFolder =
      group.finalFolder === "." ? REPOSITORY_ROOT_LABEL : group.finalFolder;
    children.push(
      el(
        "h4",
        {},
        el("code", {}, group.repo),
        " · ",
        el("code", {}, headingFolder),
        ` (${group.rows.length} entries)`,
      ),
      el("ul", {}, ...group.rows.map(renderRow)),
    );
  }

  return el(
    "section",
    { "aria-label": "Disambiguated skill folders" },
    ...children,
  );
}

/**
 * Attach the read-only skill folder disambiguation section to beltApprovalView
 * outside both forms while passing all approval options through unchanged.
 */
export function reviewSkillFolderDisambiguationView(
  ...args: Parameters<typeof beltApprovalView>
): PickerView {
  const base = beltApprovalView(...args);
  const section = reviewSkillFolderDisambiguationSection(args[0]);
  if (!section) return base;
  return { ...base, body: [base.body[0], section, ...base.body.slice(1)] };
}

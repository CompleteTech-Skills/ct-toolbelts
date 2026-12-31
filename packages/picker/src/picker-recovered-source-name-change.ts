import type {
  MergeableListing,
  MergedListing,
} from "../../core/src/merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "../../core/src/merged-skill-origin.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type RecoveredSourceNameChangeSnapshot<
  L extends MergeableListing = MergeableListing,
> = {
  readonly query: string;
  readonly listings: readonly MergedListing<L>[];
  readonly skipped: readonly SkippedSource[];
};

export type CompareRecoveredSourceNameChangesInput<
  L extends MergeableListing = MergeableListing,
> = {
  readonly previous: RecoveredSourceNameChangeSnapshot<L>;
  readonly current: RecoveredSourceNameChangeSnapshot<L>;
  /** Caller-selected merged listing IDs from the previous snapshot. */
  readonly selectedIds: readonly string[];
};

export type RecoveredSourceEntry = {
  readonly source: string;
  readonly previousReason: SkippedSource["reason"];
};

export type StillUnavailableSourceEntry = {
  readonly source: string;
  readonly previousReason: SkippedSource["reason"];
  readonly currentReason: SkippedSource["reason"];
};

export type NewlyContributingSite = {
  readonly source: string;
  readonly previousReason: SkippedSource["reason"];
  readonly aliases: readonly string[];
};

export type OriginUnresolvedReason = Extract<
  MergedSkillOrigin,
  { status: "unresolved" }
>["reason"];

export type UnresolvedSelectionReason =
  | "selection-not-in-previous"
  | "ambiguous-previous-selection"
  | "previous-origin-unresolved"
  | "origin-not-found-in-current"
  | "ambiguous-current-origin";

export type RecoveredSourceNameChangeItem =
  | {
      readonly status: "name-changed-on-recovery";
      readonly selectedId: string;
      readonly currentId: string;
      readonly repo: string;
      readonly path: string;
      readonly formerName: string;
      readonly currentName: string;
      readonly previousSources: readonly string[];
      readonly currentSources: readonly string[];
      readonly addedSources: readonly string[];
      readonly newlyContributingSites: readonly NewlyContributingSite[];
    }
  | {
      readonly status: "name-changed-without-new-source";
      readonly selectedId: string;
      readonly currentId: string;
      readonly repo: string;
      readonly path: string;
      readonly formerName: string;
      readonly currentName: string;
      readonly previousSources: readonly string[];
      readonly currentSources: readonly string[];
      readonly addedSources: readonly string[];
      readonly newlyContributingSites: readonly [];
    }
  | {
      readonly status: "recovered-same-name";
      readonly selectedId: string;
      readonly currentId: string;
      readonly repo: string;
      readonly path: string;
      readonly formerName: string;
      readonly currentName: string;
      readonly previousSources: readonly string[];
      readonly currentSources: readonly string[];
      readonly addedSources: readonly string[];
      readonly newlyContributingSites: readonly NewlyContributingSite[];
    }
  | {
      readonly status: "unchanged";
      readonly selectedId: string;
      readonly currentId: string;
      readonly repo: string;
      readonly path: string;
      readonly formerName: string;
      readonly currentName: string;
      readonly previousSources: readonly string[];
      readonly currentSources: readonly string[];
      readonly addedSources: readonly string[];
      readonly newlyContributingSites: readonly [];
    }
  | {
      readonly status: "unresolved";
      readonly selectedId: string;
      readonly reason: UnresolvedSelectionReason;
      readonly originReason?: OriginUnresolvedReason;
      readonly formerName?: string;
      readonly repo?: string;
      readonly path?: string;
      readonly foundOn: readonly string[];
    };

export type RecoveredSourceNameChangeComparison =
  | {
      readonly comparable: false;
      readonly reason: "query-changed";
      readonly selectionChanged: false;
      readonly requestsInitiated: false;
    }
  | {
      readonly comparable: true;
      readonly reason: "ok";
      readonly query: string;
      readonly selectionChanged: false;
      readonly requestsInitiated: false;
      readonly recoveredSources: readonly RecoveredSourceEntry[];
      readonly stillUnavailableSources: readonly StillUnavailableSourceEntry[];
      readonly items: readonly RecoveredSourceNameChangeItem[];
    };

export type RecoveredSourceNameChangeView = {
  readonly comparison: RecoveredSourceNameChangeComparison;
  readonly section: ViewNode | null;
  readonly announcement: string | null;
};

const SKIPPED_REASON_LABELS: Readonly<Record<SkippedSource["reason"], string>> =
  {
    offline: "Offline",
    "limit-reached": "Rate limit reached",
    "sign-in-needed": "Sign-in needed",
    "bad-response": "Invalid response",
    "not-installed": "Not installed",
    timeout: "Timed out",
    error: "Search failed",
  };

const ORIGIN_UNRESOLVED_LABELS: Readonly<
  Record<OriginUnresolvedReason, string>
> = {
  "no-original-repository": "Original repository unknown",
  "multiple-repositories": "Multiple original repositories",
  "no-explicit-folder": "Original folder unknown",
  "multiple-folders": "Multiple original folders",
  "unresolved-branch-path": "Original folder unresolved from branch path",
};

const UNRESOLVED_SELECTION_LABELS: Readonly<
  Record<UnresolvedSelectionReason, string>
> = {
  "selection-not-in-previous":
    "Selected item was not present in the previous snapshot",
  "ambiguous-previous-selection":
    "Multiple previous entries shared the selected ID",
  "previous-origin-unresolved":
    "Original repository and folder are incomplete in the previous snapshot",
  "origin-not-found-in-current":
    "No current entry matched the exact repository and folder",
  "ambiguous-current-origin":
    "Multiple current entries matched the exact repository and folder",
};

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function plain(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim();
}

function formatFolder(path: string): string {
  const safePath = plain(path);
  return safePath === "." ? ". (repository root)" : safePath;
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function uniqueSortedStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result.sort(compareStrings);
}

function uniqueSelectionIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (id.trim() === "" || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

function skippedReasonMap(
  skipped: readonly SkippedSource[],
): Map<string, SkippedSource["reason"]> {
  const map = new Map<string, SkippedSource["reason"]>();
  for (const entry of skipped) {
    const source = entry.source.trim();
    if (source === "" || map.has(source)) continue;
    map.set(source, entry.reason);
  }
  return map;
}

function originKey(repo: string, path: string): string {
  return JSON.stringify([repo, path]);
}

function aliasesForSource<L extends MergeableListing>(
  entry: MergedListing<L>,
  source: string,
): string[] {
  const names: string[] = [];
  for (const listing of entry.listings) {
    if (listing.source.trim() === source) {
      names.push(listing.name);
    }
  }
  return uniqueSortedStrings(names);
}

/**
 * Compare two merged search result snapshots for the same query to help a
 * reviewer recognize a selected skill when a previously unavailable source
 * returns with a different display name for the exact same repository and
 * folder. Never matches by name, never mutates inputs, and leaves all
 * selection and loading decisions with the caller.
 */
export function compareRecoveredSourceNameChanges<
  L extends MergeableListing = MergeableListing,
>(
  input: CompareRecoveredSourceNameChangesInput<L>,
): RecoveredSourceNameChangeComparison {
  const { previous, current } = input;
  const previousQuery = previous.query.trim();
  const currentQuery = current.query.trim();
  if (previousQuery !== currentQuery) {
    return {
      comparable: false,
      reason: "query-changed",
      selectionChanged: false,
      requestsInitiated: false,
    };
  }

  const previousSkipped = skippedReasonMap(previous.skipped);
  const currentSkipped = skippedReasonMap(current.skipped);

  const recoveredSources: RecoveredSourceEntry[] = [];
  const recoveredReasonBySource = new Map<string, SkippedSource["reason"]>();
  const stillUnavailableSources: StillUnavailableSourceEntry[] = [];

  for (const [source, previousReason] of previousSkipped.entries()) {
    const currentReason = currentSkipped.get(source);
    if (currentReason !== undefined) {
      stillUnavailableSources.push({ source, previousReason, currentReason });
    } else {
      recoveredReasonBySource.set(source, previousReason);
      recoveredSources.push({ source, previousReason });
    }
  }

  const previousById = new Map<string, MergedListing<L>[]>();
  for (const entry of previous.listings) {
    const bucket = previousById.get(entry.id) ?? [];
    bucket.push(entry);
    previousById.set(entry.id, bucket);
  }

  const currentByOrigin = new Map<
    string,
    { entry: MergedListing<L>; repo: string; path: string }[]
  >();
  for (const entry of current.listings) {
    const resolved = resolveMergedSkillOrigin(entry);
    if (resolved.status !== "resolved") continue;
    const key = originKey(resolved.repo, resolved.path);
    const bucket = currentByOrigin.get(key) ?? [];
    bucket.push({ entry, repo: resolved.repo, path: resolved.path });
    currentByOrigin.set(key, bucket);
  }

  const selectedIds = uniqueSelectionIds(input.selectedIds);
  const items: RecoveredSourceNameChangeItem[] = [];

  for (const selectedId of selectedIds) {
    const previousMatches = previousById.get(selectedId) ?? [];
    if (previousMatches.length === 0) {
      items.push({
        status: "unresolved",
        selectedId,
        reason: "selection-not-in-previous",
        foundOn: [],
      });
      continue;
    }
    if (previousMatches.length > 1) {
      items.push({
        status: "unresolved",
        selectedId,
        reason: "ambiguous-previous-selection",
        foundOn: uniqueSortedStrings(
          previousMatches.flatMap((entry) => entry.foundOn),
        ),
      });
      continue;
    }

    const previousEntry = previousMatches[0]!;
    const previousOrigin = resolveMergedSkillOrigin(previousEntry);
    if (previousOrigin.status !== "resolved") {
      items.push({
        status: "unresolved",
        selectedId,
        reason: "previous-origin-unresolved",
        originReason: previousOrigin.reason,
        formerName: previousEntry.name,
        foundOn: uniqueSortedStrings(previousOrigin.foundOn),
      });
      continue;
    }

    const originMatches =
      currentByOrigin.get(
        originKey(previousOrigin.repo, previousOrigin.path),
      ) ?? [];
    if (originMatches.length === 0) {
      items.push({
        status: "unresolved",
        selectedId,
        reason: "origin-not-found-in-current",
        formerName: previousEntry.name,
        repo: previousOrigin.repo,
        path: previousOrigin.path,
        foundOn: uniqueSortedStrings(previousOrigin.foundOn),
      });
      continue;
    }
    if (originMatches.length > 1) {
      items.push({
        status: "unresolved",
        selectedId,
        reason: "ambiguous-current-origin",
        formerName: previousEntry.name,
        repo: previousOrigin.repo,
        path: previousOrigin.path,
        foundOn: uniqueSortedStrings(previousOrigin.foundOn),
      });
      continue;
    }

    const currentMatch = originMatches[0]!;
    const currentEntry = currentMatch.entry;
    const previousSources = uniqueSortedStrings(previousEntry.foundOn);
    const previousSourceSet = new Set(previousSources);
    const currentSources = uniqueSortedStrings(currentEntry.foundOn);
    const addedSources = currentSources.filter(
      (source) => !previousSourceSet.has(source),
    );

    const newlyContributingSites: NewlyContributingSite[] = [];
    for (const source of addedSources) {
      const previousReason = recoveredReasonBySource.get(source);
      if (previousReason === undefined) continue;
      newlyContributingSites.push({
        source,
        previousReason,
        aliases: aliasesForSource(currentEntry, source),
      });
    }

    const formerName = previousEntry.name;
    const currentName = currentEntry.name;
    const nameChanged = formerName !== currentName;
    const normalizedCurrentName = currentName.trim();
    const nameChangingRecoveredSites = newlyContributingSites.filter((site) =>
      site.aliases.includes(normalizedCurrentName),
    );

    if (nameChanged && nameChangingRecoveredSites.length > 0) {
      items.push({
        status: "name-changed-on-recovery",
        selectedId,
        currentId: currentEntry.id,
        repo: previousOrigin.repo,
        path: previousOrigin.path,
        formerName,
        currentName,
        previousSources,
        currentSources,
        addedSources,
        newlyContributingSites: nameChangingRecoveredSites,
      });
    } else if (nameChanged) {
      items.push({
        status: "name-changed-without-new-source",
        selectedId,
        currentId: currentEntry.id,
        repo: previousOrigin.repo,
        path: previousOrigin.path,
        formerName,
        currentName,
        previousSources,
        currentSources,
        addedSources,
        newlyContributingSites: [],
      });
    } else if (newlyContributingSites.length > 0) {
      items.push({
        status: "recovered-same-name",
        selectedId,
        currentId: currentEntry.id,
        repo: previousOrigin.repo,
        path: previousOrigin.path,
        formerName,
        currentName,
        previousSources,
        currentSources,
        addedSources,
        newlyContributingSites,
      });
    } else {
      items.push({
        status: "unchanged",
        selectedId,
        currentId: currentEntry.id,
        repo: previousOrigin.repo,
        path: previousOrigin.path,
        formerName,
        currentName,
        previousSources,
        currentSources,
        addedSources,
        newlyContributingSites: [],
      });
    }
  }

  return {
    comparable: true,
    reason: "ok",
    query: currentQuery,
    selectionChanged: false,
    requestsInitiated: false,
    recoveredSources,
    stillUnavailableSources,
    items,
  };
}

function formatSiteWithAliases(site: NewlyContributingSite): string {
  const prevLabel = SKIPPED_REASON_LABELS[site.previousReason];
  const base = `${plain(site.source)} (was ${prevLabel})`;
  if (site.aliases.length === 0) return base;
  const aliasList = site.aliases.map(plain).join(", ");
  return site.aliases.length > 1
    ? `${base} — aliases: ${aliasList}`
    : `${base} — listed as: ${aliasList}`;
}

function buildAnnouncement(
  comparison: Extract<
    RecoveredSourceNameChangeComparison,
    { comparable: true }
  >,
): string {
  const changedCount = comparison.items.filter(
    (item) => item.status === "name-changed-on-recovery",
  ).length;
  const unresolvedCount = comparison.items.filter(
    (item) => item.status === "unresolved",
  ).length;
  const parts: string[] = [];
  if (changedCount > 0) {
    parts.push(
      `${countLabel(changedCount, "selected skill", "selected skills")} changed name after a source recovered`,
    );
  }
  if (unresolvedCount > 0) {
    parts.push(
      `${countLabel(unresolvedCount, "selection remains", "selections remain")} unresolved`,
    );
  }
  if (parts.length === 0) {
    return "No selected skills changed name after a source recovered.";
  }
  return `${parts.join("; ")}.`;
}

function renderItemNode(item: RecoveredSourceNameChangeItem): ViewNode {
  if (item.status === "unresolved") {
    const details: ViewNode[] = [
      el("dt", {}, "Selected ID"),
      el("dd", {}, plain(item.selectedId)),
      el("dt", {}, "Status"),
      el("dd", {}, UNRESOLVED_SELECTION_LABELS[item.reason]),
    ];
    if (item.originReason !== undefined) {
      details.push(
        el("dt", {}, "Origin detail"),
        el("dd", {}, ORIGIN_UNRESOLVED_LABELS[item.originReason]),
      );
    }
    if (item.formerName !== undefined) {
      details.push(
        el("dt", {}, "Former name"),
        el("dd", {}, plain(item.formerName)),
      );
    }
    if (item.repo !== undefined) {
      details.push(el("dt", {}, "Repository"), el("dd", {}, plain(item.repo)));
    }
    if (item.path !== undefined) {
      details.push(
        el("dt", {}, "Folder"),
        el("dd", {}, formatFolder(item.path)),
      );
    }
    return el(
      "li",
      { "data-selection-id": item.selectedId, "data-status": item.status },
      el(
        "h4",
        {},
        item.formerName !== undefined
          ? plain(item.formerName)
          : plain(item.selectedId),
      ),
      el("dl", {}, ...details),
    );
  }

  const heading =
    item.status === "name-changed-on-recovery"
      ? `${plain(item.formerName)} -> ${plain(item.currentName)}`
      : plain(item.currentName);

  const details: ViewNode[] = [
    el("dt", {}, "Repository"),
    el("dd", {}, plain(item.repo)),
    el("dt", {}, "Folder"),
    el("dd", {}, formatFolder(item.path)),
    el("dt", {}, "Former name"),
    el("dd", {}, plain(item.formerName)),
    el("dt", {}, "Current name"),
    el("dd", {}, plain(item.currentName)),
  ];

  if (item.status === "name-changed-on-recovery") {
    details.push(
      el("dt", {}, "Newly contributing site"),
      el(
        "dd",
        {},
        item.newlyContributingSites.map(formatSiteWithAliases).join("; "),
      ),
    );
  } else if (item.status === "name-changed-without-new-source") {
    details.push(
      el("dt", {}, "Source change"),
      el("dd", {}, "Name changed with no newly contributing recovered site."),
    );
  } else if (item.status === "recovered-same-name") {
    details.push(
      el("dt", {}, "Newly contributing site"),
      el(
        "dd",
        {},
        item.newlyContributingSites.map(formatSiteWithAliases).join("; "),
      ),
    );
  } else {
    details.push(
      el("dt", {}, "Source change"),
      el("dd", {}, "No name change and no newly contributing recovered site."),
    );
  }

  return el(
    "li",
    {
      "data-selection-id": item.selectedId,
      "data-current-id": item.currentId,
      "data-status": item.status,
    },
    el("h4", {}, heading),
    el("dl", {}, ...details),
  );
}

/**
 * Render a plain-text, accessible picker section showing former name, current
 * name, and newly contributing site beside the exact repository and folder.
 * Returns null section and announcement when the query changed.
 */
export function recoveredSourceNameChangeView<
  L extends MergeableListing = MergeableListing,
>(
  input: CompareRecoveredSourceNameChangesInput<L>,
): RecoveredSourceNameChangeView {
  const comparison = compareRecoveredSourceNameChanges(input);
  if (!comparison.comparable) {
    return { comparison, section: null, announcement: null };
  }

  const announcement = buildAnnouncement(comparison);
  const children: ViewNode[] = [
    el("h3", {}, "Recovered source name changes"),
    el("p", {}, announcement),
  ];

  if (comparison.stillUnavailableSources.length > 0) {
    children.push(
      el(
        "ul",
        { "aria-label": "Still unavailable sources" },
        ...comparison.stillUnavailableSources.map((entry) =>
          el(
            "li",
            {},
            `${plain(entry.source)}: Still unavailable (${SKIPPED_REASON_LABELS[entry.currentReason]}, previously ${SKIPPED_REASON_LABELS[entry.previousReason]}).`,
          ),
        ),
      ),
    );
  }

  if (comparison.items.length === 0) {
    children.push(el("p", {}, "No selected skills to compare."));
  } else {
    children.push(
      el(
        "ul",
        { "aria-label": "Selected skill origin comparison" },
        ...comparison.items.map(renderItemNode),
      ),
    );
  }

  const section = el(
    "section",
    { "aria-label": "Recovered source name changes" },
    ...children,
  );

  return { comparison, section, announcement };
}

/**
 * Render the same recovered-source name change comparison as plain text.
 * Returns an empty string when the query changed.
 */
export function renderRecoveredSourceNameChangeText<
  L extends MergeableListing = MergeableListing,
>(input: CompareRecoveredSourceNameChangesInput<L>): string {
  const comparison = compareRecoveredSourceNameChanges(input);
  if (!comparison.comparable) return "";

  const lines: string[] = [
    "Recovered source name changes",
    buildAnnouncement(comparison),
  ];

  for (const entry of comparison.stillUnavailableSources) {
    lines.push(
      `- ${plain(entry.source)}: Still unavailable (${SKIPPED_REASON_LABELS[entry.currentReason]}, previously ${SKIPPED_REASON_LABELS[entry.previousReason]}).`,
    );
  }

  for (const item of comparison.items) {
    if (item.status === "unresolved") {
      const originParts: string[] = [];
      if (item.repo !== undefined) {
        originParts.push(`Repository: ${plain(item.repo)}`);
      }
      if (item.path !== undefined) {
        originParts.push(`Folder: ${formatFolder(item.path)}`);
      }
      if (item.formerName !== undefined) {
        originParts.push(`Former name: ${plain(item.formerName)}`);
      }
      const suffix =
        originParts.length > 0 ? ` | ${originParts.join(" | ")}` : "";
      lines.push(
        `- ${plain(item.selectedId)}: Unresolved — ${UNRESOLVED_SELECTION_LABELS[item.reason]}${suffix}`,
      );
      continue;
    }

    const base = `Repository: ${plain(item.repo)} | Folder: ${formatFolder(item.path)} | Former name: ${plain(item.formerName)} | Current name: ${plain(item.currentName)}`;
    if (
      item.status === "name-changed-on-recovery" ||
      item.status === "recovered-same-name"
    ) {
      const sites = item.newlyContributingSites
        .map(formatSiteWithAliases)
        .join("; ");
      lines.push(`- ${base} | Newly contributing site: ${sites}`);
    } else if (item.status === "name-changed-without-new-source") {
      lines.push(
        `- ${base} | Name changed with no newly contributing recovered site.`,
      );
    } else {
      lines.push(`- ${base} | Unchanged.`);
    }
  }

  return lines.join("\n");
}

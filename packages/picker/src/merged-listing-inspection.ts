import type {
  MergeableListing,
  MergedListing,
} from "../../core/src/merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "../../core/src/merged-skill-origin.ts";
import {
  breakDownMergedListingOrigin,
  type MergedOriginEvidenceBreakdown,
} from "../../core/src/merge-origin-evidence-breakdown.ts";
import {
  listingOriginSourceKey,
  listingOriginToSourceLookup,
} from "../../core/src/listing-origin-to-source-lookup.ts";
import {
  mergedOriginPathDisclosure,
  renderMergedOriginPathDisclosureText,
} from "./merged-origin-path-disclosure.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const MERGED_LISTING_EXPAND_ACTION = "merged-listing-expand";
export const MERGED_LISTING_INSPECT_SOURCE_ACTION =
  "merged-listing-inspect-source";
export const MERGED_LISTING_RETURN_ACTION = "merged-listing-return";
export const MERGED_LISTING_BACK_TO_LIST_ACTION = "merged-listing-back-to-list";

/**
 * Standalone inspection module for merged listing results.
 * Note: held pending #71 integration; uses existing mergeListings output and
 * origin disclosure helpers without modifying matching rules or shared files.
 */

export type ContributionBasis =
  | "explicit-origin"
  | "explicit-repository"
  | "branch-path"
  | "content-match"
  | "ambiguous-content"
  | "unassociated";

export type SourceListingContribution = {
  readonly sourceKey: string;
  readonly source: string;
  readonly name: string;
  readonly listingUrl: string;
  readonly basis: ContributionBasis;
  readonly basisLabel: string;
  readonly identifiesOriginalFolder: boolean;
  readonly statedRepo: string | null;
  readonly statedFolder: string | null;
  readonly hasContentHash: boolean;
};

export type SourceContributionGroup = {
  readonly source: string;
  readonly listings: readonly SourceListingContribution[];
};

export type MergedListingInspection = {
  readonly resultId: string;
  readonly name: string;
  readonly foundOn: readonly string[];
  readonly origin: MergedSkillOrigin;
  readonly breakdown: MergedOriginEvidenceBreakdown;
  readonly folderOriginSites: readonly string[];
  readonly sources: readonly SourceContributionGroup[];
  readonly entries: readonly SourceListingContribution[];
  readonly disclosureText: string;
  readonly disclosureNode: ViewNode;
};

export type MergedListingReturnResolution =
  | {
      readonly status: "found";
      readonly resultId: string;
      readonly name: string;
      readonly sourceKey: string;
      readonly source: string;
      readonly reason: "unique-source-match";
    }
  | {
      readonly status: "list";
      readonly resultId: null;
      readonly sourceKey: string;
      readonly reason: "withdrawn" | "ambiguous-source";
      readonly candidateCount: number;
    };

export type MergedListingInspectionMode = "list" | "detail" | "source";

export type MergedListingInspectionState = {
  readonly mode: MergedListingInspectionMode;
  readonly expandedResultId: string | null;
  readonly focusedResultId: string | null;
  readonly activeSourceKey: string | null;
  readonly resultIds: readonly string[];
  readonly lastOutcome:
    | "initial"
    | "expanded"
    | "source-opened"
    | "returned-to-result"
    | "returned-to-list"
    | "refused-unknown-result"
    | "refused-unknown-source"
    | "refreshed";
  readonly announcement: string | null;
};

export type MergedListingInspectionController<
  L extends MergeableListing = MergeableListing,
> = {
  state(): MergedListingInspectionState;
  inspect(resultId: string): MergedListingInspection | null;
  view(): PickerView;
  handle(values: ActionValues): PickerView;
  expand(resultId: string): PickerView;
  focusSource(resultId: string, sourceKey: string): PickerView;
  returnFromSource(sourceKey: string): PickerView;
  returnToList(): PickerView;
  refresh(nextResults: readonly MergedListing<L>[]): PickerView;
};

const BASIS_LABELS: Readonly<Record<ContributionBasis, string>> = {
  "explicit-origin": "Explicit repository and folder",
  "explicit-repository": "Explicit repository only; folder not named",
  "branch-path": "Branch and path reference only; explicit folder not named",
  "content-match":
    "Matched by content hash only; original folder not stated by this listing",
  "ambiguous-content": "Content hash matches multiple origins; folder unclear",
  unassociated: "No explicit repository or folder identified",
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function plain(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim();
}

function formatFolderLabel(path: string): string {
  const safePath = plain(path);
  return safePath === "." ? ". (repository root)" : safePath;
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) && entry.length === 1 ? (entry[0] ?? null) : null;
}

function classifyContribution<L extends MergeableListing>(
  listing: L,
  origin: MergedSkillOrigin<L>,
  breakdown: MergedOriginEvidenceBreakdown,
): {
  basis: ContributionBasis;
  identifiesOriginalFolder: boolean;
  statedRepo: string | null;
  statedFolder: string | null;
} {
  const hasRepo = listing.repo !== undefined;
  const statedRepo = hasRepo ? listing.repo!.toLowerCase() : null;
  // Never treat a repo-less listing path as an original repository folder.
  const statedFolder =
    hasRepo && listing.path !== undefined ? listing.path : null;

  if (origin.status === "resolved" && hasRepo) {
    const repoMatches = statedRepo === origin.repo.toLowerCase();
    if (repoMatches && listing.path === origin.path) {
      return {
        basis: "explicit-origin",
        identifiesOriginalFolder: true,
        statedRepo,
        statedFolder,
      };
    }
    if (repoMatches && listing.path === undefined) {
      return {
        basis:
          listing.refAndPath !== undefined
            ? "branch-path"
            : "explicit-repository",
        identifiesOriginalFolder: false,
        statedRepo,
        statedFolder: null,
      };
    }
  }

  if (
    hasRepo &&
    listing.path === undefined &&
    listing.refAndPath !== undefined
  ) {
    return {
      basis: "branch-path",
      identifiesOriginalFolder: false,
      statedRepo,
      statedFolder: null,
    };
  }

  if (
    !hasRepo &&
    listing.contentHash !== undefined &&
    listing.contentHash !== ""
  ) {
    if (breakdown.ambiguousContentSites.includes(listing.source)) {
      return {
        basis: "ambiguous-content",
        identifiesOriginalFolder: false,
        statedRepo: null,
        statedFolder: null,
      };
    }
    if (breakdown.contentMatchedSites.includes(listing.source)) {
      return {
        basis: "content-match",
        identifiesOriginalFolder: false,
        statedRepo: null,
        statedFolder: null,
      };
    }
  }

  if (hasRepo && listing.path === undefined) {
    return {
      basis: "explicit-repository",
      identifiesOriginalFolder: false,
      statedRepo,
      statedFolder: null,
    };
  }

  return {
    basis: "unassociated",
    identifiesOriginalFolder: false,
    statedRepo,
    statedFolder,
  };
}

/**
 * Inspect one merged listing result without modifying matching rules or
 * fetching any external link. Uses the existing origin disclosure helpers.
 */
export function inspectMergedListing<L extends MergeableListing>(
  result: MergedListing<L>,
  allGroups: readonly MergedListing<L>[] = [result],
): MergedListingInspection {
  const origin = resolveMergedSkillOrigin(result);
  const breakdown = breakDownMergedListingOrigin(result, allGroups);
  const disclosureNode = mergedOriginPathDisclosure([result]);
  const disclosureText = renderMergedOriginPathDisclosureText([result]);

  const entries: SourceListingContribution[] = result.listings
    .map((listing) => {
      const classification = classifyContribution(listing, origin, breakdown);
      return Object.freeze({
        sourceKey: listingOriginSourceKey(listing.source, listing.listingUrl),
        source: listing.source,
        name: listing.name,
        listingUrl: listing.listingUrl,
        basis: classification.basis,
        basisLabel: BASIS_LABELS[classification.basis],
        identifiesOriginalFolder: classification.identifiesOriginalFolder,
        statedRepo: classification.statedRepo,
        statedFolder: classification.statedFolder,
        hasContentHash:
          listing.contentHash !== undefined && listing.contentHash !== "",
      });
    })
    .sort(
      (left, right) =>
        compare(left.source, right.source) ||
        compare(left.listingUrl, right.listingUrl) ||
        compare(left.name, right.name),
    );

  const grouped = new Map<string, SourceListingContribution[]>();
  for (const source of result.foundOn) {
    if (!grouped.has(source)) grouped.set(source, []);
  }
  for (const entry of entries) {
    const bucket = grouped.get(entry.source) ?? [];
    bucket.push(entry);
    grouped.set(entry.source, bucket);
  }

  const sources: SourceContributionGroup[] = [...grouped.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([source, listings]) =>
      Object.freeze({
        source,
        listings: Object.freeze([...listings]),
      }),
    );

  const folderOriginSites = Object.freeze(
    [
      ...new Set(
        entries
          .filter((entry) => entry.identifiesOriginalFolder)
          .map((entry) => entry.source),
      ),
    ].sort(compare),
  );

  return Object.freeze({
    resultId: result.id,
    name: result.name,
    foundOn: Object.freeze([...result.foundOn]),
    origin,
    breakdown,
    folderOriginSites,
    sources: Object.freeze(sources),
    entries: Object.freeze(entries),
    disclosureText,
    disclosureNode,
  });
}

/**
 * Resolve where a reader should return from a source row against the latest
 * mergeListings output. If the listing was withdrawn or now belongs to more
 * than one merged result, returns to the list without selecting a namesake.
 */
export function resolveReturnTargetFromSource<L extends MergeableListing>(
  results: readonly MergedListing<L>[],
  sourceKey: string,
): MergedListingReturnResolution {
  const lookup = listingOriginToSourceLookup(results);
  const entry = lookup.get(sourceKey);

  if (entry === undefined || entry.candidates.length === 0) {
    return Object.freeze({
      status: "list",
      resultId: null,
      sourceKey,
      reason: "withdrawn",
      candidateCount: 0,
    });
  }

  if (entry.candidates.length > 1) {
    return Object.freeze({
      status: "list",
      resultId: null,
      sourceKey,
      reason: "ambiguous-source",
      candidateCount: entry.candidates.length,
    });
  }

  const candidate = entry.candidates[0]!;
  return Object.freeze({
    status: "found",
    resultId: candidate.id,
    name: candidate.name,
    sourceKey,
    source: entry.source,
    reason: "unique-source-match",
  });
}

function originSummaryText(inspection: MergedListingInspection): string {
  if (inspection.origin.status === "resolved") {
    const sites =
      inspection.folderOriginSites.length > 0
        ? inspection.folderOriginSites.map(plain).join(", ")
        : "none";
    return `Original folder: ${formatFolderLabel(inspection.origin.path)} in ${plain(inspection.origin.repo)} (identified by: ${sites})`;
  }
  if (inspection.origin.reason === "no-original-repository") {
    return "Original folder: unresolved (original repository unknown)";
  }
  if (inspection.origin.reason === "multiple-repositories") {
    return "Original folder: unresolved (multiple original repositories)";
  }
  if (inspection.origin.reason === "multiple-folders") {
    return "Original folder: unresolved (multiple original folders)";
  }
  if (inspection.origin.reason === "unresolved-branch-path") {
    return "Original folder: unresolved (branch path ambiguous)";
  }
  return "Original folder: unresolved (no explicit folder)";
}

/**
 * Render an expanded merged result inspection as plain text without HTML tags
 * or clickable links.
 */
export function renderMergedListingInspectionText(
  inspection: MergedListingInspection,
): string {
  const lines: string[] = [
    `Inspection: ${plain(inspection.name)} (id: ${plain(inspection.resultId)})`,
    originSummaryText(inspection),
    "",
    inspection.disclosureText,
    "",
    "Source contributions",
  ];

  if (inspection.sources.length === 0) {
    lines.push("No contributing listings.");
    return lines.join("\n");
  }

  for (const group of inspection.sources) {
    lines.push(`Source: ${plain(group.source)}`);
    for (const entry of group.listings) {
      const folderPart = entry.identifiesOriginalFolder
        ? ` | Original folder stated: ${formatFolderLabel(entry.statedFolder ?? "")}`
        : "";
      const repoPart =
        entry.statedRepo !== null && !entry.identifiesOriginalFolder
          ? ` | Stated repository: ${plain(entry.statedRepo)}`
          : "";
      lines.push(
        `- ${plain(entry.name)} | ${plain(entry.basisLabel)}${folderPart}${repoPart} | Listing: ${plain(entry.listingUrl)}`,
      );
    }
  }

  return lines.join("\n");
}

function renderSourceRow(
  resultId: string,
  entry: SourceListingContribution,
  isActiveSource: boolean,
): ViewNode {
  const details: ViewNode[] = [
    el("strong", {}, plain(entry.name)),
    ` — ${plain(entry.basisLabel)}`,
  ];
  if (entry.identifiesOriginalFolder && entry.statedFolder !== null) {
    details.push(
      ` — Original folder stated: ${formatFolderLabel(entry.statedFolder)}`,
    );
  } else if (entry.statedRepo !== null) {
    details.push(` — Stated repository: ${plain(entry.statedRepo)}`);
  }
  details.push(" — Listing: ", el("code", {}, plain(entry.listingUrl)));

  const controls: ViewNode[] = [
    actionForm(
      MERGED_LISTING_INSPECT_SOURCE_ACTION,
      { resultId, sourceKey: entry.sourceKey },
      el(
        "button",
        {
          type: "submit",
          "aria-current": isActiveSource ? "true" : "false",
        },
        "Focus source row",
      ),
    ),
    actionForm(
      MERGED_LISTING_RETURN_ACTION,
      { sourceKey: entry.sourceKey },
      el("button", { type: "submit" }, "Back to result"),
    ),
  ];

  return el(
    "li",
    {
      "data-source": plain(entry.source),
      "data-source-key": entry.sourceKey,
      "data-contribution-basis": entry.basis,
      "data-identifies-folder": entry.identifiesOriginalFolder
        ? "true"
        : "false",
      ...(isActiveSource ? { "data-active-source": "true" } : {}),
    },
    ...details,
    ...controls,
  );
}

/**
 * Build a read-only ViewNode showing one expanded merged result, its existing
 * origin disclosure section, and each source's contributing listing rows.
 * Never renders clickable links or fetches external resources.
 */
export function mergedListingInspectionView(
  inspection: MergedListingInspection,
  activeSourceKey: string | null = null,
): ViewNode {
  const sourceSections = inspection.sources.map((group) =>
    el(
      "section",
      { "aria-label": `Source ${plain(group.source)}` },
      el("h4", {}, `Source: ${plain(group.source)}`),
      el(
        "ul",
        {},
        ...group.listings.map((entry) =>
          renderSourceRow(
            inspection.resultId,
            entry,
            activeSourceKey === entry.sourceKey,
          ),
        ),
      ),
    ),
  );

  return el(
    "section",
    {
      "aria-label": `Inspect ${plain(inspection.name)}`,
      "data-inspected-result-id": inspection.resultId,
    },
    el(
      "h2",
      {},
      `Inspect: ${plain(inspection.name)} (id: ${plain(inspection.resultId)})`,
    ),
    el("p", {}, originSummaryText(inspection)),
    inspection.disclosureNode,
    el(
      "section",
      { "aria-label": "Source contributions" },
      el("h3", {}, "Source contributions"),
      ...(sourceSections.length > 0
        ? sourceSections
        : [el("p", {}, "No contributing listings.")]),
    ),
    actionForm(
      MERGED_LISTING_BACK_TO_LIST_ACTION,
      {},
      el("button", { type: "submit" }, "Back to results list"),
    ),
  );
}

/**
 * Create a stateful controller for expanding one merged result, inspecting
 * source contributions, and navigating back from a source row to its merged
 * result across refreshed mergeListings snapshots.
 */
export function createMergedListingInspection<L extends MergeableListing>(
  initialResults: readonly MergedListing<L>[],
): MergedListingInspectionController<L> {
  let results: readonly MergedListing<L>[] = structuredClone(initialResults);
  let mode: MergedListingInspectionMode = "list";
  let expandedResultId: string | null = null;
  let focusedResultId: string | null = null;
  let activeSourceKey: string | null = null;
  let lastOutcome: MergedListingInspectionState["lastOutcome"] = "initial";
  let announcement: string | null = null;

  function findResult(resultId: string): MergedListing<L> | undefined {
    return results.find((item) => item.id === resultId);
  }

  function state(): MergedListingInspectionState {
    return Object.freeze({
      mode,
      expandedResultId,
      focusedResultId,
      activeSourceKey,
      resultIds: Object.freeze(results.map((item) => item.id)),
      lastOutcome,
      announcement,
    });
  }

  function inspect(resultId: string): MergedListingInspection | null {
    const result = findResult(resultId);
    if (result === undefined) return null;
    return inspectMergedListing(result, results);
  }

  function listView(): PickerView {
    const body: ViewNode[] = [mergedOriginPathDisclosure(results)];

    if (results.length === 0) {
      body.push(el("p", {}, "No merged results to inspect."));
      return {
        title: "Merged listing inspection",
        body,
        announcement,
      };
    }

    const items = results.map((result) => {
      const isFocused = focusedResultId === result.id;
      const sites =
        result.foundOn.length > 0
          ? result.foundOn.map(plain).join(", ")
          : "none";
      return el(
        "li",
        {
          "data-result-id": result.id,
          ...(isFocused ? { "data-focused-result": "true" } : {}),
        },
        el("strong", {}, plain(result.name)),
        ` (id: ${plain(result.id)}) — Found on: ${sites} `,
        actionForm(
          MERGED_LISTING_EXPAND_ACTION,
          { resultId: result.id },
          el("button", { type: "submit" }, "Expand sources"),
        ),
      );
    });

    body.push(
      el(
        "section",
        { "aria-label": "Merged results" },
        el("h3", {}, "Merged results"),
        el("ul", {}, ...items),
      ),
    );

    return {
      title: "Merged listing inspection",
      body,
      announcement,
    };
  }

  function view(): PickerView {
    if ((mode === "detail" || mode === "source") && expandedResultId !== null) {
      const inspection = inspect(expandedResultId);
      if (inspection !== null) {
        const body: ViewNode[] = [];
        if (mode === "source" && activeSourceKey !== null) {
          const entry = inspection.entries.find(
            (item) => item.sourceKey === activeSourceKey,
          );
          if (entry !== undefined) {
            body.push(
              el(
                "section",
                {
                  "aria-label": `Source row ${plain(entry.source)}`,
                  "data-source-row-key": entry.sourceKey,
                },
                el("h3", {}, `Source row: ${plain(entry.source)}`),
                el(
                  "p",
                  {},
                  `${plain(entry.name)} — ${plain(entry.basisLabel)}`,
                ),
                actionForm(
                  MERGED_LISTING_RETURN_ACTION,
                  { sourceKey: entry.sourceKey },
                  el("button", { type: "submit" }, "Back to result"),
                ),
              ),
            );
          }
        }
        body.push(mergedListingInspectionView(inspection, activeSourceKey));
        return {
          title: `Inspect: ${plain(inspection.name)}`,
          body,
          announcement,
        };
      }
    }

    return listView();
  }

  function expand(resultId: string): PickerView {
    const result = findResult(resultId);
    if (result === undefined) {
      lastOutcome = "refused-unknown-result";
      announcement =
        "The requested result is no longer available. Returned to the list without selecting another result.";
      return view();
    }

    mode = "detail";
    expandedResultId = result.id;
    focusedResultId = result.id;
    activeSourceKey = null;
    lastOutcome = "expanded";
    announcement = `Expanded ${plain(result.name)} (id: ${plain(result.id)}).`;
    return view();
  }

  function focusSource(resultId: string, sourceKey: string): PickerView {
    const inspection = inspect(resultId);
    if (inspection === null) {
      lastOutcome = "refused-unknown-result";
      announcement =
        "The requested result is no longer available. Returned to the list without selecting another result.";
      return view();
    }

    const entry = inspection.entries.find(
      (item) => item.sourceKey === sourceKey,
    );
    if (entry === undefined) {
      lastOutcome = "refused-unknown-source";
      announcement =
        "The requested source row is no longer present in this result.";
      return view();
    }

    mode = "source";
    expandedResultId = inspection.resultId;
    focusedResultId = inspection.resultId;
    activeSourceKey = entry.sourceKey;
    lastOutcome = "source-opened";
    announcement = `Viewing source ${plain(entry.source)} for ${plain(inspection.name)}.`;
    return view();
  }

  function returnFromSource(sourceKey: string): PickerView {
    const resolution = resolveReturnTargetFromSource(results, sourceKey);
    if (resolution.status === "found") {
      mode = "list";
      expandedResultId = null;
      focusedResultId = resolution.resultId;
      activeSourceKey = sourceKey;
      lastOutcome = "returned-to-result";
      announcement = `Returned to ${plain(resolution.name)} (id: ${plain(resolution.resultId)}).`;
      return view();
    }

    mode = "list";
    expandedResultId = null;
    focusedResultId = null;
    activeSourceKey = null;
    lastOutcome = "returned-to-list";
    announcement =
      resolution.reason === "withdrawn"
        ? "That listing is no longer available. Returned to the list without selecting a namesake."
        : "Multiple results now claim that listing. Returned to the list without selecting a namesake.";
    return view();
  }

  function returnToList(): PickerView {
    mode = "list";
    expandedResultId = null;
    activeSourceKey = null;
    lastOutcome = "returned-to-list";
    announcement = "Returned to the merged results list.";
    return view();
  }

  function refresh(nextResults: readonly MergedListing<L>[]): PickerView {
    results = structuredClone(nextResults);
    lastOutcome = "refreshed";

    if (activeSourceKey !== null) {
      const resolution = resolveReturnTargetFromSource(
        results,
        activeSourceKey,
      );
      if (resolution.status === "found") {
        focusedResultId = resolution.resultId;
        if (expandedResultId !== null) {
          expandedResultId = resolution.resultId;
        }
        announcement = `Results refreshed. Source row maps to ${plain(resolution.name)} (id: ${plain(resolution.resultId)}).`;
        return view();
      }

      mode = "list";
      expandedResultId = null;
      focusedResultId = null;
      activeSourceKey = null;
      announcement =
        resolution.reason === "withdrawn"
          ? "Results refreshed and the listing was withdrawn. Returned to the list without selecting a namesake."
          : "Results refreshed and the listing identity is ambiguous. Returned to the list without selecting a namesake.";
      return view();
    }

    if (
      expandedResultId !== null &&
      findResult(expandedResultId) === undefined
    ) {
      mode = "list";
      expandedResultId = null;
      focusedResultId = null;
      announcement =
        "Results refreshed and the expanded result is no longer present. Returned to the list without selecting a namesake.";
      return view();
    }

    if (focusedResultId !== null && findResult(focusedResultId) === undefined) {
      focusedResultId = null;
      announcement =
        "Results refreshed and the previously focused result is no longer present.";
      return view();
    }

    announcement = "Results refreshed.";
    return view();
  }

  function handle(values: ActionValues): PickerView {
    const action = singleValue(values, "action");
    if (action === MERGED_LISTING_EXPAND_ACTION) {
      const resultId = singleValue(values, "resultId");
      if (resultId === null) {
        lastOutcome = "refused-unknown-result";
        announcement = "Missing result identifier.";
        return view();
      }
      return expand(resultId);
    }

    if (action === MERGED_LISTING_INSPECT_SOURCE_ACTION) {
      const resultId = singleValue(values, "resultId");
      const sourceKey = singleValue(values, "sourceKey");
      if (resultId === null || sourceKey === null) {
        lastOutcome = "refused-unknown-source";
        announcement = "Missing result or source identifier.";
        return view();
      }
      return focusSource(resultId, sourceKey);
    }

    if (action === MERGED_LISTING_RETURN_ACTION) {
      const sourceKey = singleValue(values, "sourceKey");
      if (sourceKey === null) {
        lastOutcome = "refused-unknown-source";
        announcement = "Missing source identifier.";
        return view();
      }
      return returnFromSource(sourceKey);
    }

    if (action === MERGED_LISTING_BACK_TO_LIST_ACTION) {
      return returnToList();
    }

    return view();
  }

  return {
    state,
    inspect,
    view,
    handle,
    expand,
    focusSource,
    returnFromSource,
    returnToList,
    refresh,
  };
}

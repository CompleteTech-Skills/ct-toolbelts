import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type {
  BeltMatch,
  BeltSearchResult,
} from "../../core/src/belt-search.ts";
import type { CombinedSearchResults } from "../../core/src/combined-search-results.ts";
import type { LoadScore } from "../../core/src/load-score.ts";
import type { MergedListing } from "../../core/src/merge-listings.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import {
  beltView,
  type BeltViewInput,
  type BeltViewItem,
} from "./belt-view.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import { describeScore } from "./score-warning.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
  type ResultRow,
  type SearchState,
} from "./search-view.ts";

const UNKNOWN_TRUST = "Trust not known";
const DEFAULT_PUBLIC_BELTS_SOURCE = "public-belts";

export type BuildSearchSelectionInput = {
  text: string;
  combined: CombinedSearchResults;
  belts?: BeltSearchResult;
  respondingSources: number;
  /** Caller-supplied trust labels keyed by merged listing id or belt entry id. No trust is inferred. */
  trustLabels?: Readonly<Record<string, string>>;
  /** Source label used when belts.publicUnavailable is true. */
  publicBeltsSource?: string;
};

export type SearchSelectionSnapshot = {
  text: string;
  rows: readonly ResultRow[];
  skipped: readonly SkippedSource[];
  state: SearchState;
  view: PickerView;
  skillsById: ReadonlyMap<string, MergedListing<SourceListing>>;
  beltsById: ReadonlyMap<string, BeltMatch>;
};

export type SelectionItemTarget =
  | {
      kind: "belt";
      id: string;
      row: ResultRow;
      match: BeltMatch;
    }
  | {
      kind: "items";
      ids: readonly string[];
      rows: readonly ResultRow[];
      listings: readonly MergedListing<SourceListing>[];
    };

export type ResolvedSelection = {
  name: string;
  description?: string;
  items: readonly BeltViewItem[];
};

export type ResolveSelectionResult =
  { ok: true; value: ResolvedSelection } | { ok: false; message: string };

export type ScorePreviewRequest = {
  requestId: string;
  target: SelectionItemTarget;
  items: readonly BeltViewItem[];
};

export type ScorePreviewResult = {
  score: LoadScore;
  estimate: boolean;
  personPresent: boolean;
  usageBasis?: Parameters<typeof describeScore>[1]["usageBasis"];
  contextBasis?: Parameters<typeof describeScore>[1]["contextBasis"];
  usageEstimate?: Parameters<typeof describeScore>[1]["usageEstimate"];
  contextEstimate?: Parameters<typeof describeScore>[1]["contextEstimate"];
};

export type SelectSearchResultOptions = {
  requestId: string;
  values: ActionValues;
  snapshot: SearchSelectionSnapshot;
  resolveItems: (
    target: SelectionItemTarget,
  ) => ResolveSelectionResult | Promise<ResolveSelectionResult>;
  previewScore: (
    request: ScorePreviewRequest,
  ) => ScorePreviewResult | Promise<ScorePreviewResult>;
};

export type SelectSearchResultOutcome =
  | {
      ok: true;
      requestId: string;
      target: SelectionItemTarget;
      beltInput: BeltViewInput;
      view: PickerView;
    }
  | { ok: false; message: string };

function callerTrustLabel(
  id: string,
  trustLabels: Readonly<Record<string, string>> | undefined,
): string {
  if (trustLabels === undefined || !Object.hasOwn(trustLabels, id)) {
    return UNKNOWN_TRUST;
  }
  const label = trustLabels[id];
  return typeof label === "string" && label.trim() !== ""
    ? label
    : UNKNOWN_TRUST;
}

function firstNonEmpty(
  values: readonly (string | undefined)[],
): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function repositoryOwner(repo: string | undefined): string | null {
  if (repo === undefined) return null;
  const match =
    /^github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\/[A-Za-z0-9._-]+$/.exec(
      repo,
    );
  return match?.[1] ?? null;
}

function skillRowFromMerged(
  merged: MergedListing<SourceListing>,
  trustLabels: Readonly<Record<string, string>> | undefined,
): ResultRow {
  const description = firstNonEmpty(
    merged.listings.map((listing) => listing.description),
  );
  const provider = repositoryOwner(merged.origin?.repo);

  const scores: ResultRow["scores"] = merged.listings.flatMap((listing) =>
    listing.scores.map((score) => ({
      source: listing.source,
      label: score.label,
      value: score.value,
      ...(score.max === undefined ? {} : { max: score.max }),
    })),
  );

  return {
    id: merged.id,
    kind: "skill",
    name: merged.name,
    ...(description === undefined ? {} : { description }),
    provider,
    sources: [...merged.foundOn],
    trust: callerTrustLabel(merged.id, trustLabels),
    scores,
  };
}

function beltRowFromMatch(
  match: BeltMatch,
  trustLabels: Readonly<Record<string, string>> | undefined,
): ResultRow {
  const entry = match.candidate.entry;
  const description =
    entry.description !== undefined && entry.description.trim() !== ""
      ? entry.description
      : undefined;

  return {
    id: entry.id,
    kind: "belt",
    name: entry.name,
    ...(description === undefined ? {} : { description }),
    provider: entry.provider?.value ?? null,
    sources: [...new Set(entry.sources.value)],
    trust: callerTrustLabel(entry.id, trustLabels),
    scores: [],
    beltMatch: {
      covers: match.covers,
      matched: [...match.matched],
      missing: [...match.missing],
    },
  };
}

function singleValue(values: ActionValues, key: string): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const list = values[key];
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  const value = list[0];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function cloneBeltItem(item: BeltViewItem): BeltViewItem {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    ...(item.description === undefined
      ? {}
      : { description: item.description }),
    provider: item.provider,
    trust: item.trust,
    tokens: item.tokens,
    ...(item.unavailable === undefined
      ? {}
      : { unavailable: item.unavailable }),
  };
}

function cloneRow(row: ResultRow): ResultRow {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    ...(row.description === undefined ? {} : { description: row.description }),
    provider: row.provider,
    sources: [...row.sources],
    trust: row.trust,
    scores: row.scores.map((score) => ({
      source: score.source,
      label: score.label,
      value: score.value,
      ...(score.max === undefined ? {} : { max: score.max }),
    })),
    ...(row.beltMatch === undefined
      ? {}
      : {
          beltMatch: {
            covers: row.beltMatch.covers,
            matched: [...row.beltMatch.matched],
            missing: [...row.beltMatch.missing],
          },
        }),
  };
}

function cloneTarget(target: SelectionItemTarget): SelectionItemTarget {
  if (target.kind === "belt") {
    return {
      kind: "belt",
      id: target.id,
      row: cloneRow(target.row),
      match: structuredClone(target.match),
    };
  }
  return {
    kind: "items",
    ids: [...target.ids],
    rows: target.rows.map(cloneRow),
    listings: target.listings.map((listing) => structuredClone(listing)),
  };
}

/**
 * Connect combined skill results and belt matches to the search view.
 * Trust labels are caller-supplied only; no trust is inferred and no
 * connector calls or loads occur here.
 */
export function buildSearchSelection(
  input: BuildSearchSelectionInput,
): SearchSelectionSnapshot {
  const rows: ResultRow[] = [];
  const seenIds = new Set<string>();
  const skillsById = new Map<string, MergedListing<SourceListing>>();
  const beltsById = new Map<string, BeltMatch>();

  const addRow = (row: ResultRow): void => {
    if (seenIds.has(row.id)) {
      throw new RangeError(`Duplicate search result id: ${row.id}`);
    }
    seenIds.add(row.id);
    rows.push(row);
  };

  if (input.belts !== undefined) {
    for (const match of input.belts.matches) {
      const row = beltRowFromMatch(match, input.trustLabels);
      addRow(row);
      beltsById.set(row.id, structuredClone(match));
    }
  }

  for (const merged of input.combined.results) {
    const row = skillRowFromMerged(merged, input.trustLabels);
    addRow(row);
    skillsById.set(row.id, structuredClone(merged));
  }

  const skipped: SkippedSource[] = input.combined.skipped.map((entry) => ({
    ...entry,
  }));

  if (input.belts?.publicUnavailable === true) {
    const publicSource = input.publicBeltsSource ?? DEFAULT_PUBLIC_BELTS_SOURCE;
    if (!skipped.some((entry) => entry.source === publicSource)) {
      skipped.push({
        source: publicSource,
        reason: "error",
        message: "Public belts are unavailable.",
      });
    }
  }

  let beltNotice: string | undefined;
  if (input.belts?.next === "single-items") {
    beltNotice = "No match found among the belts we could check.";
    if (input.belts.publicUnavailable) {
      beltNotice += " Public belts could not be searched.";
    }
  }

  const state = searchStateFrom(
    input.text,
    rows,
    skipped,
    input.respondingSources,
    beltNotice,
  );
  const view = searchView(state);

  return {
    text: input.text,
    rows,
    skipped,
    state,
    view,
    skillsById,
    beltsById,
  };
}

/**
 * Validate a belt or single-item selection against the current search snapshot,
 * resolve it to the caller's item details, request a load score preview for
 * precisely that resolved set, and return the belt view without loading.
 */
export async function selectSearchResult(
  options: SelectSearchResultOptions,
): Promise<SelectSearchResultOutcome> {
  const requestId = options.requestId;
  if (requestId.trim() === "") {
    return { ok: false, message: "Missing request id." };
  }

  const action = singleValue(options.values, "action");
  if (action !== "view-belt" && action !== "pick-items") {
    return { ok: false, message: "Unknown search action." };
  }

  const rowsById = new Map<string, ResultRow>();
  const ambiguousIds = new Set<string>();
  for (const row of options.snapshot.rows) {
    if (rowsById.has(row.id)) {
      ambiguousIds.add(row.id);
    } else {
      rowsById.set(row.id, row);
    }
  }

  let target: SelectionItemTarget;
  if (action === "view-belt") {
    const beltId = singleValue(options.values, "belt");
    if (beltId === undefined) {
      return { ok: false, message: "Select a single belt." };
    }
    if (ambiguousIds.has(beltId)) {
      return {
        ok: false,
        message: `Selected result is ambiguous: ${beltId}. Search again.`,
      };
    }
    const row = rowsById.get(beltId);
    const match = options.snapshot.beltsById.get(beltId);
    if (row === undefined || match === undefined || row.kind !== "belt") {
      return {
        ok: false,
        message: "Selected belt is no longer available. Search again.",
      };
    }
    target = {
      kind: "belt",
      id: beltId,
      row: cloneRow(row),
      match: structuredClone(match),
    };
  } else {
    const requestedItems = Object.hasOwn(options.values, "item")
      ? options.values.item
      : undefined;
    if (Array.isArray(requestedItems)) {
      for (const id of requestedItems) {
        if (typeof id === "string" && ambiguousIds.has(id)) {
          return {
            ok: false,
            message: `Selected result is ambiguous: ${id}. Search again.`,
          };
        }
      }
    }
    const picks = readPicks(options.values, options.snapshot.rows);
    if (!picks.ok) {
      return picks;
    }
    const selectedRows: ResultRow[] = [];
    const selectedListings: MergedListing<SourceListing>[] = [];
    for (const id of picks.ids) {
      const row = rowsById.get(id);
      const listing = options.snapshot.skillsById.get(id);
      if (row === undefined || listing === undefined) {
        return {
          ok: false,
          message: `Selected item is no longer available: ${id}.`,
        };
      }
      selectedRows.push(row);
      selectedListings.push(listing);
    }
    target = {
      kind: "items",
      ids: [...picks.ids],
      rows: selectedRows.map(cloneRow),
      listings: selectedListings.map((listing) => structuredClone(listing)),
    };
  }

  let resolved: ResolveSelectionResult;
  try {
    resolved = await options.resolveItems(cloneTarget(target));
  } catch {
    return { ok: false, message: "Could not resolve selected item details." };
  }

  if (!resolved.ok) {
    return { ok: false, message: resolved.message };
  }

  if (resolved.value.items.length === 0) {
    return { ok: false, message: "No items were resolved for this selection." };
  }

  const resolvedName = resolved.value.name;
  const resolvedDescription =
    resolved.value.description === undefined ||
    resolved.value.description === ""
      ? undefined
      : resolved.value.description;

  const itemIds = new Set<string>();
  const resolvedItems: BeltViewItem[] = [];
  for (const item of resolved.value.items) {
    if (itemIds.has(item.id)) {
      return { ok: false, message: `Duplicate resolved item: ${item.id}.` };
    }
    itemIds.add(item.id);
    resolvedItems.push(cloneBeltItem(item));
  }

  let preview: ScorePreviewResult;
  try {
    preview = await options.previewScore({
      requestId,
      target: cloneTarget(target),
      items: resolvedItems
        .filter(
          (item) => item.unavailable === undefined || item.unavailable === "",
        )
        .map(cloneBeltItem),
    });
  } catch {
    return { ok: false, message: "Could not calculate load score preview." };
  }

  const warning = describeScore(structuredClone(preview.score), {
    estimate: preview.estimate,
    personPresent: preview.personPresent,
    ...(preview.usageBasis === undefined
      ? {}
      : { usageBasis: preview.usageBasis }),
    ...(preview.contextBasis === undefined
      ? {}
      : { contextBasis: preview.contextBasis }),
    ...(preview.usageEstimate === undefined
      ? {}
      : { usageEstimate: preview.usageEstimate }),
    ...(preview.contextEstimate === undefined
      ? {}
      : { contextEstimate: preview.contextEstimate }),
  });

  const beltInput: BeltViewInput = {
    requestId,
    name: resolvedName,
    ...(resolvedDescription === undefined
      ? {}
      : { description: resolvedDescription }),
    items: resolvedItems.map(cloneBeltItem),
    warning,
  };

  return {
    ok: true,
    requestId,
    target,
    beltInput,
    view: beltView(beltInput),
  };
}

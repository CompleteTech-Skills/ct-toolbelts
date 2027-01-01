import type { LibraryEntry } from "../../core/src/belt-library.ts";
import type { BeltList } from "../../core/src/belt-list.ts";
import type { BeltItem } from "../../core/src/belt-reader.ts";
import {
  resolveBeltMatch,
  type BeltRefreshReason,
  type RefreshRequiredResult,
  type ResolvedBelt,
} from "../../core/src/belt-result-resolution.ts";
import type { BeltMatch, BeltSource } from "../../core/src/belt-search.ts";
import type { FieldOrigin, IndexEntry } from "../../core/src/index-entry.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import {
  handleFilteredNavigation,
  type FilteredNavigationOptions,
  type FilteredNavigationOutcome,
  type FilteredNavigationState,
} from "./filtered-result-navigation.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

const FILTER_NAMES: readonly FilterName[] = ["task", "category", "kind"];
const PUBLIC_LIST_SOURCE = "public-belt-list";

export type BeltSelectionIdentity = {
  readonly id: string;
  readonly origin?: BeltSource;
  readonly version?: string;
  readonly name: string;
};

export type FilteredBeltRefreshReason =
  BeltRefreshReason | "not-a-belt" | "no-selection" | "ambiguous";

export type ResolveFilteredBeltOptions = {
  readonly selected: FilteredNavigationState;
  readonly matches: readonly BeltMatch[];
  readonly libraryEntries?: readonly LibraryEntry[];
  readonly publicList?: BeltList | string;
};

export type ResolvedFilteredBeltOutcome = {
  readonly ok: true;
  readonly status: "resolved";
  readonly selection: {
    readonly id: string;
    readonly origin: BeltSource;
    readonly version: string;
    readonly name: string;
  };
  readonly match: BeltMatch;
  readonly resolution: ResolvedBelt;
  readonly items: readonly BeltItem[];
  readonly navigation: FilteredNavigationState;
  readonly view: PickerView;
};

export type RefreshRequiredFilteredBeltOutcome = {
  readonly ok: false;
  readonly status: "refresh-required";
  readonly reason: FilteredBeltRefreshReason;
  readonly message: string;
  readonly refreshRequired: true;
  readonly selection?: BeltSelectionIdentity;
  readonly resolution?: RefreshRequiredResult;
  readonly navigation: FilteredNavigationState;
  readonly view: PickerView;
};

export type FilteredBeltResolutionOutcome =
  ResolvedFilteredBeltOutcome | RefreshRequiredFilteredBeltOutcome;

export type SelectAndResolveFilteredBeltOptions = FilteredNavigationOptions & {
  readonly matches: readonly BeltMatch[];
  readonly libraryEntries?: readonly LibraryEntry[];
  readonly publicList?: BeltList | string;
};

export type SelectAndResolveFilteredBeltOutcome =
  | Exclude<FilteredNavigationOutcome, { ok: true; kind: "selected" }>
  | {
      readonly ok: true;
      readonly kind: "selected";
      readonly state: FilteredNavigationState;
      readonly selectedEntry: IndexEntry;
      readonly beltResolution: FilteredBeltResolutionOutcome;
      readonly view: PickerView;
    };

function originText(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "worked out by Tool Belts"
    : "stated by the source";
}

function hiddenStateFields(
  text: string,
  filters: IndexFilters,
  offset: number,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (text !== "") hidden.text = text;
  for (const name of FILTER_NAMES) {
    const value = filters[name];
    if (value !== undefined) hidden[name] = value;
  }
  if (offset > 0) {
    hidden.offset = String(offset);
  }
  return hidden;
}

function pageNumberOf(navigation: FilteredNavigationState): number {
  return Math.floor(navigation.offset / navigation.limit) + 1;
}

function activeFiltersSummary(filters: IndexFilters): string {
  const parts: string[] = [];
  if (filters.task !== undefined) parts.push(`task=${filters.task}`);
  if (filters.category !== undefined) {
    parts.push(`category=${filters.category}`);
  }
  if (filters.kind !== undefined) parts.push(`type=${filters.kind}`);
  return parts.length === 0 ? "none" : parts.join(", ");
}

function deriveEntryOrigin(
  entry: IndexEntry,
):
  | { ok: true; origin: BeltSource }
  | { ok: false; reason: "changed" | "ambiguous"; message: string } {
  const sources = entry.sources?.value ?? [];
  const found: BeltSource[] = [];
  if (sources.includes("saved")) found.push("saved");
  if (sources.includes("imported")) found.push("imported");
  if (sources.includes(PUBLIC_LIST_SOURCE)) found.push("public");

  if (found.length === 0) {
    return {
      ok: false,
      reason: "changed",
      message:
        "Selected belt origin is unknown or has changed. Refresh results to try again.",
    };
  }
  if (found.length > 1) {
    return {
      ok: false,
      reason: "ambiguous",
      message:
        "Selected belt has multiple conflicting origins. Refresh results to try again.",
    };
  }
  return { ok: true, origin: found[0]! };
}

function backToResultsForm(navigation: FilteredNavigationState): ViewNode {
  return actionForm(
    "filter-index",
    hiddenStateFields(navigation.text, navigation.filters, navigation.offset),
    el("button", { type: "submit", id: "back-to-results" }, "Back to results"),
  );
}

function renderBeltItemNode(item: BeltItem): ViewNode {
  if (item.kind === "skill") {
    return el(
      "li",
      {},
      el("strong", {}, `${item.name} (skill)`),
      el("p", {}, `${item.repo} — ${item.path} @ ${item.commit.slice(0, 7)}`),
    );
  }
  const sourceLabel = item.package ?? item.url ?? "unspecified source";
  const toolNames = item.tools.map((tool) => tool.name).join(", ");
  return el(
    "li",
    {},
    el("strong", {}, `${item.server} (tool server)`),
    el("p", {}, `${sourceLabel} — tools: ${toolNames}`),
  );
}

function renderResolvedBeltView(
  entry: IndexEntry,
  resolution: ResolvedBelt,
  navigation: FilteredNavigationState,
): PickerView {
  const { belt } = resolution;
  const itemCount = belt.items.length;
  const itemsLabel = `${itemCount} ${itemCount === 1 ? "item" : "items"}`;

  const body: ViewNode[] = [
    el("h2", {}, belt.name),
    ...(belt.description !== undefined && belt.description !== ""
      ? [el("p", {}, belt.description)]
      : []),
    el(
      "section",
      { "aria-label": "Selected belt details" },
      el("h3", {}, "Belt details"),
      el(
        "dl",
        {},
        el("dt", {}, "Identity"),
        el("dd", {}, resolution.id),
        el("dt", {}, "Origin"),
        el("dd", {}, resolution.source),
        el("dt", {}, "Version"),
        el("dd", {}, resolution.version),
        el("dt", {}, "Category"),
        el(
          "dd",
          {},
          entry.category === undefined
            ? "Category not known"
            : `${entry.category.value} (${originText(entry.category.origin)})`,
        ),
      ),
    ),
    el(
      "section",
      { "aria-label": "Belt items" },
      el("h3", {}, "Items"),
      el(
        "ol",
        { id: "resolved-belt-items" },
        ...belt.items.map(renderBeltItemNode),
      ),
    ),
    backToResultsForm(navigation),
  ];

  return {
    title: belt.name,
    body,
    announcement: `Resolved ${resolution.source} belt ${resolution.name} version ${resolution.version} (${itemsLabel}).`,
  };
}

function renderRefreshRequiredView(
  message: string,
  navigation: FilteredNavigationState,
  entry: IndexEntry | null,
): PickerView {
  const pageNumber = pageNumberOf(navigation);
  const queryLabel = navigation.text === "" ? "none" : navigation.text;
  const filtersLabel = activeFiltersSummary(navigation.filters);
  const title = entry === null ? "Refresh required" : entry.name;

  return {
    title,
    body: [
      el(
        "section",
        { "aria-label": "Refresh required" },
        el("h2", {}, "Refresh required"),
        el("p", { id: "refresh-message" }, message),
        el(
          "p",
          {},
          `Active search: ${queryLabel}. Filters: ${filtersLabel}. Page: ${pageNumber}.`,
        ),
      ),
      backToResultsForm(navigation),
    ],
    announcement: `${message} Active search, filters, and page ${pageNumber} were preserved.`,
  };
}

function buildRefreshOutcome(
  reason: FilteredBeltRefreshReason,
  message: string,
  navigation: FilteredNavigationState,
  entry: IndexEntry | null,
  extra?: {
    selection?: BeltSelectionIdentity;
    resolution?: RefreshRequiredResult;
  },
): RefreshRequiredFilteredBeltOutcome {
  return {
    ok: false,
    status: "refresh-required",
    reason,
    message,
    refreshRequired: true,
    ...(extra?.selection === undefined ? {} : { selection: extra.selection }),
    ...(extra?.resolution === undefined
      ? {}
      : { resolution: extra.resolution }),
    navigation,
    view: renderRefreshRequiredView(message, navigation, entry),
  };
}

/**
 * Resolve a belt selected through filtered navigation to its exact definition
 * by matching identity, origin, and version against supplied BeltMatch records,
 * then delegating to resolveBeltMatch using supplied local library entries or
 * an already downloaded public belt list.
 *
 * Never matches by display name. Always preserves active query, filters, and
 * page metadata so returning to results restores them unchanged.
 */
export function resolveSelectedBeltFromNavigation(
  options: ResolveFilteredBeltOptions,
): FilteredBeltResolutionOutcome {
  const navigation = options.selected;
  const entry = navigation.selectedEntry;

  if (entry === null) {
    return buildRefreshOutcome(
      "no-selection",
      "No belt is currently selected. Refresh results and select a belt.",
      navigation,
      null,
    );
  }

  if (entry.kind.value !== "belt") {
    return buildRefreshOutcome(
      "not-a-belt",
      "Selected result is not a belt.",
      navigation,
      entry,
      {
        selection: {
          id: entry.id,
          ...(entry.version === undefined ? {} : { version: entry.version }),
          name: entry.name,
        },
      },
    );
  }

  const originResult = deriveEntryOrigin(entry);
  if (!originResult.ok) {
    return buildRefreshOutcome(
      originResult.reason,
      originResult.message,
      navigation,
      entry,
      {
        selection: {
          id: entry.id,
          ...(entry.version === undefined ? {} : { version: entry.version }),
          name: entry.name,
        },
      },
    );
  }

  const origin = originResult.origin;
  const version = entry.version;
  const selectionIdentity: BeltSelectionIdentity = {
    id: entry.id,
    origin,
    ...(version === undefined ? {} : { version }),
    name: entry.name,
  };

  if (typeof version !== "string" || version.trim() === "") {
    return buildRefreshOutcome(
      "changed",
      "Selected belt has no version to verify. Refresh results before opening it.",
      navigation,
      entry,
      { selection: selectionIdentity },
    );
  }

  // Exact match by identity, origin, and version — never by display name.
  const exactMatches = options.matches.filter(
    (match) =>
      match.candidate.entry.kind.value === "belt" &&
      match.candidate.entry.id === entry.id &&
      match.candidate.source === origin &&
      match.candidate.entry.version === version,
  );

  if (exactMatches.length === 0) {
    const idAndOriginMatches = options.matches.filter(
      (match) =>
        match.candidate.entry.kind.value === "belt" &&
        match.candidate.entry.id === entry.id &&
        match.candidate.source === origin,
    );
    if (idAndOriginMatches.length > 0) {
      return buildRefreshOutcome(
        "changed",
        "Selected belt version has changed since results were loaded. Refresh results before opening it.",
        navigation,
        entry,
        { selection: selectionIdentity },
      );
    }
    return buildRefreshOutcome(
      "missing",
      "Selected belt is no longer available. Refresh results before opening it.",
      navigation,
      entry,
      { selection: selectionIdentity },
    );
  }

  if (exactMatches.length > 1) {
    return buildRefreshOutcome(
      "ambiguous",
      "Multiple matching belt records share the same identity, origin, and version. Refresh results before opening it.",
      navigation,
      entry,
      { selection: selectionIdentity },
    );
  }

  const matched = structuredClone(exactMatches[0]!);
  const resolution = resolveBeltMatch({
    match: matched,
    ...(options.libraryEntries === undefined
      ? {}
      : { libraryEntries: options.libraryEntries }),
    ...(options.publicList === undefined
      ? {}
      : { publicList: options.publicList }),
  });

  if (resolution.status === "refresh-required") {
    return buildRefreshOutcome(
      resolution.reason,
      resolution.message,
      navigation,
      entry,
      { selection: selectionIdentity, resolution },
    );
  }

  return {
    ok: true,
    status: "resolved",
    selection: {
      id: resolution.id,
      origin: resolution.source,
      version: resolution.version,
      name: resolution.name,
    },
    match: matched,
    resolution,
    items: resolution.belt.items,
    navigation,
    view: renderResolvedBeltView(entry, resolution, navigation),
  };
}

/**
 * Handle a submitted filtered navigation form action and, when a result is
 * selected, immediately resolve it to its exact belt definition while keeping
 * active query, filters, and page state intact.
 */
export function selectAndResolveFilteredBelt(
  index: Pick<LocalIndex, "all">,
  values: ActionValues,
  options: SelectAndResolveFilteredBeltOptions,
): SelectAndResolveFilteredBeltOutcome {
  const navOutcome = handleFilteredNavigation(index, values, {
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.previous === undefined ? {} : { previous: options.previous }),
  });

  if (!navOutcome.ok || navOutcome.kind !== "selected") {
    return navOutcome;
  }

  const beltResolution = resolveSelectedBeltFromNavigation({
    selected: navOutcome.state,
    matches: options.matches,
    ...(options.libraryEntries === undefined
      ? {}
      : { libraryEntries: options.libraryEntries }),
    ...(options.publicList === undefined
      ? {}
      : { publicList: options.publicList }),
  });

  return {
    ok: true,
    kind: "selected",
    state: navOutcome.state,
    selectedEntry: navOutcome.selectedEntry!,
    beltResolution,
    view: beltResolution.view,
  };
}

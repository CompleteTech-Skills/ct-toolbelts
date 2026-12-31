import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { BeltMatch, BeltSource } from "../../core/src/belt-search.ts";
import type { IndexEntry } from "../../core/src/index-entry.ts";
import {
  entryDetails,
  formatLine,
  validateIndexPagination,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import type { LocalQuerySession } from "../../core/src/local-query-pages.ts";
import type { MergedListing } from "../../core/src/merge-listings.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
  type FilteredNavigationState,
} from "./filtered-result-navigation.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type ViewNode,
} from "./picker-view.ts";
import {
  createSearchPickerActionLoop,
  SEARCH_PICKER_BACK_ACTION,
  type SearchPickerActionLoop,
  type SearchPickerActionLoopOptions,
} from "./search-picker-action-loop.ts";
import type { SearchSelectionSnapshot } from "./search-result-selection.ts";
import { searchStateFrom, type ResultRow } from "./search-view.ts";

/**
 * Supply selection records by local index ID. The search picker looks up
 * individual skills and tools in skillsById and whole belts in beltsById.
 */
export type FilterPickerActionLoopOptions = Omit<
  SearchPickerActionLoopOptions,
  "search"
> &
  Pick<SearchSelectionSnapshot, "skillsById" | "beltsById"> & {
    index: Pick<LocalIndex, "all">;
    limit?: number;
  };

// A local query requires text or a filter. After the last removal, page
// the entire index in the same ID order as filter-only results.
function unfilteredSession(
  entries: readonly IndexEntry[],
  limit: number,
  offset: number,
): LocalQuerySession {
  const total = entries.length;
  const readPage: LocalQuerySession["readPage"] = (options) => {
    const { limit: size, offset: start } = validateIndexPagination({
      limit,
      ...options,
    });
    const hits = entries.slice(start, start + size).map((entry) => ({
      id: entry.id,
      line: formatLine(entry),
      matched: [],
    }));
    return {
      hits,
      total,
      hidden: { total: 0, best: [] },
      ...(start + size < total ? { nextOffset: start + size } : {}),
    };
  };
  const result = readPage({ offset });
  let current = result;
  return {
    result,
    details: (id) => entryDetails(entries, id),
    rankedEvidence: () => entries.map(({ id }) => ({ id, matched: [] })),
    readPage,
    page(options) {
      current = readPage(options);
      return current;
    },
    nextPage(from = current) {
      if (from.nextOffset === undefined) return undefined;
      return this.page({ offset: from.nextOffset });
    },
  };
}

function unfilteredPage(
  index: Pick<LocalIndex, "all">,
  browse: FilteredNavigationState,
  requestedOffset: number,
): FilteredNavigationState {
  const entries = index
    .all()
    .map((entry) => inferFields(structuredClone(entry)))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const total = entries.length;
  if (!total) return browse;
  const { limit } = browse;
  const offset = Math.min(
    requestedOffset,
    Math.floor((total - 1) / limit) * limit,
  );
  const session = unfilteredSession(entries, limit, offset);
  const { result } = session;
  const state = { ...browse, session, result, offset };
  const items = result.hits.map(({ id }, i) => {
    const selected = handleFilteredNavigation(
      index,
      { action: ["select-result"], id: [id] },
      { previous: state },
    );
    if (!selected.ok) throw new Error(selected.message);
    return el(
      "li",
      { id: `result-item-${i}` },
      ...detailSections(selected.view.body),
      actionForm(
        "select-result",
        { id, offset: String(offset) },
        el(
          "button",
          { type: "submit", id: `select-result-${i}` },
          `View details for ${selected.view.title}`,
        ),
      ),
    );
  });
  const pageNumber = Math.floor(offset / limit) + 1;
  const body = browse.view.body.filter(
    (node) => typeof node !== "string" && node.tag !== "p",
  );
  body.push(
    el(
      "section",
      { "aria-label": "Results" },
      el("h2", {}, "Results"),
      el("ol", { id: "filtered-results" }, ...items),
    ),
  );
  function pageButton(id: string, label: string, target: number) {
    return actionForm(
      "filter-index",
      { offset: String(target) },
      el("button", { type: "submit", id }, label),
    );
  }
  const controls = [];
  if (offset > 0) {
    controls.push(
      pageButton("page-prev", "Previous page", Math.max(0, offset - limit)),
    );
  }
  if (result.nextOffset !== undefined) {
    controls.push(pageButton("page-next", "Next page", result.nextOffset));
  }
  if (controls.length) {
    body.push(
      el(
        "section",
        { "aria-label": "Result pages" },
        el("h2", {}, `Page ${pageNumber}`),
        ...controls,
      ),
    );
  }
  const announcement = `${items.length} of ${total} ${total === 1 ? "result" : "results"}, page ${pageNumber}.`;
  return { ...state, view: { ...browse.view, body, announcement } };
}

function detailSections(body: readonly ViewNode[]) {
  return body.filter(
    (node) => typeof node !== "string" && node.tag === "section",
  );
}

// Follow filtered-selection-belt-resolution's single-origin rule.
function beltOrigin(entry: IndexEntry): BeltSource | undefined {
  const sources = entry.sources.value;
  const origins: BeltSource[] = [];
  if (sources.includes("saved")) origins.push("saved");
  if (sources.includes("imported")) origins.push("imported");
  if (sources.includes("public-belt-list")) origins.push("public");
  return origins.length === 1 ? origins[0] : undefined;
}

// Saved belt IDs remain stable across versions.
function matchesIndexedBelt(
  entry: IndexEntry,
  { candidate }: BeltMatch,
): boolean {
  const origin = beltOrigin(entry);
  return (
    candidate.entry.kind.value === "belt" &&
    candidate.entry.id === entry.id &&
    origin !== undefined &&
    candidate.source === origin &&
    beltOrigin(candidate.entry) === origin &&
    typeof entry.version === "string" &&
    entry.version.trim() !== "" &&
    candidate.entry.version === entry.version
  );
}

// Keep the index order and omit off-page records, including hidden hits.
function pageSnapshot(
  page: FilteredNavigationState,
  options: FilterPickerActionLoopOptions,
): SearchSelectionSnapshot | null {
  const { text, result, session, view } = page;
  if (result === null || session === null) return null;
  const skillsById = new Map<string, MergedListing<SourceListing>>();
  const beltsById = new Map<string, BeltMatch>();
  const rows: ResultRow[] = [];
  for (const { id } of result.hits) {
    const entry = session.details(id);
    if (!entry) continue;
    rows.push({
      id,
      name: entry.name,
      kind: entry.kind.value,
      description: entry.description,
      provider: entry.provider?.value ?? null,
      sources: entry.sources.value,
      trust: "Trust not known",
      scores: [],
    });
    if (entry.kind.value === "belt") {
      const match = options.beltsById.get(id);
      if (match && matchesIndexedBelt(entry, match)) {
        beltsById.set(id, structuredClone(match));
      }
    } else {
      const listing = options.skillsById.get(id);
      if (listing) skillsById.set(id, structuredClone(listing));
    }
  }
  return {
    text,
    rows,
    skipped: [],
    state: searchStateFrom(text, rows, [], 1),
    view,
    skillsById,
    beltsById,
  };
}

/** Use the local navigation forms for browsing and the search picker for previews. */
export function createFilterPickerActionLoop(
  options: FilterPickerActionLoopOptions,
): SearchPickerActionLoop {
  let page = startFilteredNavigation(options.index, { limit: options.limit });
  let view = page.view;
  let snapshot: SearchSelectionSnapshot | null = null;
  let revision = 0;
  const search = createSearchPickerActionLoop({
    async resolveItems(target) {
      const request = revision;
      const resolved = await options.resolveItems(target);
      // The picker discards late views. Also stop before scoring a stale choice.
      return request === revision
        ? resolved
        : { ok: false, message: "The selection has changed." };
    },
    // The search loop reads this callback once per selection, before it
    // awaits resolution. A newer action can arrive as that await resumes.
    get previewScore(): SearchPickerActionLoopOptions["previewScore"] {
      const request = revision;
      return (input) => {
        if (request !== revision) throw new Error("The selection has changed.");
        return options.previewScore(input);
      };
    },
    requestId: options.requestId,
    search(text) {
      if (!snapshot) throw new Error("No active results.");
      return { ...snapshot, text };
    },
  });

  function notice(message: string) {
    revision++;
    view = {
      ...page.view,
      body: [el("p", { class: "error" }, message), ...page.view.body],
      announcement: message,
    };
    return renderUpdate(view);
  }

  async function filter(values: ActionValues) {
    const next = handleFilteredNavigation(options.index, values, {
      previous: page,
    });
    if (!next.ok) return notice(next.message);
    revision++;
    // A last-filter suggestion sends only the action. A cleared form
    // includes the empty fields, and should still reset to category browse.
    const removeLast =
      page.result?.total === 0 &&
      page.text === "" &&
      Object.keys(page.filters).length === 1 &&
      Object.keys(values).length === 1;
    const pagingAll =
      page.result !== null &&
      page.text === "" &&
      Object.keys(page.filters).length === 0 &&
      Object.hasOwn(values, "offset") &&
      Object.keys(values).length === 2;
    page =
      next.kind === "browse" && (removeLast || pagingAll)
        ? unfilteredPage(
            options.index,
            next.state,
            Number(values.offset?.[0] ?? 0),
          )
        : next.state;
    snapshot = pageSnapshot(page, options);
    view = page.view;
    if (snapshot) {
      // The search loop requires a nonempty lookup key. For filter-only
      // pages use the browse title internally, never as a local query.
      await search.actions.search({
        action: ["search"],
        text: [page.text || page.view.title],
      });
    }
    return renderUpdate(view);
  }

  async function preview(values: ActionValues) {
    const action = values.action[0];
    const ids =
      action === "pick-items"
        ? values.item
        : action === "view-belt"
          ? values.belt
          : values.id;
    if (
      !snapshot ||
      !Array.isArray(ids) ||
      ids.length === 0 ||
      (action !== "pick-items" && ids.length !== 1) ||
      ids.length > snapshot.rows.length
    ) {
      return notice("Choose a result on the current page.");
    }

    const details: ViewNode[] = [];
    let selection = values;
    for (const id of ids) {
      const selected = handleFilteredNavigation(
        options.index,
        action === "select-result"
          ? values
          : { action: ["select-result"], id: [id] },
        { previous: page },
      );
      if (!selected.ok) return notice(selected.message);
      if (
        selected.selectedEntry?.kind.value === "belt" &&
        !snapshot.beltsById.has(id)
      ) {
        return notice(
          "Could not verify the selected belt. Refresh results before opening it.",
        );
      }
      // Keep the navigation's stated and worked-out fields, with just one
      // return control supplied by the search picker.
      details.push(...detailSections(selected.view.body));
      if (action === "select-result") {
        selection =
          selected.selectedEntry?.kind.value === "belt"
            ? { action: ["view-belt"], belt: [id] }
            : { action: ["pick-items"], item: [id] };
      }
    }

    const request = ++revision;
    await search.actions[selection.action[0]](selection);
    if (request !== revision) return renderUpdate(view);
    const result = search.currentView();
    const hasBackAction = result.body.some(
      (node) =>
        typeof node !== "string" &&
        node.tag === "form" &&
        node.children.some(
          (child) =>
            typeof child !== "string" &&
            child.attrs.name === "action" &&
            child.attrs.value === SEARCH_PICKER_BACK_ACTION,
        ),
    );
    if (!hasBackAction) {
      return notice(result.announcement ?? "Could not open this result.");
    }
    view = { ...result, body: [...details, ...result.body] };
    return renderUpdate(view);
  }

  type Handler = SearchPickerActionLoop["actions"][string];
  function bind(name: string, handler: Handler): Handler {
    return async (values) => {
      const action = values.action;
      if (name === "search" && action === undefined) return handler(values);
      if (!Array.isArray(action) || action.length !== 1 || action[0] !== name) {
        return notice("Invalid picker action.");
      }
      return handler(values);
    };
  }

  const actions: SearchPickerActionLoop["actions"] = {
    "filter-index": bind("filter-index", filter),
    search: bind("search", async (values) => {
      const filters = Object.fromEntries(
        Object.entries(page.filters).map(([key, value]) => [key, [value]]),
      );
      return filter({ ...filters, ...values, action: ["filter-index"] });
    }),
    "select-result": bind("select-result", preview),
    "pick-items": bind("pick-items", preview),
    "view-belt": bind("view-belt", preview),
    [SEARCH_PICKER_BACK_ACTION]: bind(
      SEARCH_PICKER_BACK_ACTION,
      async (values) => {
        revision++;
        view = page.view;
        await search.actions[SEARCH_PICKER_BACK_ACTION](values);
        return renderUpdate(view);
      },
    ),
  };

  return {
    script: search.script,
    style: search.style,
    page: async () => renderPage(view),
    currentView: () => view,
    currentSnapshot: () => snapshot,
    actions,
  };
}

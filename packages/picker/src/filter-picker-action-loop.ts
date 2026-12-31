import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { BeltMatch } from "../../core/src/belt-search.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import type { MergedListing } from "../../core/src/merge-listings.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
  type FilteredNavigationState,
} from "./filtered-result-navigation.ts";
import {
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
      if (match) beltsById.set(id, structuredClone(match));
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
    previewScore: options.previewScore,
    requestId: options.requestId,
    search(text) {
      if (!snapshot) throw new Error("No active results.");
      return { ...snapshot, text };
    },
  });

  function notice(message: string) {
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
    snapshot = pageSnapshot(next.state, options);
    page = next.state;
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
      // Keep the navigation's stated and worked-out fields, with just one
      // return control supplied by the search picker.
      details.push(
        ...selected.view.body.filter(
          (node) => typeof node !== "string" && node.tag === "section",
        ),
      );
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

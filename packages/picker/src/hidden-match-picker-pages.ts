import type { IndexEntry } from "../../core/src/index-entry.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import {
  queryHiddenMatchDetail,
  type HiddenFilterFailure,
} from "../../core/src/query-hidden-match-detail.ts";
import { queryHiddenResultPage } from "../../core/src/query-hidden-result-paging.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

type Search = Pick<FilteredNavigationState, "text" | "filters" | "limit">;

function snapshot(
  visible: FilteredNavigationState,
  entries: readonly IndexEntry[],
) {
  const { text, filters, limit, view } = visible;
  const available =
    visible.selectedEntry === null && (visible.result?.hidden.total ?? 0) > 0;
  const inferred = available
    ? entries.map((entry) => inferFields(structuredClone(entry)))
    : [];
  return {
    query: { text, filters: { ...filters }, limit },
    view,
    available,
    entries: inferred,
    byId: new Map(inferred.map((entry) => [entry.id, entry])),
  };
}

function sameQuery(a: Search, b: Search): boolean {
  return (
    a.text === b.text &&
    a.limit === b.limit &&
    a.filters.task === b.filters.task &&
    a.filters.category === b.filters.category &&
    a.filters.kind === b.filters.kind
  );
}

function failureNodes({
  field,
  requested,
  stored,
}: HiddenFilterFailure): ViewNode[] {
  const labels = {
    kind: "Type",
    task: "Task",
    category: "Category",
    useCase: "Use case",
  };
  let value = "Missing";
  if (stored.status !== "absent" && stored.value.length > 0) {
    const text = Array.isArray(stored.value)
      ? stored.value.join(", ")
      : stored.value;
    const origin =
      stored.status === "inferred"
        ? "inferred by Tool Belts"
        : "stated by the source";
    value = `${text} (${origin})`;
  }
  return [
    el("dt", {}, `${labels[field]} filter “${requested}”`),
    el("dd", {}, value),
  ];
}

function hiddenRows(
  { entries, byId, query }: ReturnType<typeof snapshot>,
  offset: number,
) {
  const page = queryHiddenResultPage(entries, { ...query, offset });
  const rows = page.hits.map((hit) => {
    const entry = byId.get(hit.id)!;
    const detail = queryHiddenMatchDetail([entry], hit.id, query);
    if (detail.status !== "available")
      throw new Error("Hidden match is missing from the search snapshot");
    return el(
      "li",
      {},
      el("h3", {}, entry.name),
      ...(entry.description ? [el("p", {}, entry.description)] : []),
      el("p", {}, "Hidden by these filters"),
      el("dl", {}, ...detail.failures.flatMap(failureNodes)),
    );
  });
  return { rows, total: page.total, nextOffset: page.nextOffset };
}

function pageAnnouncement(
  offset: number,
  count: number,
  total: number,
  limit: number,
): string {
  if (!total) return "No text matches are hidden by these filters.";
  const range =
    count === 1
      ? `match ${offset + 1}`
      : `matches ${offset + 1} to ${offset + count}`;
  return `Hidden ${range} of ${total}. Page ${Math.floor(offset / limit) + 1} of ${Math.ceil(total / limit)}.`;
}

/**
 * Supply the same local entries used for filtered navigation, including on refresh.
 * The host handles ordinary filtered navigation actions. Only the review forms
 * emitted for the current view can move the separate hidden page cursor.
 */
export function createHiddenMatchPickerPages(
  visible: FilteredNavigationState,
  entries: readonly IndexEntry[],
) {
  let search = snapshot(visible, entries);
  let revision = 0;

  function render(offset: number | null) {
    const { query, available } = search;
    const { limit, text } = query;
    const targets = new Map<string, number | null>();
    const version = String(++revision);
    function control(action: string, label: string, target: number | null) {
      targets.set(action, target);
      return actionForm(
        action,
        { version },
        el("button", { type: "submit", id: action }, label),
      );
    }

    if (offset === null) {
      const view = available
        ? {
            ...search.view,
            body: [
              ...search.view.body,
              control("review-hidden-matches", "Review hidden matches", 0),
            ],
          }
        : search.view;
      return { view, offset, version, targets };
    }

    let page = !available
      ? { rows: [], total: 0, nextOffset: undefined }
      : hiddenRows(search, offset);
    if (offset > 0 && offset >= page.total) {
      offset = Math.max(0, Math.floor((page.total - 1) / limit) * limit);
      if (page.total > 0) page = hiddenRows(search, offset);
    }
    const { rows, total, nextOffset } = page;
    const announcement = pageAnnouncement(offset, rows.length, total, limit);
    const body: ViewNode[] = [
      el("h2", {}, `Hidden text matches for “${text}”`),
      el("p", {}, announcement),
    ];
    if (rows.length)
      body.push(el("ol", { start: String(offset + 1) }, ...rows));
    if (offset > 0)
      body.push(
        control(
          "previous-hidden-matches",
          "Previous hidden matches",
          offset - limit,
        ),
      );
    if (nextOffset !== undefined)
      body.push(
        control("next-hidden-matches", "Next hidden matches", nextOffset),
      );
    body.push(
      control("return-filtered-results", "Return to filtered results", null),
    );
    const view: PickerView = {
      title: "Review hidden matches",
      body,
      announcement,
    };
    return { view, offset, version, targets };
  }

  let current = render(null);
  return {
    get view(): PickerView {
      return current.view;
    },
    handle(values: ActionValues): boolean {
      if (
        Object.keys(values).length !== 2 ||
        !Object.hasOwn(values, "action") ||
        !Object.hasOwn(values, "version") ||
        !Array.isArray(values.action) ||
        values.action.length !== 1 ||
        !Array.isArray(values.version) ||
        values.version.length !== 1 ||
        values.version[0] !== current.version
      )
        return false;
      const target = current.targets.get(values.action[0]);
      if (target === undefined) return false;
      current = render(target);
      return true;
    },
    refresh(
      visible: FilteredNavigationState,
      entries: readonly IndexEntry[],
    ): void {
      const next = snapshot(visible, entries);
      const reviewing =
        current.offset !== null &&
        next.query.text !== "" &&
        visible.selectedEntry === null;
      const offset = sameQuery(search.query, next.query) ? current.offset : 0;
      search = next;
      current = render(reviewing ? offset : null);
    },
  };
}

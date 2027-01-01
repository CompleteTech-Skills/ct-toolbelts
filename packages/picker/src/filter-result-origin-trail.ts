import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { searchValueMatchesQueryWord } from "../../core/src/index-search.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import type { IndexFilters } from "./index-filters.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

type Field = {
  label: string;
  values: string[];
  origin?: FieldOrigin;
  active: boolean;
};

function fieldsFor(entry: IndexEntry, filters: IndexFilters): Field[] {
  const { task } = filters;
  // A task query can match several full labels. All its words must occur
  // within one label, and those labels still count as just one filter.
  const tasks =
    entry.tasks?.value
      .map(taskText)
      .filter(
        (value) =>
          task === undefined || searchValueMatchesQueryWord(value, task),
      ) ?? [];
  return [
    {
      label: "Task",
      values: tasks,
      origin: entry.tasks?.origin,
      active: task !== undefined,
    },
    {
      label: "Category",
      values: entry.category ? [entry.category.value] : [],
      origin: entry.category?.origin,
      active: filters.category !== undefined,
    },
    {
      label: "Type",
      values: [entry.kind.value],
      origin: entry.kind.origin,
      active: filters.kind !== undefined,
    },
  ];
}

function describeField({ label, values, origin, active }: Field): string {
  const status = active ? "" : " (filter inactive)";
  if (!values.length) return `${label} unavailable${status}.`;
  const source =
    origin === "worked-out" ? "inferred by Tool Belts" : "stated by the source";
  return `${label} ${values.map((value) => `“${value}”`).join(", ")} (${source})${status}.`;
}

const list = new Intl.ListFormat("en");

function pageRows(
  state: FilteredNavigationState,
  revision: number,
  focusIds = new Map<string, string>(),
) {
  const { filters, result, session, selectedEntry, offset } = state;
  if (
    !result ||
    !session ||
    selectedEntry ||
    Object.values(filters).filter((value) => value !== undefined).length < 2
  )
    return [];

  return result.hits.map(({ id }, index) => {
    const entry = session.details(id);
    if (!entry) throw new Error("Result missing from filtered query snapshot");
    const fields = fieldsFor(entry, filters);
    const inferred = fields
      .filter((field) => field.active && field.origin === "worked-out")
      .map((field) => field.label.toLowerCase());
    const summary =
      inferred.length === 0
        ? "All active filter values were stated by the source."
        : `${inferred.length} active ${inferred.length === 1 ? "filter relies" : "filters rely"} on inferred values for ${list.format(inferred)}.`;
    return {
      id,
      focusId: focusIds.get(id) ?? `filter-origin-${revision}-${index}`,
      rank: offset + index + 1,
      name: entry.name,
      multiple: inferred.length > 1,
      summary,
      descriptions: fields.map(describeField),
    };
  });
}

type Row = ReturnType<typeof pageRows>[number];

function detailView(row: Row, version: string): PickerView {
  const heading = `Result ${row.rank}, ${row.name}`;
  return {
    title: "Filter origins",
    body: [
      el("h2", {}, heading),
      el("p", {}, row.summary),
      el(
        "ul",
        {},
        ...row.descriptions.map((description) => el("li", {}, description)),
      ),
      actionForm(
        "back-to-filtered-results",
        { version },
        el(
          "button",
          { type: "submit", id: row.focusId },
          `Back to results, ${heading}`,
        ),
      ),
    ],
    announcement: [heading + ".", row.summary, ...row.descriptions].join(" "),
  };
}

function reviewControl(row: Row, version: string): ViewNode {
  const summaryId = `${row.focusId}-summary`;
  return actionForm(
    "filter-result-origins",
    { version, id: row.id },
    el("p", { id: summaryId }, row.summary),
    el(
      "button",
      { type: "submit", id: row.focusId, "aria-describedby": summaryId },
      `Review filter origins for result ${row.rank}, ${row.name}`,
    ),
  );
}

function resultsView(
  base: PickerView,
  rows: Row[],
  version: string,
  fallback: boolean,
): PickerView {
  if (!rows.length) return base;
  const ranks = rows
    .filter((row) => row.multiple)
    .map((row) => String(row.rank));
  const subject =
    ranks.length === 0
      ? "No result"
      : ranks.length === 1
        ? `Result ${ranks[0]}`
        : `Results ${list.format(ranks)}`;
  const summary = `${subject} on this page ${ranks.length > 1 ? "rely" : "relies"} on inferred values for multiple filters.`;

  // Add controls beside the existing selection forms, leaving paging,
  // hidden matches and filter recovery to filtered navigation.
  function decorate(node: ViewNode): ViewNode {
    if (typeof node === "string") return node;
    if (node.attrs.id === "filtered-results") {
      return {
        ...node,
        children: node.children.map((item, index) => {
          const row = rows[index];
          if (typeof item === "string" || !row) return item;
          return {
            ...item,
            children: [...item.children, reviewControl(row, version)],
          };
        }),
      };
    }
    return node.tag === "section"
      ? { ...node, children: node.children.map(decorate) }
      : node;
  }
  const notice = fallback
    ? "The previous result is no longer on this page. "
    : "";
  return {
    ...base,
    body: base.body.map(decorate),
    announcement: `${notice}${base.announcement} ${summary}`,
  };
}

function single(values: ActionValues, key: string): string | undefined {
  const field = values[key];
  if (
    Object.hasOwn(values, key) &&
    Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
  )
    return field[0];
  return undefined;
}

/**
 * Wrap the current results page. The host handles ordinary navigation and
 * supplies its new state on refresh, including any clamped page offset.
 * Only the two origin forms on the current view are handled here.
 */
export function createFilterResultOriginTrail(
  initial: FilteredNavigationState,
) {
  let state = initial;
  let revision = 0;
  let rows = pageRows(initial, revision);
  let reviewing: Row | undefined;
  let view = resultsView(state.view, rows, String(revision), false);

  return {
    get view(): PickerView {
      return view;
    },
    handle(values: ActionValues): boolean {
      if (single(values, "version") !== String(revision)) return false;
      const action = single(values, "action");
      if (reviewing) {
        if (
          action !== "back-to-filtered-results" ||
          Object.keys(values).length !== 2
        )
          return false;
        reviewing = undefined;
        view = resultsView(state.view, rows, String(++revision), false);
        return true;
      }
      if (
        action !== "filter-result-origins" ||
        Object.keys(values).length !== 3
      )
        return false;
      const id = single(values, "id");
      const row = rows.find((row) => row.id === id);
      if (!row) return false;
      reviewing = row;
      view = detailView(row, String(++revision));
      return true;
    },
    refresh(next: FilteredNavigationState): void {
      const sameQuery =
        next.text === state.text &&
        next.filters.task === state.filters.task &&
        next.filters.category === state.filters.category &&
        next.filters.kind === state.filters.kind;
      // The picker restores focus by control ID. Carry it with the entry
      // even when the refreshed page puts a namesake in its old position.
      const previous = sameQuery ? reviewing : undefined;
      const focusIds = new Map(
        sameQuery ? rows.map((row) => [row.id, row.focusId]) : [],
      );
      const updated = pageRows(next, revision + 1, focusIds);
      const version = String(++revision);
      reviewing = updated.find((row) => row.id === previous?.id);
      if (previous && !reviewing && updated.length) {
        const position = Math.min(rows.indexOf(previous), updated.length - 1);
        updated[position].focusId = previous.focusId;
      }
      rows = updated;
      state = next;
      view = reviewing
        ? detailView(reviewing, version)
        : resultsView(state.view, rows, version, previous !== undefined);
    },
  };
}

import { isDeepStrictEqual } from "node:util";
import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import {
  queryHiddenFilterRelaxationOrder,
  type HiddenFilterRelaxation,
} from "../../core/src/query-hidden-filter-relaxation-order.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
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

type Options = {
  text?: string;
  filters?: IndexFilters;
  selectedIds?: readonly string[];
};

const names: readonly FilterName[] = ["task", "category", "kind"];

function label(filter: FilterName, filters: IndexFilters) {
  return `${filter === "kind" ? "type" : filter} “${filters[filter]}”`;
}

function snapshot(index: Pick<LocalIndex, "all">) {
  // Inference replaces worked-out fields. Keep the originals from the same
  // read so Apply can detect changes even when the preview looks identical.
  const originals = structuredClone(index.all());
  const originalsById = new Map(originals.map((entry) => [entry.id, entry]));
  if (originals.length !== originalsById.size)
    throw new TypeError("Duplicate index entry ID");

  const entries = originals.map(inferFields);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return { all: () => entries, byId, originalsById };
}

type Snapshot = ReturnType<typeof snapshot>;

function choices(source: Snapshot, state: FilteredNavigationState) {
  const { text, filters, result, selectedEntry } = state;
  const rows = new Map<FilterName, HiddenFilterRelaxation>();
  if (
    selectedEntry ||
    !result?.hits.length ||
    !text ||
    !Object.keys(filters).length
  )
    return rows;
  const report = queryHiddenFilterRelaxationOrder(source.all(), {
    text,
    filters,
  });
  for (const row of report.relaxations) {
    if (row.filter !== "useCase") rows.set(row.filter, row);
  }
  return rows;
}

function control(action: string, version: number, id: string, text: string) {
  return actionForm(
    action,
    { version: String(version) },
    el("button", { type: "submit", id }, text),
  );
}

function resultsView(
  state: FilteredNavigationState,
  rows: ReadonlyMap<FilterName, HiddenFilterRelaxation>,
  version: number,
): PickerView {
  const base = state.view;
  if (!rows.size) return base;
  const section = el(
    "section",
    { "aria-label": "Filter previews" },
    el("h2", {}, "Preview changes to the first five results"),
    ...names
      .filter((name) => rows.has(name))
      .map((name) =>
        control(
          `preview-shortlist-${name}`,
          version,
          `shortlist-${name}`,
          `Preview removing ${label(name, state.filters)}`,
        ),
      ),
  );
  return {
    ...base,
    body: [section, ...base.body],
    announcement: `${base.announcement} Preview how removing one filter would change the first five results.`,
  };
}

function marked(value: string, origin: FieldOrigin) {
  return `${value} (${origin === "worked-out" ? "inferred by Tool Belts" : "stated by the source"})`;
}

function fields(entry: IndexEntry) {
  const { category, tasks, kind, useCases } = entry;
  return el(
    "dl",
    {},
    el("dt", {}, "Type"),
    el("dd", {}, marked(kind.value, kind.origin)),
    el("dt", {}, "Category"),
    el(
      "dd",
      {},
      category ? marked(category.value, category.origin) : "Unknown",
    ),
    el("dt", {}, "Tasks"),
    el(
      "dd",
      {},
      tasks?.value.length
        ? marked(tasks.value.map(taskText).join(", "), tasks.origin)
        : "None listed",
    ),
    ...(useCases?.value.length
      ? [
          el("dt", {}, "Use cases"),
          el("dd", {}, marked(useCases.value.join(", "), useCases.origin)),
        ]
      : []),
  );
}

function previewView(
  state: FilteredNavigationState,
  byId: ReadonlyMap<string, IndexEntry>,
  selected: ReadonlySet<string>,
  filter: FilterName,
  row: HiddenFilterRelaxation,
  version: number,
): PickerView {
  const { entered, displaced, belowCutoff, remainingFilters } = row;
  const removed = label(filter, state.filters);
  const kept = names
    .filter((name) => remainingFilters[name] !== undefined)
    .map((name) => label(name, remainingFilters));
  const list = new Intl.ListFormat("en");
  function displayName(id: string) {
    const name = byId.get(id)!.name;
    return selected.has(id) ? `${name} (selected)` : name;
  }
  const groupNames = (group: readonly { id: string }[]) =>
    list.format(group.map(({ id }) => displayName(id)));
  const change = entered.length
    ? `${entered.length} new in the first five — ${groupNames(entered)}. ${displaced.length} displaced${displaced.length ? ` — ${groupNames(displaced)}` : ""}.`
    : "The first five results would be unchanged.";
  const summary = `${change} ${belowCutoff.length} additional ${belowCutoff.length === 1 ? "match" : "matches"} below rank 5.`;

  function group(
    title: string,
    items: typeof entered | typeof displaced,
  ): ViewNode {
    return el(
      "section",
      {},
      el("h2", {}, `${title} (${items.length})`),
      items.length
        ? el(
            "ul",
            {},
            ...items.map((item) => {
              const entry = byId.get(item.id)!;
              const name = displayName(item.id);
              const heading =
                "rank" in item
                  ? `Rank ${item.rank}. ${name}`
                  : `${name} moves from rank ${item.oldRank} to ${item.newRank}`;
              return el("li", {}, el("h3", {}, heading), fields(entry));
            }),
          )
        : el("p", {}, "None"),
    );
  }

  return {
    title: `Preview removing ${removed}`,
    announcement: `Preview removing ${removed}. ${summary} Search text, selection and filters are unchanged.`,
    body: [
      el(
        "p",
        {},
        `Keep the search “${state.text}”${kept.length ? ` and ${list.format(kept)}` : ""}. Your selection stays the same.`,
      ),
      el("p", {}, summary),
      control(
        `cancel-shortlist-${filter}`,
        version,
        `shortlist-${filter}`,
        "Back to unchanged results",
      ),
      group("New in the first five", entered),
      group("Displaced from the first five", displaced),
      group("Additional matches below rank 5", belowCutoff),
      control(
        `apply-shortlist-${filter}`,
        version,
        `apply-shortlist-${version}`,
        `Apply removal of ${removed}`,
      ),
    ],
  };
}

function single(values: ActionValues, name: string) {
  const field = values[name];
  if (
    Object.hasOwn(values, name) &&
    Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
  )
    return field[0];
}

/** Local filtered navigation with a separate review step for a single removal.
 * The comparison always concerns the first five, even from a later page.
 * A handled Apply may return a refreshed review instead of changing filters.
 */
export function createFilterShortlistDisplacementView(
  index: Pick<LocalIndex, "all">,
  options: Options = {},
) {
  const selected = new Set(options.selectedIds);
  let source = snapshot(index);
  let state = startFilteredNavigation(source, {
    text: options.text,
    filters: options.filters,
  });
  let rows = choices(source, state);
  let reviewing: FilterName | undefined;
  let version = 0;
  let view = resultsView(state, rows, version);

  function show(filter?: FilterName, notice = "") {
    reviewing = filter;
    version++;
    view = filter
      ? previewView(
          state,
          source.byId,
          selected,
          filter,
          rows.get(filter)!,
          version,
        )
      : resultsView(state, rows, version);
    if (notice) {
      view = {
        ...view,
        body: [el("p", {}, notice), ...view.body],
        announcement: `${notice} ${view.announcement}`,
      };
    }
  }

  function navigate(
    next: Snapshot,
    values: ActionValues,
    refresh?: FilterName,
    notice?: string,
  ) {
    const outcome = handleFilteredNavigation(next, values, { previous: state });
    if (!outcome.ok) return false;
    const updated = choices(next, outcome.state);
    source = next;
    state = outcome.state;
    rows = updated;
    show(refresh && rows.has(refresh) ? refresh : undefined, notice);
    return true;
  }

  function apply(filter: FilterName) {
    const next = snapshot(index);
    const changed = !isDeepStrictEqual(
      source.originalsById,
      next.originalsById,
    );
    const filters = changed
      ? state.filters
      : rows.get(filter)!.remainingFilters;
    const values: Record<string, string[]> = {
      action: ["filter-index"],
      text: [state.text],
    };
    for (const key of names) {
      if (filters[key] !== undefined) values[key] = [filters[key]];
    }
    if (changed) {
      values.offset = [String(state.offset)];
      return navigate(
        next,
        values,
        filter,
        "The index changed. Review the updated results. No filters changed.",
      );
    }
    return navigate(
      next,
      values,
      undefined,
      `Removed ${label(filter, state.filters)}.`,
    );
  }

  return {
    get view() {
      return view;
    },
    get state() {
      return {
        text: state.text,
        filters: { ...state.filters },
        selectedIds: [...selected],
        offset: state.offset,
        resultIds: state.result?.hits.map((hit) => hit.id) ?? [],
      };
    },
    handle(values: ActionValues): boolean {
      const action = single(values, "action");
      if (
        !reviewing &&
        (action === "filter-index" || action === "select-result")
      ) {
        return navigate(
          action === "filter-index" ? snapshot(index) : source,
          values,
        );
      }
      if (
        Object.keys(values).length !== 2 ||
        single(values, "version") !== String(version)
      )
        return false;
      if (!reviewing) {
        const filter = names.find(
          (name) => action === `preview-shortlist-${name}` && rows.has(name),
        );
        if (!filter) return false;
        show(filter);
      } else if (action === `cancel-shortlist-${reviewing}`) {
        show();
      } else if (action === `apply-shortlist-${reviewing}`) {
        return apply(reviewing);
      } else return false;
      return true;
    },
  };
}

import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  hasEffectiveQueryText,
  rankIndexEntries,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

const order: readonly FilterName[] = ["task", "category", "kind"];
const labels = { task: "task", category: "category", kind: "type" };

export type FilterRecoveryStep = {
  removed: FilterName;
  text: string;
  filters: IndexFilters;
  visibleCount: number;
  targetRank: number | null;
};

function snapshot(
  state: FilteredNavigationState,
  entries: readonly IndexEntry[],
) {
  const { text, limit, view } = state;
  const filters = { ...state.filters };
  const available =
    state.selectedEntry === null &&
    state.result?.total === 0 &&
    state.result.hidden.total > 0 &&
    hasEffectiveQueryText(text);
  const items = available
    ? entries.map((entry) => inferFields(structuredClone(entry)))
    : [];
  const hidden = new Map<
    string,
    { entry: IndexEntry; removals: FilterName[] }
  >();
  if (available) {
    const ranked = rankIndexEntries(items, { text, filters });
    if (ranked.visible.length === 0) {
      for (const { entry, hiddenBy } of ranked.hidden) {
        // Filters are conjunctive. Every failed filter must go, and removing
        // just those is sufficient. Picker order breaks ties between permutations.
        const removals = order.filter((name) => hiddenBy.includes(name));
        if (removals.length === hiddenBy.length)
          hidden.set(entry.id, { entry, removals });
      }
    }
  }
  return { text, filters, limit, view, items, hidden };
}

type Snapshot = ReturnType<typeof snapshot>;

function preview(search: Snapshot, id: string) {
  const target = search.hidden.get(id);
  if (!target) return null;
  const { text, items, limit } = search;
  const filters = { ...search.filters };
  const steps = target.removals.map((removed) => {
    delete filters[removed];
    const { visible } = rankIndexEntries(items, { text, filters });
    const rank = visible.findIndex(({ entry }) => entry.id === id) + 1;
    const step: FilterRecoveryStep = {
      removed,
      text,
      filters: { ...filters },
      visibleCount: visible.length,
      targetRank: rank || null,
    };
    return {
      step,
      examples: visible.slice(0, limit).map(({ entry }) => entry.name),
    };
  });
  return { entry: target.entry, steps };
}

type Preview = NonNullable<ReturnType<typeof preview>>;

function control(action: string, version: string, label: string) {
  return actionForm(
    action,
    { version },
    el("button", { type: "submit", id: action }, label),
  );
}

function chooser({ view, hidden }: Snapshot, version: string): PickerView {
  if (!hidden.size) return view;
  return {
    ...view,
    body: [
      ...view.body,
      el(
        "section",
        { "aria-label": "Filter recovery" },
        el("h2", {}, "Preview filter changes"),
        actionForm(
          "preview-recovery",
          { version },
          el(
            "label",
            { for: "recovery-target" },
            "Hidden match",
            el(
              "select",
              { name: "target", id: "recovery-target" },
              ...Array.from(hidden.values(), ({ entry }) =>
                el(
                  "option",
                  { value: entry.id },
                  `${entry.name} (${entry.id})`,
                ),
              ),
            ),
          ),
          el(
            "button",
            { id: "preview-recovery", type: "submit" },
            "Preview steps for this match",
          ),
        ),
      ),
    ],
  };
}

function marked(value: string, origin: FieldOrigin) {
  return `${value} (${origin === "worked-out" ? "inferred by Tool Belts" : "stated by the source"})`;
}

const list = new Intl.ListFormat("en");

function resultCount(n: number) {
  return `${n} ${n === 1 ? "result" : "results"}`;
}

function previewView(
  search: Snapshot,
  path: Preview,
  index: number,
  version: string,
): PickerView {
  const { entry, steps } = path;
  const { step, examples } = steps[index];
  const status =
    step.targetRank === null
      ? "still hidden"
      : `visible at position ${step.targetRank}`;
  const removal = ({ removed }: FilterRecoveryStep) =>
    `${labels[removed]} “${search.filters[removed]}”`;
  const removed = list.format(
    steps.slice(0, index + 1).map(({ step }) => removal(step)),
  );
  const announcement = `Step ${index + 1} of ${steps.length}. Without ${removed}, you would see ${resultCount(step.visibleCount)}. ${entry.name} would be ${status}. No filters changed.`;
  const blockers = list.format(steps.map(({ step }) => labels[step.removed]));
  const reason =
    steps.length === 1
      ? `The ${blockers} filter hides this match.`
      : `The ${blockers} filters each hide this match. It stays hidden until you remove all of them.`;
  const kept = order
    .filter((name) => step.filters[name] !== undefined)
    .map((name) => `${labels[name]} “${step.filters[name]}”`);
  return {
    title: "Preview filter changes",
    announcement,
    body: [
      el("h2", {}, `${entry.name} (${entry.id})`),
      el(
        "p",
        {},
        `Search words “${search.text}” stay the same. This preview leaves your filters unchanged.`,
      ),
      el(
        "dl",
        {},
        el("dt", {}, "Tasks"),
        el(
          "dd",
          {},
          entry.tasks?.value.length
            ? marked(
                entry.tasks.value.map(taskText).join(", "),
                entry.tasks.origin,
              )
            : "None listed",
        ),
        el("dt", {}, "Category"),
        el(
          "dd",
          {},
          entry.category
            ? marked(entry.category.value, entry.category.origin)
            : "Unknown",
        ),
        el("dt", {}, "Type"),
        el("dd", {}, marked(entry.kind.value, entry.kind.origin)),
      ),
      el("h2", {}, "Shortest sequence"),
      el("p", {}, reason),
      el(
        "ol",
        {},
        ...steps.map(({ step }, i) =>
          el(
            "li",
            i === index ? { "aria-current": "step" } : {},
            control(
              `inspect-recovery-${step.removed}`,
              version,
              `Inspect step ${i + 1}. ${i === 0 ? "Remove" : "Then remove"} ${removal(step)} (${resultCount(step.visibleCount)})`,
            ),
          ),
        ),
      ),
      el("h2", {}, `Step ${index + 1} of ${steps.length}`),
      el("p", {}, `${entry.name} would be ${status}.`),
      el(
        "p",
        {},
        kept.length
          ? `Keep ${kept.join(" and ")}.`
          : "No filters would remain.",
      ),
      ...(examples.length
        ? [
            el(
              "h3",
              {},
              examples.length === step.visibleCount
                ? `Preview of ${resultCount(step.visibleCount)}`
                : `First ${examples.length} of ${resultCount(step.visibleCount)}`,
            ),
            el("ol", {}, ...examples.map((name) => el("li", {}, name))),
          ]
        : []),
      control("return-from-recovery", version, "Back to unchanged results"),
    ],
  };
}

function single(values: ActionValues, key: string) {
  const field = values[key];
  return Object.hasOwn(values, key) &&
    Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : undefined;
}

/**
 * Append a read-only preview to an empty filtered page. Pass the same local
 * entries as filtered navigation on creation and refresh. The host continues
 * to handle the ordinary filter forms.
 */
export function createFilterRecoveryShortestPath(
  state: FilteredNavigationState,
  entries: readonly IndexEntry[],
) {
  let search = snapshot(state, entries);
  let path: Preview | null = null;
  let version = 0;
  function render(index = 0) {
    const revision = String(++version);
    return path
      ? previewView(search, path, index, revision)
      : chooser(search, revision);
  }
  let view = render();
  return {
    get view(): PickerView {
      return view;
    },
    get steps(): FilterRecoveryStep[] {
      return path ? path.steps.map(({ step }) => structuredClone(step)) : [];
    },
    handle(values: ActionValues): boolean {
      const action = single(values, "action");
      if (
        !action ||
        single(values, "version") !== String(version) ||
        Object.keys(values).length !== (path ? 2 : 3)
      )
        return false;
      if (!path) {
        const id = single(values, "target");
        if (action !== "preview-recovery" || !id) return false;
        const next = preview(search, id);
        if (!next) return false;
        path = next;
      } else if (action === "return-from-recovery") {
        path = null;
      } else {
        const index = path.steps.findIndex(
          ({ step }) => action === `inspect-recovery-${step.removed}`,
        );
        if (index < 0) return false;
        view = render(index);
        return true;
      }
      view = render();
      return true;
    },
    refresh(
      state: FilteredNavigationState,
      entries: readonly IndexEntry[],
    ): void {
      const next = snapshot(state, entries);
      const sameQuery =
        next.text === search.text &&
        order.every((name) => next.filters[name] === search.filters[name]);
      path = path && sameQuery ? preview(next, path.entry.id) : null;
      search = next;
      view = render();
    },
  };
}

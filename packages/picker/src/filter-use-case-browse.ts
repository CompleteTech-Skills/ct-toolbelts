import type { IndexEntry } from "../../core/src/index-entry.ts";
import {
  cleanOneLine,
  hasEffectiveQueryText,
  rankIndexEntries,
  type IndexFilters,
} from "../../core/src/index-search.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
  suggestRemoval,
} from "./index-filters.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

const MAX_TEXT_LENGTH = 200;
const MAX_USE_CASE_LENGTH = 120;

/** Read the extended filter-index forms without widening the shared filter parser. */
export function readUseCaseBrowseSelection(
  values: ActionValues,
):
  | { ok: true; text: string; filters: IndexFilters }
  | { ok: false; message: string } {
  const { text = [""], useCase = [""], ...base } = values;
  const parsed = readIndexFilters(base);
  if (!parsed.ok) return parsed;
  if (
    !Array.isArray(text) ||
    text.length !== 1 ||
    typeof text[0] !== "string" ||
    text[0].length > MAX_TEXT_LENGTH
  ) {
    return { ok: false, message: "Invalid search text" };
  }
  if (
    !Array.isArray(useCase) ||
    useCase.length !== 1 ||
    typeof useCase[0] !== "string" ||
    useCase[0].length > MAX_USE_CASE_LENGTH ||
    (useCase[0] !== "" && !hasEffectiveQueryText(useCase[0]))
  ) {
    return { ok: false, message: "Choose one valid use case" };
  }
  const filters: IndexFilters = parsed.filters;
  if (useCase[0] !== "") filters.useCase = useCase[0];
  return { ok: true, text: text[0], filters };
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function useCaseOption(
  value: string,
  matches: readonly IndexEntry[],
  selected: boolean,
  note?: string,
) {
  const stated = matches.filter(
    (entry) => entry.useCases?.origin === "stated",
  ).length;
  const workedOut = matches.length - stated;
  const description = [countLabel(matches.length)];
  if (stated) description.push(`${stated} stated by the source`);
  if (workedOut) description.push(`${workedOut} worked out by Tool Belts`);
  if (note) description.push(note);
  return el(
    "option",
    { value, ...(selected ? { selected: true } : {}) },
    `${value} (${description.join(", ")})`,
  );
}

function useCaseField(
  scope: readonly IndexEntry[],
  active: string | undefined,
  matches: readonly IndexEntry[],
) {
  const labels = new Map<string, string>();
  for (const entry of scope) {
    for (const raw of entry.useCases?.value ?? []) {
      const value = cleanOneLine(raw);
      const key = value.toLowerCase();
      if (!labels.has(key) && hasEffectiveQueryText(value))
        labels.set(key, value);
    }
  }

  const options = [
    el("option", { value: "" }, `Any use case (${countLabel(scope.length)})`),
  ];
  // The old wording may disappear on refresh while the same words
  // still match another label. Keep the submitted filter in both cases.
  const activeKey =
    active === undefined ? "" : cleanOneLine(active).toLowerCase();
  let note: string | undefined;
  if (active !== undefined && !labels.has(activeKey)) {
    note =
      matches.length === 0
        ? "no longer available for these filters"
        : "exact wording no longer listed";
    options.push(useCaseOption(active, matches, true, note));
  }
  for (const key of [...labels.keys()].sort()) {
    if (active !== undefined && key === activeKey) {
      options.push(useCaseOption(active, matches, true));
      continue;
    }
    const value = labels.get(key)!;
    // Count complete index matches, including longer labels, once per entry.
    const { visible } = rankIndexEntries(scope, {
      filters: { useCase: value },
    });
    options.push(
      useCaseOption(
        value,
        visible.map((hit) => hit.entry),
        false,
      ),
    );
  }
  return {
    note,
    field: el(
      "label",
      { for: "filter-use-case" },
      "Use case",
      el("select", { id: "filter-use-case", name: "useCase" }, ...options),
    ),
  };
}

// Keep the query and use case on the existing category and recovery actions.
function retainContext(
  node: ViewNode,
  text: string,
  useCase?: string,
): ViewNode {
  if (typeof node === "string") return node;
  if (node.tag === "form") {
    return {
      ...node,
      children: [
        ...node.children,
        el("input", { type: "hidden", name: "text", value: text }),
        ...(useCase === undefined
          ? []
          : [el("input", { type: "hidden", name: "useCase", value: useCase })]),
      ],
    };
  }
  return {
    ...node,
    children: node.children.map((child) => retainContext(child, text, useCase)),
  };
}

/** Review an already indexed snapshot. Preserve the picker's exact task choice
 * and let the index handle free text, use-case matching and result order. */
export function useCaseBrowseView(
  entries: readonly IndexEntry[],
  filters: IndexFilters = {},
  text = "",
): PickerView {
  const { useCase, ...other } = filters;
  const unique = [
    ...new Map(entries.map((entry) => [entry.id, entry])).values(),
  ];
  const searched = hasEffectiveQueryText(text)
    ? rankIndexEntries(unique, { text }).visible.map((hit) => hit.entry)
    : unique;
  const scope = applyIndexFilters(searched, other);
  const active = hasEffectiveQueryText(useCase) ? useCase : undefined;
  const narrowed =
    active === undefined
      ? searched
      : rankIndexEntries(searched, {
          text,
          filters: { useCase: active },
        }).visible.map((hit) => hit.entry);
  const matches =
    active === undefined ? scope : applyIndexFilters(narrowed, other);
  const { field, note } = useCaseField(scope, active, matches);
  const base = indexFilterView(narrowed, other);
  const [form, browse, ...review] = base.body;
  if (typeof form === "string" || form.tag !== "form") {
    throw new Error("Expected the index filter form");
  }
  const search = el(
    "label",
    { for: "filter-text" },
    "Search text",
    el("input", {
      type: "search",
      id: "filter-text",
      name: "text",
      value: text,
      maxlength: String(MAX_TEXT_LENGTH),
    }),
  );
  const body: ViewNode[] = [
    {
      ...form,
      children: [
        search,
        ...form.children.flatMap((child) =>
          typeof child !== "string" && child.tag === "button"
            ? [field, child]
            : [child],
        ),
      ],
    },
  ];
  let announcement = base.announcement;
  if (active !== undefined) {
    const clear = `Clear use case filter (${countLabel(scope.length)})`;
    const hidden: Record<string, string> = { text };
    if (other.task !== undefined) hidden.task = other.task;
    if (other.category !== undefined) hidden.category = other.category;
    if (other.kind !== undefined) hidden.kind = other.kind;
    body.push(
      actionForm(
        "filter-index",
        hidden,
        el("button", { type: "submit", id: "clear-use-case" }, clear),
      ),
    );
    announcement = `${announcement}. Use case “${active}”${note ? ` (${note})` : ""}.`;
    if (matches.length === 0 && scope.length > 0) announcement += ` ${clear}.`;
  }
  body.push(retainContext(browse, text, active));
  // The fallback "Remove all filters" also clears the use case, while a
  // suggestion to remove one particular filter must keep it.
  const resetAll =
    active !== undefined &&
    matches.length === 0 &&
    suggestRemoval(narrowed, other).length === 0;
  for (const node of review) {
    body.push(
      typeof node !== "string" && node.tag === "form"
        ? retainContext(node, text, resetAll ? undefined : active)
        : node,
    );
  }
  return { title: base.title, body, announcement };
}

import type { IndexEntry } from "../../core/src/index-entry.ts";
import {
  cleanOneLine,
  hasEffectiveQueryText,
  rankIndexEntries,
  type ScoredEntry,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import type { IndexFilters } from "./index-filters.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

function categoryExplanation({ category }: IndexEntry): string {
  if (!category) return "No category is recorded for this match.";
  return category.origin === "stated"
    ? `The source stated the category “${category.value}”.`
    : `Tool Belts chose “${category.value}” as the primary category.`;
}

function displayName(name: string): string {
  // Keep cleanOneLine from turning a zero-width no-break space into a space.
  return cleanOneLine(name.replace(/\uFEFF/g, "")).normalize("NFC");
}

function nameKey(name: string): string {
  // Ignore joiners and variation selectors for comparison, but preserve
  // their effect on the displayed name.
  return displayName(name.replace(/\p{Default_Ignorable_Code_Point}/gu, ""));
}

function displayId(id: string): string {
  // Keep NFC paths readable. Escape non-ASCII characters in other spellings
  // so rendering cannot collapse distinct IDs. URI encoding rejects lone surrogates.
  const escape =
    id === id.normalize("NFC")
      ? /[%\s\p{Default_Ignorable_Code_Point}]/gu
      : /[%\s]|[^\p{ASCII}\p{Surrogate}]/gu;
  return id.replace(escape, encodeURIComponent);
}

function recoveryText(
  hiddenBy: ScoredEntry["hiddenBy"],
  filters: IndexFilters,
): string {
  const remaining = [];
  if (hiddenBy.includes("task")) remaining.push(`task “${filters.task}”`);
  if (hiddenBy.includes("kind")) remaining.push(`type “${filters.kind}”`);
  if (!remaining.length)
    return "Clearing the category filter would show this match.";
  return `If you clear the category filter, this match will still be hidden by ${remaining.join(" and ")}.`;
}

/**
 * Use the entries exactly as searched. Inferring fields here would turn a
 * missing category into a guess and could replace an existing classification.
 */
export function buildFilterInferredOnlyRecovery(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): { section: ViewElement; announcement: string } | null {
  if (filters.category === undefined || !hasEffectiveQueryText(text))
    return null;
  const { hidden } = rankIndexEntries(entries, { text, filters });
  const matches = hidden.filter(({ hiddenBy }) =>
    hiddenBy.includes("category"),
  );
  const inferred = matches.filter(
    ({ entry }) => entry.category?.origin === "worked-out",
  ).length;
  if (!inferred) return null;

  const count = inferred === 1 ? "1 text match" : `${inferred} text matches`;
  const announcement = `The “${filters.category}” filter hides ${count} with ${inferred === 1 ? "a category" : "categories"} Tool Belts worked out.`;
  const heading = "Why the category filter hides matches";
  // Index IDs can contain a full listing URL. Only read them for namesakes.
  const names = new Map<string, number>();
  for (const { entry } of matches) {
    const key = nameKey(entry.name);
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  const rows = matches.map(({ entry, hiddenBy }) => {
    const name = displayName(entry.name);
    const identity =
      names.get(nameKey(entry.name)) === 1 ? "" : ` (${displayId(entry.id)})`;
    return el(
      "li",
      {},
      el("h3", {}, `${name} — ${entry.kind.value}${identity}`),
      el("p", {}, categoryExplanation(entry)),
      el("p", {}, recoveryText(hiddenBy, filters)),
    );
  });
  return {
    announcement,
    section: el(
      "section",
      { id: "category-recovery", "aria-label": heading },
      el("h2", {}, heading),
      el("p", {}, announcement),
      el(
        "p",
        {},
        `These results match “${text}”. A category that Tool Belts worked out may be wrong. Your filters have not changed.`,
      ),
      el("ol", {}, ...rows),
    ),
  };
}

/**
 * Pass the same local entries as filtered navigation on each refresh. Keep
 * the existing keyboard controls and their submitted selections unchanged.
 */
export function filterInferredOnlyRecoveryView(
  state: FilteredNavigationState,
  entries: readonly IndexEntry[],
): PickerView {
  const { view, text, filters, result, session, selectedEntry } = state;
  if (selectedEntry || !result?.hidden.total || !session || !filters.category)
    return view;

  // The preview only includes the first three hidden hits. For longer lists
  // use the full snapshot with the same field preparation as local search.
  const { best, total } = result.hidden;
  const searched =
    best.length === total
      ? best.flatMap(({ id }) => session.details(id) ?? [])
      : entries.map(inferFields);
  const recovery = buildFilterInferredOnlyRecovery(searched, text, filters);
  if (!recovery) return view;
  const body = [...view.body];
  const position = body.findIndex(
    (node) =>
      typeof node !== "string" && node.attrs["aria-label"] === "Hidden matches",
  );
  body.splice(position < 0 ? body.length : position, 0, recovery.section);
  return {
    ...view,
    body,
    announcement: [view.announcement, recovery.announcement]
      .filter(Boolean)
      .join(" "),
  };
}

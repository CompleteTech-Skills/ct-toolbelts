import type { IndexEntry } from "../../core/src/index-entry.ts";
import {
  cleanOneLine,
  hasEffectiveQueryText,
  rankIndexEntries,
  searchTermKey,
  searchValueMatchesQueryWord,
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

function originCounts(matches: Iterable<IndexEntry>) {
  let stated = 0;
  let workedOut = 0;
  for (const entry of matches) {
    if (entry.useCases?.origin === "stated") stated++;
    else workedOut++;
  }
  return { stated, workedOut };
}

function useCaseOption(
  value: string,
  { stated, workedOut }: ReturnType<typeof originCounts>,
  selected: boolean,
  note?: string,
) {
  const description = [countLabel(stated + workedOut)];
  if (stated) description.push(`${stated} stated by the source`);
  if (workedOut) description.push(`${workedOut} worked out by Tool Belts`);
  if (note) description.push(note);
  return el(
    "option",
    { value, ...(selected ? { selected: true } : {}) },
    `${value} (${description.join(", ")})`,
  );
}

type Phrase = { raw: string; entries: IndexEntry[] };
type Label = { value: string; queryKey: string; candidates: Set<Phrase>[] };

const SUBSTRING_WORD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

function fieldWords(value: string) {
  return (
    value
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}

function useCaseKeys(value: string) {
  let queryKey = searchTermKey(value);
  if (SUBSTRING_WORD.test(queryKey)) {
    // The index keeps a trailing "s" on substring queries only. Replace
    // those stems without bringing back ignored words or other plurals.
    const stems = queryKey
      .split(" ")
      .filter((word) => !SUBSTRING_WORD.test(word));
    const substrings = fieldWords(value).filter((word) =>
      SUBSTRING_WORD.test(word),
    );
    queryKey = [...stems, ...new Set(substrings)].sort().join(" ");
  }
  // Lowercase wording alone can hide differences introduced by NFKC.
  return { labelKey: `${value.toLowerCase()}\0${queryKey}`, queryKey };
}

function indexUseCases(scope: readonly IndexEntry[]) {
  const phrases = new Map<string, Phrase>();
  const labels = new Map<string, Label>();
  const byTerm = new Map<string, Set<Phrase>>();
  for (const entry of scope) {
    for (const raw of entry.useCases?.value ?? []) {
      const phrase = phrases.get(raw);
      if (phrase) {
        phrase.entries.push(entry);
        continue;
      }
      phrases.set(raw, { raw, entries: [entry] });
      const value = cleanOneLine(raw);
      const { labelKey, queryKey } = useCaseKeys(value);
      if (!queryKey || labels.has(labelKey)) continue;
      const candidates = queryKey.split(" ").map((term) => {
        let bucket = byTerm.get(term);
        if (!bucket) {
          bucket = new Set<Phrase>();
          byTerm.set(term, bucket);
        }
        return bucket;
      });
      labels.set(labelKey, { value, queryKey, candidates });
    }
  }

  // Keep stop words in the field index for filters made only of stop words.
  // Only CJK and Thai query terms need matches inside longer words.
  const lengths = new Set(
    [...byTerm.keys()]
      .filter((term) => SUBSTRING_WORD.test(term))
      .map((term) => term.length),
  );
  for (const phrase of phrases.values()) {
    for (const word of fieldWords(phrase.raw)) {
      byTerm.get(word)?.add(phrase);
      if (word.endsWith("s")) byTerm.get(word.slice(0, -1))?.add(phrase);
      if (!SUBSTRING_WORD.test(word)) continue;
      for (const length of lengths) {
        for (let i = 0; i <= word.length - length; i++) {
          byTerm.get(word.slice(i, i + length))?.add(phrase);
        }
      }
    }
  }
  return labels;
}

function matchingCounts({ value, candidates }: Label) {
  const smallest = candidates.reduce((a, b) => (a.size <= b.size ? a : b));
  // Check the complete filter against one phrase, then count each entry
  // from the ID-deduplicated scope once even if several phrases match.
  const matches = new Set<IndexEntry>();
  for (const phrase of smallest) {
    if (
      candidates.every((bucket) => bucket.has(phrase)) &&
      searchValueMatchesQueryWord(phrase.raw, value)
    ) {
      for (const entry of phrase.entries) matches.add(entry);
    }
  }
  return originCounts(matches);
}

function useCaseField(
  scope: readonly IndexEntry[],
  active: string | undefined,
  matches: readonly IndexEntry[],
) {
  const labels = indexUseCases(scope);
  const options = [
    el("option", { value: "" }, `Any use case (${countLabel(scope.length)})`),
  ];
  // The old wording may disappear on refresh while the same words
  // still match another label. Keep the submitted filter in both cases.
  const activeKey =
    active === undefined ? "" : useCaseKeys(cleanOneLine(active)).labelKey;
  let note: string | undefined;
  if (active !== undefined && !labels.has(activeKey)) {
    if (scope.length > 0) {
      note =
        matches.length === 0
          ? "no longer available for these filters"
          : "exact wording no longer listed";
    }
    options.push(useCaseOption(active, originCounts(matches), true, note));
  }
  const counts = new Map<string, ReturnType<typeof originCounts>>();
  for (const key of [...labels.keys()].sort()) {
    if (active !== undefined && key === activeKey) {
      options.push(useCaseOption(active, originCounts(matches), true));
      continue;
    }
    const label = labels.get(key)!;
    let count = counts.get(label.queryKey);
    if (!count) {
      count = matchingCounts(label);
      counts.set(label.queryKey, count);
    }
    options.push(useCaseOption(label.value, count, false));
  }
  return {
    note,
    field: el("label", { for: "filter-use-case" }, "Use case", {
      ...el("select", { id: "filter-use-case", name: "useCase" }),
      // Large indexes can exceed the argument limit if spread into el.
      children: options,
    }),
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
  const hasText = hasEffectiveQueryText(text);
  const searched = hasText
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
  // Filter recovery can only restore entries that survived the search.
  if (searched.length === 0) {
    const message = hasText
      ? "No results match this search text. Try different words or clear the search text."
      : "There are no entries to browse.";
    body.push(el("p", {}, message));
    const prefix = active === undefined ? "0 results." : announcement;
    return { title: base.title, body, announcement: `${prefix} ${message}` };
  }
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

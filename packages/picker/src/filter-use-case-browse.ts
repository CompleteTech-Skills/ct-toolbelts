import type { IndexEntry } from "../../core/src/index-entry.ts";
import {
  cleanOneLine,
  hasEffectiveQueryText,
  rankIndexEntries,
  searchTermKey,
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

type OriginCounts = { stated: number; workedOut: number };

function originCounts(matches: Iterable<IndexEntry>): OriginCounts {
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
  { stated, workedOut }: OriginCounts,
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
    `${cleanOneLine(value)} (${description.join(", ")})`,
  );
}

// Only store nonempty 32-bit blocks. A rare phrase or term should not
// need a full-width bitmap when the index has thousands of distinct labels.
type BitSet = Map<number, number>;

function addBit(set: BitSet, id: number) {
  const block = id >>> 5;
  set.set(block, (set.get(block) ?? 0) | (1 << (id % 32)));
}

type Phrase = { words: string[]; positions: number[]; example: string };
type TermBucket = { id: number; positions: BitSet; fullRows: number };
type Query = { terms: TermBucket[]; counts: OriginCounts };
type Label = {
  value: string;
  labelKey: string;
  displayKey: string;
  example: string;
  query: Query;
};

const SUBSTRING_WORD =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

function fieldWords(value: string): string[] {
  return (
    value
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}

function useCaseKeys(value: string, words = fieldWords(value)) {
  let queryKey = searchTermKey(value);
  if (SUBSTRING_WORD.test(queryKey)) {
    // The index keeps a trailing "s" on substring queries only. Replace
    // those stems without bringing back ignored words or other plurals.
    const stems = queryKey
      .split(" ")
      .filter((word) => !SUBSTRING_WORD.test(word));
    const substrings = words.filter((word) => SUBSTRING_WORD.test(word));
    queryKey = [...stems, ...new Set(substrings)].sort().join(" ");
  }
  // Cleaning whitespace can change contextual lowercasing (e.g. Greek sigma).
  // Group by displayed wording only when the original queries also agree.
  const wording = cleanOneLine(value);
  const lower = wording.toLowerCase();
  const labelKey = `${lower}\0${queryKey}`;
  // Zero-width spaces and other invisible characters can separate query
  // terms. Ignore them only when deciding which choices need a cue.
  const visible = wording.replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  const displayKey = (
    visible === wording ? lower : cleanOneLine(visible).toLowerCase()
  ).normalize("NFC");
  return { labelKey, displayKey, queryKey };
}

function indexPhrases(scope: readonly IndexEntry[]) {
  // Each phrase position gets a separate row of entry bits. Align rows on
  // block boundaries so an intersection already gives us an entry mask.
  const blocks = Math.ceil(scope.length / 32);
  const phrases = new Map<string, Phrase>();
  const statedMask = new Int32Array(blocks);
  let phraseCount = 0;
  let labelled = 0;
  let stated = 0;
  for (const entry of scope) {
    const uses = entry.useCases;
    if (!uses?.value.length) continue;
    const id = labelled++;
    if (uses.origin === "stated") {
      statedMask[id >>> 5] |= 1 << (id % 32);
      stated++;
    }
    phraseCount += uses.value.length;
    for (const [row, value] of uses.value.entries()) {
      let phrase = phrases.get(value);
      if (!phrase) {
        phrase = {
          words: fieldWords(value),
          positions: [],
          example: entry.name,
        };
        phrases.set(value, phrase);
      }
      phrase.positions.push(row * blocks * 32 + id);
    }
  }
  const totals = { stated, workedOut: labelled - stated };
  return { phrases, phraseCount, statedMask, labelled, blocks, totals };
}

function indexTerm(bucket: TermBucket | undefined, positions: number[]) {
  if (bucket) {
    for (const position of positions) addBit(bucket.positions, position);
  }
}

// Aho–Corasick finds all known substring terms in a single pass per word.
function substringMatcher(byTerm: Map<string, TermBucket>) {
  const terms = [...byTerm.keys()].filter((term) => SUBSTRING_WORD.test(term));
  const capacity = terms.reduce((size, term) => size + term.length, 1);
  // State zero is the root. Store the first edge inline so long unique
  // suffixes don't allocate a Map per UTF-16 code unit.
  const first = new Uint32Array(capacity);
  const symbol = new Uint16Array(capacity);
  const branches = new Map<number, Map<number, number>>();
  // Output IDs start at one. Each term links to its longest matching
  // proper suffix so states can share their lists of matches.
  const output = new Uint32Array(capacity);
  const matches: { bucket: TermBucket; next: number; last?: number[] }[] = [];
  let size = 1;

  function edge(state: number, code: number) {
    const child = first[state];
    if (!child || symbol[child] === code) return child;
    return branches.get(state)?.get(code) ?? 0;
  }

  for (const term of terms) {
    let state = 0;
    for (let i = 0; i < term.length; i++) {
      const code = term.charCodeAt(i);
      let child = edge(state, code);
      if (!child) {
        child = size++;
        symbol[child] = code;
        if (!first[state]) first[state] = child;
        else {
          let others = branches.get(state);
          if (!others) {
            others = new Map();
            branches.set(state, others);
          }
          others.set(code, child);
        }
      }
      state = child;
    }
    output[state] = matches.push({ bucket: byTerm.get(term)!, next: 0 });
  }

  const failure = new Uint32Array(size);
  function advance(state: number, code: number) {
    let child = edge(state, code);
    while (!child && state) {
      state = failure[state];
      child = edge(state, code);
    }
    return child;
  }

  // Build failure links in breadth-first order so each shorter suffix's
  // matches are already known when a longer prefix inherits them.
  const queue = new Uint32Array(size);
  let tail = 1;
  function link(parent: number, child: number) {
    const suffix = parent ? advance(failure[parent], symbol[child]) : 0;
    failure[child] = suffix;
    if (output[child]) matches[output[child] - 1].next = output[suffix];
    else output[child] = output[suffix];
    queue[tail++] = child;
  }
  for (let head = 0; head < tail; head++) {
    const parent = queue[head];
    if (!first[parent]) continue;
    link(parent, first[parent]);
    const others = branches.get(parent);
    if (others) {
      for (const child of others.values()) link(parent, child);
    }
  }

  return (word: string, positions: number[]) => {
    let state = 0;
    for (let i = 0; i < word.length; i++) {
      state = advance(state, word.charCodeAt(i));
      let id = output[state];
      while (id) {
        const match = matches[id - 1];
        // Repeated hits in this phrase already marked every suffix too.
        if (match.last === positions) break;
        match.last = positions;
        indexTerm(match.bucket, positions);
        id = match.next;
      }
    }
  };
}

function indexUseCases(scope: readonly IndexEntry[]) {
  const { phrases, phraseCount, statedMask, labelled, blocks, totals } =
    indexPhrases(scope);
  const labels = new Map<string, Label>();
  const queries = new Map<string, Query>();
  const byTerm = new Map<string, TermBucket>();
  for (const [value, { words, example }] of phrases) {
    const { labelKey, displayKey, queryKey } = useCaseKeys(value, words);
    if (!queryKey || labels.has(labelKey)) continue;
    let query = queries.get(queryKey);
    if (!query) {
      const terms = queryKey.split(" ").map((term) => {
        let bucket = byTerm.get(term);
        if (!bucket) {
          bucket = { id: byTerm.size, positions: new Map(), fullRows: 0 };
          byTerm.set(term, bucket);
        }
        return bucket;
      });
      query = { terms, counts: { stated: 0, workedOut: 0 } };
      queries.set(queryKey, query);
    }
    labels.set(labelKey, { labelKey, displayKey, value, example, query });
  }

  // Keep stop words in fields for queries made only of stop words. Match
  // index-search's stemPluralS exactly, including short words and double s.
  const indexSubstrings = substringMatcher(byTerm);
  for (const { words, positions } of phrases.values()) {
    for (const word of words) {
      if (SUBSTRING_WORD.test(word)) {
        indexSubstrings(word, positions);
      } else {
        const plural =
          word.length > 2 && word.endsWith("s") && !word.endsWith("ss");
        indexTerm(byTerm.get(plural ? word.slice(0, -1) : word), positions);
      }
    }
  }

  // Up to 20 phrases per checked entry fit in one row mask. A term can
  // cover a whole row even if every phrase has a different suffix.
  const universal = new Set<TermBucket>();
  for (const bucket of byTerm.values()) {
    if (bucket.positions.size * 32 < labelled) continue;
    const counts: number[] = [];
    let hits = 0;
    for (const [position, bits] of bucket.positions) {
      const row = Math.floor(position / blocks);
      const count = bitCount(bits);
      hits += count;
      counts[row] = (counts[row] ?? 0) + count;
      if (counts[row] === labelled && row < 32) bucket.fullRows |= 1 << row;
    }
    if (hits === phraseCount) universal.add(bucket);
  }

  const pending: Query[] = [];
  for (const query of queries.values()) {
    let fullRows = -1;
    for (const bucket of query.terms) fullRows &= bucket.fullRows;
    if (fullRows) {
      query.counts = totals;
      continue;
    }
    // A term present in every phrase cannot narrow any intersection.
    query.terms = query.terms
      .filter((bucket) => !universal.has(bucket))
      .sort(compareTerms);
    pending.push(query);
  }
  countMatches(pending, statedMask);
  return labels;
}

// Count a 32-bit block in four lookups regardless of its density.
const byteCounts = new Uint8Array(256);
for (let i = 1; i < byteCounts.length; i++) {
  byteCounts[i] = byteCounts[i >>> 1] + (i & 1);
}

function bitCount(bits: number) {
  return (
    byteCounts[bits & 255] +
    byteCounts[(bits >>> 8) & 255] +
    byteCounts[(bits >>> 16) & 255] +
    byteCounts[bits >>> 24]
  );
}

function compareTerms(a: TermBucket, b: TermBucket) {
  return a.positions.size - b.positions.size || a.id - b.id;
}

function compareQueries(a: Query, b: Query) {
  const length = Math.min(a.terms.length, b.terms.length);
  for (let i = 0; i < length; i++) {
    const order = compareTerms(a.terms[i], b.terms[i]);
    if (order) return order;
  }
  return a.terms.length - b.terms.length;
}

// Store alternating block numbers and masks. Each depth reuses its buffer
// when the next query takes a different branch.
function intersect(previous: number[], positions: BitSet, result: number[]) {
  result.length = 0;
  for (let i = 0; i < previous.length; i += 2) {
    const block = previous[i];
    const bits = previous[i + 1] & (positions.get(block) ?? 0);
    if (bits) result.push(block, bits);
  }
}

function countMatches(queries: Query[], statedMask: Int32Array) {
  // Visit the implicit tree of rarest-first queries in prefix order. Only
  // the path to the previous query needs to stay in memory.
  const path: number[][] = [];
  let previous: TermBucket[] = [];
  const seen = new Int32Array(statedMask.length);
  const touched: number[] = [];
  for (const { terms, counts } of queries.sort(compareQueries)) {
    let depth = 0;
    while (depth < terms.length && terms[depth] === previous[depth]) depth++;
    for (; depth < terms.length; depth++) {
      const result = (path[depth] ??= []);
      const { positions } = terms[depth];
      if (depth === 0) {
        result.length = 0;
        for (const [block, bits] of positions) result.push(block, bits);
      } else {
        intersect(path[depth - 1], positions, result);
      }
    }
    previous = terms;

    // Fold rows onto entries only after all terms matched in one phrase.
    const matches = path[depth - 1];
    for (let i = 0; i < matches.length; i += 2) {
      const block = matches[i] % seen.length;
      if (!seen[block]) touched.push(block);
      seen[block] |= matches[i + 1];
    }
    for (const block of touched) {
      counts.stated += bitCount(seen[block] & statedMask[block]);
      counts.workedOut += bitCount(seen[block] & ~statedMask[block]);
      seen[block] = 0;
    }
    touched.length = 0;
  }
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
  const activeKey = active === undefined ? "" : useCaseKeys(active).labelKey;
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
  // Group visible matches even when other labels sort between the raw
  // spellings. Break ties by label key so entry order cannot renumber them.
  const ordered = [...labels.values()].sort((a, b) => {
    if (a.displayKey !== b.displayKey)
      return a.displayKey < b.displayKey ? -1 : 1;
    return a.labelKey < b.labelKey ? -1 : a.labelKey > b.labelKey ? 1 : 0;
  });
  let variant = 1;
  for (const [i, label] of ordered.entries()) {
    const more = ordered[i + 1]?.displayKey === label.displayKey;
    const cue =
      more || variant > 1
        ? `variant ${variant}, includes ${cleanOneLine(label.example)}`
        : undefined;
    variant = more ? variant + 1 : 1;
    if (active !== undefined && label.labelKey === activeKey) {
      note = cue;
      options.push(useCaseOption(active, originCounts(matches), true, note));
      continue;
    }
    options.push(useCaseOption(label.value, label.query.counts, false, cue));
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
    announcement = `${announcement}. Use case “${cleanOneLine(active)}”${note ? ` (${note})` : ""}.`;
    if (matches.length === 0 && scope.length > 0) announcement += ` ${clear}.`;
  }
  body.push(retainContext(browse, text, active));
  // Filter recovery can only restore entries that survived the search.
  if (searched.length === 0) {
    const message =
      unique.length === 0
        ? "There are no entries to browse."
        : "No results match this search text. Try different words or clear the search text.";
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

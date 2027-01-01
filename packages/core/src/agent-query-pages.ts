import { taskText, type IndexEntry, type Marked } from "./index-entry.ts";
import type {
  FieldMatch,
  HiddenHit,
  IndexFilters,
  IndexQuery,
  IndexSearchResult,
} from "./index-search.ts";
import { searchTermKey } from "./index-search.ts";
import type { LocalIndex } from "./local-index.ts";
import {
  queryHiddenMatchDetail,
  type HiddenFilterField,
  type HiddenStoredValue,
} from "./query-hidden-match-detail.ts";
import {
  startLocalQuery,
  type LocalQueryPageOptions,
  type LocalQuerySession,
} from "./local-query-pages.ts";

export type AgentReferenceKind = "raw" | "printed";

/**
 * A formatted page of compact agent query results.
 *
 * Compact lines and `Ref:` headers print JSON-encoded references (pass
 * `kind: "printed"` to `details`), while `refs` holds the raw entry IDs for
 * programmatic callers (pass `kind: "raw"` to `details`).
 */
export type AgentQueryPage = {
  readonly text: string;
  readonly total: number;
  readonly offset: number;
  readonly count: number;
  readonly hasMore: boolean;
  readonly nextOffset?: number;
  /** Raw entry IDs for the hits on this page (for programmatic callers). */
  readonly refs: readonly string[];
  readonly hiddenTotal: number;
};

export type AgentQuerySession = {
  readonly firstPage: AgentQueryPage;
  page(options?: LocalQueryPageOptions): AgentQueryPage;
  nextPage(current?: AgentQueryPage): AgentQueryPage | undefined;
  /**
   * Look up formatted entry details from this query snapshot.
   *
   * - `kind: "raw"` matches only literal entry IDs (such as values in `page.refs`).
   * - `kind: "printed"` decodes only JSON-string references printed in compact text.
   * - When `kind` is omitted, unambiguous matches succeed for either form, while
   *   a reference that matches both a raw ID and a different entry's decoded
   *   printed reference returns an ambiguous-reference message instead of guessing.
   */
  details(ref: string, kind?: AgentReferenceKind): string;
};

const MAX_NAME_LENGTH = 80;
const MAX_REF_ECHO_LENGTH = 120;
const MAX_MATCHED_FIELDS = 3;
const MAX_MATCHED_WORDS_PER_FIELD = 2;
const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const WHITESPACE_RE = /\s+/g;

function cleanOneLine(text: string): string {
  return text.replace(CONTROL_CHARS_RE, " ").replace(WHITESPACE_RE, " ").trim();
}

function formatReference(ref: string): string {
  return JSON.stringify(ref);
}

function cleanMultiline(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(CONTROL_CHARS_RE, " ").trimEnd())
    .join("\n")
    .trim();
}

function safePrefix(text: string, maxLength: number): string {
  let end = maxLength;
  if (
    end > 0 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff &&
    text.charCodeAt(end) >= 0xdc00 &&
    text.charCodeAt(end) <= 0xdfff
  ) {
    end--;
  }
  return text.slice(0, end);
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  if (maxLength <= 1) return safePrefix(text, maxLength);
  return `${safePrefix(text, maxLength - 1).trimEnd()}…`;
}

function formatMarked(
  label: string,
  origin: Marked<unknown>["origin"],
): string {
  return origin === "worked-out" ? `${label} (worked out)` : label;
}

function formatKindCategory(entry: IndexEntry): string {
  const kind = formatMarked(cleanOneLine(entry.kind.value), entry.kind.origin);
  if (entry.category === undefined) {
    return `[${kind}]`;
  }
  const category = formatMarked(
    cleanOneLine(entry.category.value),
    entry.category.origin,
  );
  return `[${kind}; ${category}]`;
}

function formatMatched(matched: readonly FieldMatch[]): string {
  if (matched.length === 0) return "none";
  const byField = new Map<FieldMatch["field"], string[]>();
  for (const item of matched) {
    const word = cleanOneLine(item.word);
    let words = byField.get(item.field);
    if (words === undefined) {
      words = [];
      byField.set(item.field, words);
    }
    if (!words.includes(word)) {
      words.push(word);
    }
  }
  const parts: string[] = [];
  let omitted = 0;
  for (const [field, words] of byField) {
    if (parts.length >= MAX_MATCHED_FIELDS) {
      omitted += words.length;
      continue;
    }
    const shown = words.slice(0, MAX_MATCHED_WORDS_PER_FIELD);
    omitted += words.length - shown.length;
    parts.push(`${field}(${shown.join(", ")})`);
  }
  if (omitted > 0) parts.push(`+${omitted} more`);
  return parts.join(", ");
}

function formatShortHitLine(
  ref: string,
  entry: IndexEntry | undefined,
  matched: readonly FieldMatch[],
): string {
  const safeRef = formatReference(ref);
  const name = entry
    ? truncateText(cleanOneLine(entry.name), MAX_NAME_LENGTH)
    : safeRef;
  const meta = entry ? ` ${formatKindCategory(entry)}` : "";
  return `- ${safeRef} | ${name}${meta} | matched: ${formatMatched(matched)}`;
}

function formatHiddenHitLine(
  hidden: HiddenHit,
  entry: IndexEntry | undefined,
): string {
  const safeRef = formatReference(hidden.id);
  const name = entry
    ? truncateText(cleanOneLine(entry.name), MAX_NAME_LENGTH)
    : safeRef;
  const meta = entry ? ` ${formatKindCategory(entry)}` : "";
  const reasons = hidden.hiddenBy.map(cleanOneLine).join(", ");
  return `- ${safeRef} | ${name}${meta} | hidden by: ${reasons}`;
}

function collectHiddenFilters(
  hidden: readonly HiddenHit[],
): (keyof IndexFilters)[] {
  const seen = new Set<keyof IndexFilters>();
  const result: (keyof IndexFilters)[] = [];
  for (const item of hidden) {
    for (const filter of item.hiddenBy) {
      if (seen.has(filter)) continue;
      seen.add(filter);
      result.push(filter);
    }
  }
  return result;
}

function formatPage(
  session: LocalQuerySession,
  result: IndexSearchResult,
  offset: number,
): AgentQueryPage {
  const count = result.hits.length;
  const hasMore = result.nextOffset !== undefined;
  const lines: string[] = [];

  if (result.total === 0) {
    lines.push("No matching results.");
  } else if (count === 0) {
    lines.push(`No results at offset ${offset} of ${result.total}.`);
  } else {
    const start = offset + 1;
    const end = offset + count;
    const tail = hasMore
      ? `more available; next offset ${result.nextOffset}`
      : "end of results";
    lines.push(`Results ${start}-${end} of ${result.total} (${tail})`);
    for (const hit of result.hits) {
      const entry = session.details(hit.id);
      lines.push(formatShortHitLine(hit.id, entry, hit.matched));
    }
  }

  if (result.hidden.total > 0) {
    const noun = result.hidden.total === 1 ? "word match" : "word matches";
    const filters = collectHiddenFilters(result.hidden.best);
    const filterNote = filters.length > 0 ? ` (${filters.join(", ")})` : "";
    lines.push(
      `Notice: Filters hid ${result.hidden.total} ${noun}${filterNote}:`,
    );
    for (const hidden of result.hidden.best) {
      const entry = session.details(hidden.id);
      lines.push(formatHiddenHitLine(hidden, entry));
    }
    if (result.hidden.total > result.hidden.best.length) {
      lines.push(
        `Showing top ${result.hidden.best.length} of ${result.hidden.total} hidden matches.`,
      );
    }
  }

  const refs = Object.freeze(result.hits.map((hit) => hit.id));
  const page: AgentQueryPage =
    result.nextOffset === undefined
      ? {
          text: lines.join("\n"),
          total: result.total,
          offset,
          count,
          hasMore,
          refs,
          hiddenTotal: result.hidden.total,
        }
      : {
          text: lines.join("\n"),
          total: result.total,
          offset,
          count,
          hasMore,
          nextOffset: result.nextOffset,
          refs,
          hiddenTotal: result.hidden.total,
        };

  return Object.freeze(page);
}

function formatEntryDetails(entry: IndexEntry): string {
  const lines: string[] = [
    `Ref: ${formatReference(entry.id)}`,
    `Name: ${cleanOneLine(entry.name)}`,
    `Kind: ${formatMarked(cleanOneLine(entry.kind.value), entry.kind.origin)}`,
  ];

  if (entry.category !== undefined) {
    lines.push(
      `Category: ${formatMarked(cleanOneLine(entry.category.value), entry.category.origin)}`,
    );
  }
  if (entry.version !== undefined) {
    lines.push(`Version: ${cleanOneLine(entry.version)}`);
  }
  if (entry.provider !== undefined) {
    lines.push(
      `Provider: ${formatMarked(cleanOneLine(entry.provider.value), entry.provider.origin)}`,
    );
  }
  if (entry.description !== undefined) {
    const description = cleanMultiline(entry.description);
    lines.push(`Description: ${description}`);
  }
  if (entry.tasks !== undefined && entry.tasks.value.length > 0) {
    const tasks = entry.tasks.value
      .map((task) => cleanOneLine(taskText(task)))
      .join("; ");
    lines.push(`Tasks: ${formatMarked(tasks, entry.tasks.origin)}`);
  }
  if (entry.useCases !== undefined && entry.useCases.value.length > 0) {
    const useCases = entry.useCases.value.map(cleanOneLine).join("; ");
    lines.push(`Use cases: ${formatMarked(useCases, entry.useCases.origin)}`);
  }
  if (entry.sourceTags !== undefined && entry.sourceTags.length > 0) {
    lines.push(`Tags: ${entry.sourceTags.map(cleanOneLine).join(", ")}`);
  }
  if (
    entry.sourceCategories !== undefined &&
    entry.sourceCategories.length > 0
  ) {
    lines.push(
      `Source categories: ${entry.sourceCategories.map(cleanOneLine).join(", ")}`,
    );
  }
  if (entry.sources.value.length > 0) {
    const sources = entry.sources.value.map(cleanOneLine).join(", ");
    lines.push(`Sources: ${formatMarked(sources, entry.sources.origin)}`);
  }
  if (entry.private) {
    lines.push("Private: yes");
  }
  lines.push(`May be saved: ${entry.mayBeSaved ? "yes" : "no"}`);

  return lines.join("\n");
}

function formatStoredValue(stored: HiddenStoredValue): string {
  if (stored.status === "absent") return "absent";
  const value = Array.isArray(stored.value)
    ? stored.value.map(cleanOneLine).join("; ")
    : cleanOneLine(stored.value);
  const origin = stored.status === "inferred" ? "worked out" : "stated";
  return `${JSON.stringify(value)} (${origin})`;
}

function formatFilterEvidence(entry: IndexEntry, query: IndexQuery): string[] {
  const detail = queryHiddenMatchDetail([entry], entry.id, query);
  if (detail.status !== "available" || detail.failures.length === 0) {
    return [];
  }

  const lines = ["Filter comparison:"];
  const failed = new Map<HiddenFilterField, (typeof detail.failures)[number]>();
  for (const failure of detail.failures) failed.set(failure.field, failure);
  const filters = query.filters;
  const fields: HiddenFilterField[] = ["kind", "category", "task", "useCase"];
  for (const field of fields) {
    const requested = filters?.[field];
    if (requested === undefined) continue;
    if (
      (field === "task" || field === "useCase") &&
      searchTermKey(requested) === ""
    ) {
      continue;
    }
    const failure = failed.get(field);
    if (failure !== undefined) {
      lines.push(
        `- ${field}: requested ${JSON.stringify(cleanOneLine(failure.requested))}; actual ${formatStoredValue(failure.stored)}`,
      );
      continue;
    }
    const actual: HiddenStoredValue =
      field === "kind"
        ? {
            status: entry.kind.origin === "worked-out" ? "inferred" : "stated",
            value: entry.kind.value,
          }
        : field === "category"
          ? entry.category === undefined
            ? { status: "absent" }
            : {
                status:
                  entry.category.origin === "worked-out"
                    ? "inferred"
                    : "stated",
                value: entry.category.value,
              }
          : field === "task"
            ? entry.tasks === undefined
              ? { status: "absent" }
              : {
                  status:
                    entry.tasks.origin === "worked-out" ? "inferred" : "stated",
                  value: entry.tasks.value.map((task) => taskText(task)),
                }
            : entry.useCases === undefined
              ? { status: "absent" }
              : {
                  status:
                    entry.useCases.origin === "worked-out"
                      ? "inferred"
                      : "stated",
                  value: [...entry.useCases.value],
                };
    lines.push(
      `- ${field}: matches ${JSON.stringify(cleanOneLine(requested))}; actual ${formatStoredValue(actual)}`,
    );
  }
  return lines;
}

function formatResolvedEntry(entry: IndexEntry, query: IndexQuery): string {
  return [
    formatEntryDetails(entry),
    ...formatFilterEvidence(entry, query),
  ].join("\n");
}

function decodePrintedReference(ref: string): string | undefined {
  if (!ref.startsWith('"') || !ref.endsWith('"')) {
    return undefined;
  }
  try {
    const decoded: unknown = JSON.parse(ref);
    return typeof decoded === "string" ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function formatUnavailable(ref: unknown): string {
  if (typeof ref !== "string" || ref.trim().length === 0) {
    return "Unavailable reference: reference must be a non-empty string.";
  }
  const safeRef = truncateText(cleanOneLine(ref), MAX_REF_ECHO_LENGTH);
  return `Unavailable reference: ${safeRef} is not in this query snapshot.`;
}

function formatAmbiguous(ref: string): string {
  const safeRef = truncateText(cleanOneLine(ref), MAX_REF_ECHO_LENGTH);
  return `Ambiguous reference: ${safeRef} matches both a raw ID and a printed reference in this query snapshot. Pass "raw" or "printed" to disambiguate.`;
}

export function startAgentQuery(
  index: Pick<LocalIndex, "all">,
  query: IndexQuery,
): AgentQuerySession {
  const detailQuery: IndexQuery = {
    ...query,
    ...(query.filters === undefined ? {} : { filters: { ...query.filters } }),
  };
  const session = startLocalQuery(index, query);
  const initialOffset =
    query !== null && typeof query === "object" && !Array.isArray(query)
      ? (query.offset ?? 0)
      : 0;
  const firstPage = formatPage(session, session.result, initialOffset);
  let lastNextOffset = firstPage.nextOffset;

  const page = (options?: LocalQueryPageOptions): AgentQueryPage => {
    const offset = options?.offset ?? 0;
    const result = session.page(options);
    const formatted = formatPage(session, result, offset);
    lastNextOffset = formatted.nextOffset;
    return formatted;
  };

  return {
    firstPage,
    page,
    nextPage(current?: AgentQueryPage): AgentQueryPage | undefined {
      const offset =
        current === undefined ? lastNextOffset : current.nextOffset;
      if (offset === undefined) return undefined;
      return page({ offset });
    },
    details(ref: string, kind?: AgentReferenceKind): string {
      if (kind !== undefined && kind !== "raw" && kind !== "printed") {
        throw new TypeError('reference kind must be "raw" or "printed"');
      }
      if (typeof ref !== "string" || ref.trim().length === 0) {
        return formatUnavailable(ref);
      }
      if (kind === "raw") {
        const rawEntry = session.details(ref);
        return rawEntry === undefined
          ? formatUnavailable(ref)
          : formatResolvedEntry(rawEntry, detailQuery);
      }
      if (kind === "printed") {
        const decoded = decodePrintedReference(ref);
        const printedEntry =
          decoded === undefined ? undefined : session.details(decoded);
        return printedEntry === undefined
          ? formatUnavailable(ref)
          : formatResolvedEntry(printedEntry, detailQuery);
      }
      const rawEntry = session.details(ref);
      const decoded = decodePrintedReference(ref);
      const printedEntry =
        decoded === undefined ? undefined : session.details(decoded);
      if (
        rawEntry !== undefined &&
        printedEntry !== undefined &&
        rawEntry.id !== printedEntry.id
      ) {
        return formatAmbiguous(ref);
      }
      const entry = rawEntry ?? printedEntry;
      if (entry === undefined) {
        return formatUnavailable(ref);
      }
      return formatResolvedEntry(entry, detailQuery);
    },
  };
}

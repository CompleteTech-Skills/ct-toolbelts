import {
  readBeltWithDiagnosticSelections,
  type BeltDiagnosticSelection,
  type SelectedBeltProblem,
  type SelectionRangeKind,
} from "./belt-diagnostic-selection-range.ts";
import type { Belt } from "./belt-reader.ts";

export type CaretDiagnosticSpan = {
  start: number;
  end: number;
  kind: SelectionRangeKind;
  problems: SelectedBeltProblem[];
};

export type BeltDiagnosticCaretIndex =
  | {
      ok: true;
      belt: Belt;
      length: number;
      spans: [];
      unlocated: [];
    }
  | {
      ok: false;
      length: number;
      spans: CaretDiagnosticSpan[];
      unlocated: SelectedBeltProblem[];
    };

export type CaretNavigationOptions = {
  wrap?: boolean;
};

export type CaretNavigationBoundary = "none" | "start" | "end";

export type CaretNavigationResult = {
  span: CaretDiagnosticSpan | undefined;
  wrapped: boolean;
  boundary: CaretNavigationBoundary;
};

function isPreciseKind(kind: SelectionRangeKind): boolean {
  return kind === "key" || kind === "value";
}

function kindRank(kind: SelectionRangeKind): number {
  return isPreciseKind(kind) ? 2 : 1;
}

function cloneSelection(
  selection: BeltDiagnosticSelection,
): BeltDiagnosticSelection {
  return {
    start: selection.start,
    end: selection.end,
    kind: selection.kind,
  };
}

function cloneProblem(problem: SelectedBeltProblem): SelectedBeltProblem {
  const copy: SelectedBeltProblem = {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
  if (problem.column !== undefined) {
    copy.column = problem.column;
  }
  if (problem.selection !== undefined) {
    copy.selection = cloneSelection(problem.selection);
  }
  return copy;
}

function hasValidSelection(
  selection: BeltDiagnosticSelection | undefined,
  textLength: number,
): selection is BeltDiagnosticSelection {
  if (selection === undefined) return false;
  return (
    Number.isInteger(selection.start) &&
    Number.isInteger(selection.end) &&
    selection.start >= 0 &&
    selection.end >= selection.start &&
    selection.end <= textLength
  );
}

function clampCaret(offset: number, length: number): number {
  if (!Number.isFinite(offset) || offset <= 0) return 0;
  if (offset >= length) return length;
  return Math.trunc(offset);
}

function compareSpans(a: CaretDiagnosticSpan, b: CaretDiagnosticSpan): number {
  if (a.start !== b.start) return a.start - b.start;
  const rankDiff = kindRank(b.kind) - kindRank(a.kind);
  if (rankDiff !== 0) return rankDiff;
  return a.end - b.end;
}

function containsCaret(span: CaretDiagnosticSpan, caret: number): boolean {
  if (span.start === span.end) {
    return caret === span.start;
  }
  return caret >= span.start && caret < span.end;
}

/**
 * Parse and validate a single belt text snapshot with
 * readBeltWithDiagnosticSelections and index its diagnostics for caret-based
 * lookup and forward/backward navigation without modifying the source text.
 */
export function indexBeltDiagnosticsForCaret(
  text: string,
  mode: "local" | "portable",
): BeltDiagnosticCaretIndex {
  const result = readBeltWithDiagnosticSelections(text, mode);
  if (result.ok) {
    return {
      ok: true,
      belt: result.belt,
      length: text.length,
      spans: [],
      unlocated: [],
    };
  }

  const byRange = new Map<string, CaretDiagnosticSpan>();
  const unlocated: SelectedBeltProblem[] = [];

  for (const problem of result.problems) {
    const copy = cloneProblem(problem);
    if (!hasValidSelection(copy.selection, text.length)) {
      unlocated.push(copy);
      continue;
    }

    const { start, end, kind } = copy.selection;
    const key = `${start}:${end}`;
    const existing = byRange.get(key);
    if (existing) {
      if (kindRank(kind) > kindRank(existing.kind)) {
        existing.kind = kind;
      }
      existing.problems.push(copy);
    } else {
      byRange.set(key, {
        start,
        end,
        kind,
        problems: [copy],
      });
    }
  }

  const spans = [...byRange.values()].sort(compareSpans);
  return {
    ok: false,
    length: text.length,
    spans,
    unlocated,
  };
}

/**
 * Return diagnostic spans covering the given UTF-16 caret offset in the
 * snapshot. Half-open ranges [start, end) exclude their end offset; zero-length
 * spans match only at start. Precise key/value spans are preferred over line
 * fallback spans when both cover the caret.
 */
export function diagnosticsAtCaret(
  index: BeltDiagnosticCaretIndex,
  offset: number,
): CaretDiagnosticSpan[] {
  if (index.ok || index.spans.length === 0) return [];
  const caret = clampCaret(offset, index.length);
  const matching = index.spans.filter((span) => containsCaret(span, caret));
  if (matching.length === 0) return [];

  const precise = matching.filter((span) => isPreciseKind(span.kind));
  const preferred = precise.length > 0 ? precise : matching;

  return [...preferred].sort((a, b) => {
    const widthDiff = a.end - a.start - (b.end - b.start);
    if (widthDiff !== 0) return widthDiff;
    return compareSpans(a, b);
  });
}

/**
 * Jump to the next diagnostic span starting strictly after the given UTF-16
 * caret offset. When at or past the last span, returns boundary "end" with
 * span undefined unless options.wrap is true, in which case it wraps to the
 * first span with wrapped true.
 */
export function nextDiagnosticFromCaret(
  index: BeltDiagnosticCaretIndex,
  offset: number,
  options: CaretNavigationOptions = {},
): CaretNavigationResult {
  if (index.ok || index.spans.length === 0) {
    return { span: undefined, wrapped: false, boundary: "end" };
  }

  const caret = clampCaret(offset, index.length);
  const target = index.spans.find((span) => span.start > caret);
  if (target) {
    return { span: target, wrapped: false, boundary: "none" };
  }

  if (options.wrap) {
    return { span: index.spans[0], wrapped: true, boundary: "end" };
  }
  return { span: undefined, wrapped: false, boundary: "end" };
}

/**
 * Jump to the previous diagnostic span ending at or before the given UTF-16
 * caret offset. When at or before the start of the first span, returns
 * boundary "start" with span undefined unless options.wrap is true, in which
 * case it wraps to the last span with wrapped true.
 */
export function previousDiagnosticFromCaret(
  index: BeltDiagnosticCaretIndex,
  offset: number,
  options: CaretNavigationOptions = {},
): CaretNavigationResult {
  if (index.ok || index.spans.length === 0) {
    return { span: undefined, wrapped: false, boundary: "start" };
  }

  const caret = clampCaret(offset, index.length);
  let best: CaretDiagnosticSpan | undefined;

  for (const span of index.spans) {
    if (span.end > caret) continue;
    if (!best) {
      best = span;
      continue;
    }
    if (span.end > best.end) {
      best = span;
    } else if (span.end === best.end) {
      const rankDiff = kindRank(span.kind) - kindRank(best.kind);
      if (rankDiff > 0 || (rankDiff === 0 && span.start > best.start)) {
        best = span;
      }
    }
  }

  if (best) {
    return { span: best, wrapped: false, boundary: "none" };
  }

  if (options.wrap) {
    return {
      span: index.spans[index.spans.length - 1],
      wrapped: true,
      boundary: "start",
    };
  }
  return { span: undefined, wrapped: false, boundary: "start" };
}

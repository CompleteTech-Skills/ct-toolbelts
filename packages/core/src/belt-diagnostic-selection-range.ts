import {
  readBeltWithDiagnosticColumns,
  type LocatedBeltProblem,
} from "./belt-diagnostic-column-locator.ts";
import type { Belt } from "./belt-reader.ts";

export type SelectionRangeKind = "key" | "value" | "line";

export type BeltDiagnosticSelection = {
  start: number;
  end: number;
  kind: SelectionRangeKind;
};

export type SelectedBeltProblem = LocatedBeltProblem & {
  selection?: BeltDiagnosticSelection;
};

export type BeltDiagnosticSelectionResult =
  { ok: true; belt: Belt } | { ok: false; problems: SelectedBeltProblem[] };

export type SelectionFlowScanStats = {
  prefixSteps: number;
  columnSteps: number;
};

type OriginalLine = {
  start: number;
  contentStart: number;
  end: number;
};

type LocatedRequest = {
  index: number;
  lineIndex: number;
  column: number;
  problem: LocatedBeltProblem;
};

type ResolvedTarget = {
  index: number;
  line: OriginalLine;
  colOffset: number;
  problem: LocatedBeltProblem;
};

const KEY_MESSAGES = new Set(["Unknown field.", "Duplicate mapping key."]);

const VALUE_MESSAGES = new Set([
  "Text does not match the belt format or its limits.",
  "Expected text; this scalar resolves as another YAML type.",
  "Expected an integer.",
  "Value is not allowed.",
  "URL cannot be parsed.",
  "Server name is repeated.",
  "Tool name is repeated on this server.",
  "Item kind is unknown or invalid.",
  "Duplicate entry.",
  "Expected a mapping.",
  "Expected a list.",
]);

function buildOriginalLines(text: string): OriginalLine[] {
  const lines: OriginalLine[] = [];
  const hasBom = text.startsWith("\uFEFF");
  let start = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\r" || ch === "\n") {
      lines.push({
        start,
        contentStart: start === 0 && hasBom ? 1 : start,
        end: i,
      });
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      start = i + 1;
    }
  }

  lines.push({
    start,
    contentStart: start === 0 && hasBom ? 1 : start,
    end: text.length,
  });

  return lines;
}

function isBlockPrefix(
  text: string,
  contentStart: number,
  colOffset: number,
): boolean {
  let i = skipHorizontalWhitespace(text, contentStart, colOffset);
  if (i === colOffset) return true;
  if (text[i] !== "-") return false;
  i++;
  if (i >= colOffset || (text[i] !== " " && text[i] !== "\t")) return false;
  i = skipHorizontalWhitespace(text, i, colOffset);
  return i === colOffset;
}

function skipHorizontalWhitespace(
  text: string,
  start: number,
  end: number,
): number {
  let i = start;
  while (i < end && (text[i] === " " || text[i] === "\t")) i++;
  return i;
}

function trimTrailingHorizontalWhitespace(
  text: string,
  start: number,
  end: number,
): number {
  let i = end;
  while (i > start && (text[i - 1] === " " || text[i - 1] === "\t")) i--;
  return i;
}

function startsFlowToken(
  text: string,
  lineStart: number,
  offset: number,
  inFlow: boolean,
): boolean {
  const previous =
    trimTrailingHorizontalWhitespace(text, lineStart, offset) - 1;
  if (previous < lineStart) return true;
  const ch = text[previous]!;
  if (ch === "[" || ch === "{" || ch === ",") return inFlow;
  if (ch === ":") {
    if (previous + 1 < offset) return true;
    // A quoted flow key allows a value immediately after the colon.
    if (!inFlow) return false;
    const keyEnd = trimTrailingHorizontalWhitespace(text, lineStart, previous);
    if (keyEnd === lineStart) return true; // The key is on a preceding line.
    return text[keyEnd - 1] === '"' || text[keyEnd - 1] === "'";
  }
  if (ch !== "-") return false;
  const first = skipHorizontalWhitespace(text, lineStart, previous + 1);
  return first === previous;
}

function readQuotedSpan(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } | undefined {
  const quote = text[start];
  if (quote !== '"' && quote !== "'") return undefined;
  let i = start + 1;
  while (i < end) {
    const ch = text[i]!;
    if (quote === '"' && ch === "\\") {
      if (i + 1 >= end) return undefined;
      i += 2;
      continue;
    }
    if (ch === quote) {
      if (quote === "'" && text[i + 1] === "'") {
        i += 2;
        continue;
      }
      return { start, end: i + 1 };
    }
    i++;
  }
  return undefined;
}

function readKeyAndColon(
  text: string,
  start: number,
  end: number,
  inFlow: boolean,
): { key: { start: number; end: number }; colonEnd: number } | undefined {
  if (start >= end) return undefined;
  const ch = text[start];
  let key: { start: number; end: number };

  if (ch === '"' || ch === "'") {
    const quoted = readQuotedSpan(text, start, end);
    if (!quoted) return undefined;
    key = quoted;
  } else {
    let i = start;
    while (i < end) {
      const c = text[i]!;
      if (
        c === ":" &&
        (i + 1 === end ||
          text[i + 1] === " " ||
          text[i + 1] === "\t" ||
          (inFlow && /[\[\]{},]/.test(text[i + 1]!)))
      ) {
        break;
      }
      if (inFlow && /[\[\]{},]/.test(c)) return undefined;
      i++;
    }
    const trimmedEnd = trimTrailingHorizontalWhitespace(text, start, i);
    if (trimmedEnd <= start) return undefined;
    key = { start, end: trimmedEnd };
  }

  const colonIndex = skipHorizontalWhitespace(text, key.end, end);
  if (colonIndex >= end || text[colonIndex] !== ":") return undefined;
  return { key, colonEnd: colonIndex + 1 };
}

function readFlowCollectionSpan(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } | undefined {
  const opener = text[start];
  if (opener !== "[" && opener !== "{") return undefined;
  let depth = 0;
  let i = start;
  while (i < end) {
    const ch = text[i]!;
    if ((ch === '"' || ch === "'") && startsFlowToken(text, start, i, true)) {
      const quoted = readQuotedSpan(text, i, end);
      if (!quoted) return undefined;
      i = quoted.end;
      continue;
    }
    if (ch === "[" || ch === "{") {
      depth++;
    } else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return { start, end: i + 1 };
    }
    i++;
  }
  return undefined;
}

function readValueSpan(
  text: string,
  start: number,
  end: number,
  inFlow: boolean,
): { start: number; end: number } | undefined {
  const valueStart = skipHorizontalWhitespace(text, start, end);
  if (valueStart >= end) return undefined;

  const ch = text[valueStart]!;
  if (ch === "#" && valueStart > start) return undefined;

  if (ch === '"' || ch === "'") {
    return readQuotedSpan(text, valueStart, end);
  }

  if (ch === "[" || ch === "{") {
    return readFlowCollectionSpan(text, valueStart, end);
  }

  let i = valueStart;
  while (i < end) {
    const c = text[i]!;
    if (
      c === "#" &&
      i > valueStart &&
      (text[i - 1] === " " || text[i - 1] === "\t")
    ) {
      break;
    }
    if (inFlow && (c === "," || c === "]" || c === "}")) {
      break;
    }
    i++;
  }

  const trimmedEnd = trimTrailingHorizontalWhitespace(text, valueStart, i);
  if (trimmedEnd <= valueStart) return undefined;
  return { start: valueStart, end: trimmedEnd };
}

function resolveTokenSelection(
  text: string,
  line: OriginalLine,
  colOffset: number,
  inFlow: boolean,
  problem: LocatedBeltProblem,
  lineFallback: BeltDiagnosticSelection,
): BeltDiagnosticSelection {
  if (KEY_MESSAGES.has(problem.message)) {
    const entry = readKeyAndColon(text, colOffset, line.end, inFlow);
    if (entry) {
      return { start: entry.key.start, end: entry.key.end, kind: "key" };
    }
    return lineFallback;
  }

  if (VALUE_MESSAGES.has(problem.message)) {
    if (
      problem.message === "Item kind is unknown or invalid." &&
      !problem.field.endsWith(".kind")
    ) {
      return lineFallback;
    }

    // Block sequence item (e.g. duplicate entry in a list).
    if (
      text[colOffset] === "-" &&
      (colOffset + 1 === line.end ||
        text[colOffset + 1] === " " ||
        text[colOffset + 1] === "\t")
    ) {
      const itemStart = skipHorizontalWhitespace(text, colOffset + 1, line.end);
      if (readKeyAndColon(text, itemStart, line.end, false)) {
        return lineFallback;
      }
      const itemValue = readValueSpan(text, itemStart, line.end, false);
      if (itemValue) {
        return { start: itemValue.start, end: itemValue.end, kind: "value" };
      }
      return lineFallback;
    }

    const entry = readKeyAndColon(text, colOffset, line.end, inFlow);
    if (entry) {
      const value = readValueSpan(text, entry.colonEnd, line.end, inFlow);
      if (value) {
        return { start: value.start, end: value.end, kind: "value" };
      }
      return lineFallback;
    }

    const itemValue = readValueSpan(text, colOffset, line.end, inFlow);
    if (itemValue) {
      return { start: itemValue.start, end: itemValue.end, kind: "value" };
    }
    return lineFallback;
  }

  return lineFallback;
}

/**
 * Attach UTF-16 start/end selection ranges into the original source text for
 * located diagnostics. Resolves requested positions together in source order
 * with a single forward prefix scan and incremental per-line column walks,
 * then returns selections in the caller's original diagnostic order.
 */
export function resolveBeltDiagnosticSelections(
  text: string,
  locatedProblems: readonly LocatedBeltProblem[],
  stats?: SelectionFlowScanStats,
): SelectedBeltProblem[] {
  if (stats) {
    stats.prefixSteps = 0;
    stats.columnSteps = 0;
  }

  const lines = buildOriginalLines(text);
  const output: SelectedBeltProblem[] = new Array(locatedProblems.length);
  const requests: LocatedRequest[] = [];

  for (let i = 0; i < locatedProblems.length; i++) {
    const problem = locatedProblems[i]!;
    const copy: SelectedBeltProblem = {
      line: problem.line,
      field: problem.field,
      message: problem.message,
      fix: problem.fix,
    };
    if (problem.column !== undefined) {
      copy.column = problem.column;
    }
    output[i] = copy;

    if (
      !Number.isInteger(problem.line) ||
      problem.line < 1 ||
      problem.line > lines.length
    ) {
      continue;
    }

    const line = lines[problem.line - 1]!;
    copy.selection = {
      start: line.start,
      end: line.end,
      kind: "line",
    };

    if (
      problem.column !== undefined &&
      Number.isInteger(problem.column) &&
      problem.column >= 1
    ) {
      requests.push({
        index: i,
        lineIndex: problem.line - 1,
        column: problem.column,
        problem,
      });
    }
  }

  if (requests.length === 0) {
    return output;
  }

  requests.sort((a, b) => {
    if (a.lineIndex !== b.lineIndex) return a.lineIndex - b.lineIndex;
    if (a.column !== b.column) return a.column - b.column;
    return a.index - b.index;
  });

  const targets: ResolvedTarget[] = [];
  let currentLineIndex = -1;
  let cursorOffset = 0;
  let cursorColumn = 1;
  let lineExhausted = false;

  for (const req of requests) {
    const line = lines[req.lineIndex]!;
    if (req.lineIndex !== currentLineIndex) {
      currentLineIndex = req.lineIndex;
      cursorOffset = line.contentStart;
      cursorColumn = 1;
      lineExhausted = false;
    }

    if (lineExhausted) {
      continue;
    }

    while (cursorColumn < req.column && cursorOffset < line.end) {
      const codePoint = text.codePointAt(cursorOffset);
      if (codePoint === undefined) {
        lineExhausted = true;
        break;
      }
      cursorOffset += codePoint > 0xffff ? 2 : 1;
      cursorColumn++;
      if (stats) stats.columnSteps++;
    }

    if (
      lineExhausted ||
      cursorColumn !== req.column ||
      cursorOffset >= line.end
    ) {
      lineExhausted = true;
      continue;
    }

    targets.push({
      index: req.index,
      line,
      colOffset: cursorOffset,
      problem: req.problem,
    });
  }

  const delimiters: string[] = [];
  let quote: "'" | '"' | undefined;
  let escaped = false;
  let inComment = false;
  let lineStart = text.startsWith("\uFEFF") ? 1 : 0;
  let pos = lineStart;
  let uncertain = false;

  for (const target of targets) {
    if (!uncertain) {
      while (pos < target.colOffset) {
        const ch = text[pos]!;
        if (stats) stats.prefixSteps++;

        if (quote !== undefined) {
          if (quote === '"') {
            if (escaped) {
              escaped = false;
            } else if (ch === "\\") {
              escaped = true;
            } else if (ch === '"') {
              quote = undefined;
            }
          } else if (ch === "'") {
            if (pos + 1 < target.colOffset && text[pos + 1] === "'") {
              pos++;
              if (stats) stats.prefixSteps++;
            } else if (text[pos + 1] === "'") {
              break;
            } else {
              quote = undefined;
            }
          }
          pos++;
          continue;
        }

        if (inComment) {
          if (ch === "\n" || ch === "\r") {
            inComment = false;
            if (ch === "\r" && text[pos + 1] === "\n") {
              pos++;
              if (stats) stats.prefixSteps++;
            }
            lineStart = pos + 1;
          }
          pos++;
          continue;
        }

        if (ch === "\n" || ch === "\r") {
          if (ch === "\r" && text[pos + 1] === "\n") {
            pos++;
            if (stats) stats.prefixSteps++;
          }
          lineStart = pos + 1;
          pos++;
          continue;
        }

        if (
          ch === "#" &&
          (pos === lineStart || text[pos - 1] === " " || text[pos - 1] === "\t")
        ) {
          inComment = true;
          pos++;
          continue;
        }

        if (ch === '"' || ch === "'" || ch === "[" || ch === "{") {
          if (startsFlowToken(text, lineStart, pos, delimiters.length > 0)) {
            if (ch === '"' || ch === "'") {
              quote = ch;
            } else {
              delimiters.push(ch);
            }
          }
          pos++;
          continue;
        }

        if (ch === "]" || ch === "}") {
          const expected = ch === "]" ? "[" : "{";
          if (delimiters.includes(expected)) {
            if (delimiters.pop() !== expected) {
              uncertain = true;
              break;
            }
          }
        }

        pos++;
      }
    }

    let inFlow: boolean | undefined;
    if (uncertain || quote !== undefined) {
      if (
        !uncertain &&
        quote === "'" &&
        pos === target.colOffset - 1 &&
        text[pos] === "'" &&
        text[pos + 1] === "'"
      ) {
        pos += 2;
        if (stats) stats.prefixSteps++;
      }
      inFlow = undefined;
    } else if (delimiters.length > 0) {
      inFlow = true;
    } else {
      inFlow = !isBlockPrefix(text, target.line.contentStart, target.colOffset);
    }

    if (inFlow === undefined) {
      continue;
    }

    const lineFallback: BeltDiagnosticSelection = {
      start: target.line.start,
      end: target.line.end,
      kind: "line",
    };
    output[target.index]!.selection = resolveTokenSelection(
      text,
      target.line,
      target.colOffset,
      inFlow,
      target.problem,
      lineFallback,
    );
  }

  return output;
}

/**
 * Run readBeltWithDiagnosticColumns on the original source text and mode,
 * attaching UTF-16 start/end selection ranges into the original text for each
 * diagnostic. Selects the exact key or value when unambiguously located on the
 * reported line, and falls back to the reported line otherwise.
 */
export function readBeltWithDiagnosticSelections(
  text: string,
  mode: "local" | "portable",
): BeltDiagnosticSelectionResult {
  const result = readBeltWithDiagnosticColumns(text, mode);
  if (result.ok) {
    return result;
  }

  return {
    ok: false,
    problems: resolveBeltDiagnosticSelections(text, result.problems),
  };
}

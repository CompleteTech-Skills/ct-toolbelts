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

type OriginalLine = {
  start: number;
  contentStart: number;
  end: number;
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

function columnToOffset(
  text: string,
  line: OriginalLine,
  column: number,
): number | undefined {
  if (!Number.isInteger(column) || column < 1) return undefined;
  let offset = line.contentStart;
  let currentColumn = 1;
  while (currentColumn < column && offset < line.end) {
    const codePoint = text.codePointAt(offset);
    if (codePoint === undefined) return undefined;
    offset += codePoint > 0xffff ? 2 : 1;
    currentColumn++;
  }
  if (currentColumn !== column) return undefined;
  return offset;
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

function isFlowBeforeColumn(
  text: string,
  contentStart: number,
  colOffset: number,
): boolean | undefined {
  const delimiters: string[] = [];
  let quote: "'" | '"' | undefined;
  let lineStart = text.startsWith("\uFEFF") ? 1 : 0;

  for (let i = lineStart; i < colOffset; i++) {
    const ch = text[i]!;
    if (quote !== undefined) {
      if (quote === '"' && ch === "\\") {
        i++;
        if (i >= colOffset) return undefined;
      } else if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'" && i + 1 < colOffset) {
          i++;
        } else {
          quote = undefined;
        }
      }
      continue;
    }

    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      lineStart = i + 1;
      continue;
    }
    if (
      ch === "#" &&
      (i === lineStart || text[i - 1] === " " || text[i - 1] === "\t")
    ) {
      while (i < colOffset && text[i] !== "\n" && text[i] !== "\r") i++;
      if (i < colOffset) {
        if (text[i] === "\r" && text[i + 1] === "\n") i++;
        lineStart = i + 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "[" || ch === "{") {
      if (!startsFlowToken(text, lineStart, i, delimiters.length > 0)) continue;
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else {
        delimiters.push(ch);
      }
      continue;
    }
    if (ch === "]" || ch === "}") {
      const expected = ch === "]" ? "[" : "{";
      if (delimiters.includes(expected)) {
        if (delimiters.pop() !== expected) return undefined;
      }
    }
  }

  if (quote !== undefined) return undefined;
  if (delimiters.length > 0) return true;

  const before = text.slice(contentStart, colOffset);
  if (/^[ \t]*$/.test(before)) return false;
  if (/^[ \t]*-[ \t]+$/.test(before)) return false;
  return true;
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

function resolveSelection(
  text: string,
  lines: readonly OriginalLine[],
  problem: LocatedBeltProblem,
): BeltDiagnosticSelection | undefined {
  if (
    !Number.isInteger(problem.line) ||
    problem.line < 1 ||
    problem.line > lines.length
  ) {
    return undefined;
  }

  const line = lines[problem.line - 1]!;
  const lineFallback: BeltDiagnosticSelection = {
    start: line.start,
    end: line.end,
    kind: "line",
  };

  if (problem.column === undefined) {
    return lineFallback;
  }

  const colOffset = columnToOffset(text, line, problem.column);
  if (colOffset === undefined || colOffset >= line.end) {
    return lineFallback;
  }

  const inFlow = isFlowBeforeColumn(text, line.contentStart, colOffset);
  if (inFlow === undefined) return lineFallback;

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

  const lines = buildOriginalLines(text);
  const problems: SelectedBeltProblem[] = result.problems.map((problem) => {
    const copy: SelectedBeltProblem = {
      line: problem.line,
      field: problem.field,
      message: problem.message,
      fix: problem.fix,
    };
    if (problem.column !== undefined) {
      copy.column = problem.column;
    }
    const selection = resolveSelection(text, lines, problem);
    if (selection !== undefined) {
      copy.selection = selection;
    }
    return copy;
  });

  return { ok: false, problems };
}

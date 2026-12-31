import { Buffer } from "node:buffer";
import {
  readBeltWithDiagnosticColumns,
  type LocatedBeltProblem,
} from "./belt-diagnostic-column-locator.ts";
import type { Belt } from "./belt-reader.ts";

export type ByteLocatedBeltProblem = LocatedBeltProblem & {
  byteOffset?: number;
};

export type ByteLocateBeltDiagnosticsResult =
  { ok: true; belt: Belt } | { ok: false; problems: ByteLocatedBeltProblem[] };

type LineSpan = {
  start: number;
  end: number;
};

function buildOriginalLineSpans(text: string): LineSpan[] {
  const startOffset = text.startsWith("\uFEFF") ? 1 : 0;
  const spans: LineSpan[] = [];
  let lineStart = startOffset;

  for (let i = startOffset; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\r") {
      spans.push({ start: lineStart, end: i });
      if (text[i + 1] === "\n") {
        i++;
      }
      lineStart = i + 1;
    } else if (ch === "\n") {
      spans.push({ start: lineStart, end: i });
      lineStart = i + 1;
    }
  }

  spans.push({ start: lineStart, end: text.length });
  return spans;
}

function byteOffsetForPosition(
  text: string,
  lineSpans: readonly LineSpan[],
  line: number,
  column: number,
): number | undefined {
  if (!Number.isInteger(line) || line < 1 || line > lineSpans.length) {
    return undefined;
  }
  if (!Number.isInteger(column) || column < 1) {
    return undefined;
  }

  const span = lineSpans[line - 1]!;
  let currentColumn = 1;
  let index = span.start;

  while (currentColumn < column) {
    if (index >= span.end) {
      return undefined;
    }
    const codePoint = text.codePointAt(index)!;
    index += codePoint > 0xffff ? 2 : 1;
    currentColumn++;
  }

  if (index > span.end) {
    return undefined;
  }

  return Buffer.byteLength(text.slice(0, index), "utf8");
}

/**
 * Run readBeltWithDiagnosticColumns on the original text and mode, enriching
 * each diagnostic with an optional zero-based UTF-8 byte offset in the original
 * document when the column position resolves unambiguously.
 */
export function readBeltWithDiagnosticByteLocations(
  text: string,
  mode: "local" | "portable",
): ByteLocateBeltDiagnosticsResult {
  const result = readBeltWithDiagnosticColumns(text, mode);
  if (result.ok) {
    return result;
  }

  const lineSpans = buildOriginalLineSpans(text);
  const problems: ByteLocatedBeltProblem[] = result.problems.map((problem) => {
    const base: ByteLocatedBeltProblem = {
      line: problem.line,
      field: problem.field,
      message: problem.message,
      fix: problem.fix,
    };

    if (problem.column !== undefined) {
      base.column = problem.column;
      const byteOffset = byteOffsetForPosition(
        text,
        lineSpans,
        problem.line,
        problem.column,
      );
      if (byteOffset !== undefined) {
        base.byteOffset = byteOffset;
      }
    }

    return base;
  });

  return { ok: false, problems };
}

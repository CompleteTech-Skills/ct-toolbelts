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

function utf8ByteLength(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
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
  const problems: ByteLocatedBeltProblem[] = [];
  const requests: Array<{
    problemIndex: number;
    line: number;
    column: number;
  }> = [];

  for (const problem of result.problems) {
    const base: ByteLocatedBeltProblem = {
      line: problem.line,
      field: problem.field,
      message: problem.message,
      fix: problem.fix,
    };

    if (problem.column !== undefined) {
      base.column = problem.column;
      requests.push({
        problemIndex: problems.length,
        line: problem.line,
        column: problem.column,
      });
    }

    problems.push(base);
  }

  requests.sort((a, b) => a.line - b.line || a.column - b.column);
  const pendingOffsets: Array<{ problemIndex: number; sourceIndex: number }> =
    [];
  let currentLine = 0;
  let currentColumn = 1;
  let lineIndex = 0;
  for (const request of requests) {
    if (
      !Number.isInteger(request.line) ||
      request.line < 1 ||
      request.line > lineSpans.length ||
      !Number.isInteger(request.column) ||
      request.column < 1
    ) {
      continue;
    }

    if (request.line !== currentLine) {
      currentLine = request.line;
      currentColumn = 1;
      lineIndex = lineSpans[currentLine - 1]!.start;
    }
    const span = lineSpans[currentLine - 1]!;
    while (currentColumn < request.column && lineIndex < span.end) {
      const codePoint = text.codePointAt(lineIndex)!;
      lineIndex += codePoint > 0xffff ? 2 : 1;
      currentColumn++;
    }
    if (currentColumn === request.column && lineIndex <= span.end) {
      pendingOffsets.push({
        problemIndex: request.problemIndex,
        sourceIndex: lineIndex,
      });
    }
  }

  pendingOffsets.sort((a, b) => a.sourceIndex - b.sourceIndex);
  let sourceIndex = 0;
  let byteOffset = 0;
  for (const pending of pendingOffsets) {
    while (sourceIndex < pending.sourceIndex) {
      const codePoint = text.codePointAt(sourceIndex)!;
      byteOffset += utf8ByteLength(codePoint);
      sourceIndex += codePoint > 0xffff ? 2 : 1;
    }
    problems[pending.problemIndex]!.byteOffset = byteOffset;
  }

  return { ok: false, problems };
}

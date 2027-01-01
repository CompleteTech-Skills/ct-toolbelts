import {
  readBeltWithDiagnosticByteLocations,
  type ByteLocatedBeltProblem,
  type ByteLocateBeltDiagnosticsResult,
} from "./belt-diagnostic-byte-locations.ts";
import {
  formatBeltErrorExcerpt,
  type BeltErrorExcerptOptions,
} from "./belt-error-excerpt.ts";
import type { Belt } from "./belt-reader.ts";

export type TabStopLocatedBeltProblem = ByteLocatedBeltProblem & {
  /** One-based display column, with tabs expanded from the start of the line. */
  displayColumn?: number;
  /** Spaces followed by `^`, aligned to displayColumn on the full source line. */
  marker?: string;
};

export type TabStopLocateBeltDiagnosticsResult =
  | { ok: true; belt: Belt }
  | {
      ok: false;
      problems: TabStopLocatedBeltProblem[];
      excerpt: string;
    };

/** Convert a one-based code-point column using tabs expanded from line start. */
export function displayColumnAtTabStops(
  line: string,
  column: number,
  tabWidth: number,
): number | undefined {
  if (!Number.isInteger(tabWidth) || tabWidth < 1) {
    throw new RangeError("tabWidth must be a positive integer");
  }
  if (!Number.isInteger(column) || column < 1) return undefined;

  let sourceColumn = 1;
  let displayColumn = 1;
  for (const character of line) {
    if (sourceColumn >= column) break;
    displayColumn =
      character === "\t"
        ? displayColumn + (tabWidth - ((displayColumn - 1) % tabWidth))
        : displayColumn + 1;
    sourceColumn++;
  }
  return sourceColumn === column ? displayColumn : undefined;
}

/**
 * Add tab-expanded display columns and full-line caret markers to belt reader
 * diagnostics. Columns count Unicode code points; tabs advance to the next
 * caller-selected stop. These are text columns, not font or pixel measurements.
 */
export function readBeltWithDiagnosticTabStopLocations(
  text: string,
  mode: "local" | "portable",
  tabWidth: number,
  excerptOptions?: BeltErrorExcerptOptions,
): TabStopLocateBeltDiagnosticsResult {
  if (!Number.isInteger(tabWidth) || tabWidth < 1) {
    throw new RangeError("tabWidth must be a positive integer");
  }

  const result: ByteLocateBeltDiagnosticsResult =
    readBeltWithDiagnosticByteLocations(text, mode);
  if (result.ok) return result;

  const problems: TabStopLocatedBeltProblem[] = [];
  const requests: Array<{
    problemIndex: number;
    line: number;
    column: number;
  }> = [];

  for (const problem of result.problems) {
    const located: TabStopLocatedBeltProblem = { ...problem };
    if (
      problem.column !== undefined &&
      Number.isInteger(problem.column) &&
      problem.column >= 1 &&
      Number.isInteger(problem.line) &&
      problem.line >= 1
    ) {
      requests.push({
        problemIndex: problems.length,
        line: problem.line,
        column: problem.column,
      });
    }
    problems.push(located);
  }

  if (requests.length > 0) {
    const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
    requests.sort((a, b) => a.line - b.line || a.column - b.column);

    let requestIndex = 0;
    while (requestIndex < requests.length) {
      const lineNumber = requests[requestIndex]!.line;
      const line = lines[lineNumber - 1];
      if (line === undefined) {
        while (
          requestIndex < requests.length &&
          requests[requestIndex]!.line === lineNumber
        ) {
          requestIndex++;
        }
        continue;
      }

      let sourceColumn = 1;
      let displayColumn = 1;
      let charIndex = 0;
      while (
        requestIndex < requests.length &&
        requests[requestIndex]!.line === lineNumber
      ) {
        const request = requests[requestIndex]!;
        while (sourceColumn < request.column && charIndex < line.length) {
          const codePoint = line.codePointAt(charIndex)!;
          displayColumn =
            codePoint === 9
              ? displayColumn + (tabWidth - ((displayColumn - 1) % tabWidth))
              : displayColumn + 1;
          charIndex += codePoint > 0xffff ? 2 : 1;
          sourceColumn++;
        }
        if (sourceColumn === request.column) {
          const located = problems[request.problemIndex]!;
          located.displayColumn = displayColumn;
          located.marker = `${" ".repeat(displayColumn - 1)}^`;
        }
        requestIndex++;
      }
    }
  }

  return {
    ok: false,
    problems,
    excerpt: formatBeltErrorExcerpt(text, problems, excerptOptions),
  };
}

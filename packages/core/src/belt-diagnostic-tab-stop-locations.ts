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

  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const problems = result.problems.map((problem): TabStopLocatedBeltProblem => {
    const located: TabStopLocatedBeltProblem = { ...problem };
    if (problem.column === undefined) return located;
    const line = lines[problem.line - 1];
    if (line === undefined) return located;

    const displayColumn = displayColumnAtTabStops(
      line,
      problem.column,
      tabWidth,
    );
    if (displayColumn !== undefined) {
      located.displayColumn = displayColumn;
      located.marker = `${" ".repeat(displayColumn - 1)}^`;
    }
    return located;
  });

  return {
    ok: false,
    problems,
    excerpt: formatBeltErrorExcerpt(text, problems, excerptOptions),
  };
}

import {
  readBeltWithDiagnosticSelections,
  type SelectedBeltProblem,
  type SelectionRangeKind,
} from "./belt-diagnostic-selection-range.ts";
import type { Belt } from "./belt-reader.ts";

export type EditorPosition = {
  /** Zero-based line index in the original input. */
  line: number;
  /** Zero-based UTF-16 code-unit offset from the start of that line. */
  character: number;
};

export type BeltDiagnosticEditorRange = {
  start: EditorPosition;
  /** Exclusive end position. */
  end: EditorPosition;
  kind: SelectionRangeKind;
};

export type EditorPositionedBeltProblem = SelectedBeltProblem & {
  range?: BeltDiagnosticEditorRange;
};

export type BeltDiagnosticEditorPositionResult =
  | { ok: true; belt: Belt }
  | { ok: false; problems: EditorPositionedBeltProblem[] };

type OffsetRequest = {
  problemIndex: number;
  endpoint: "start" | "end";
  offset: number;
};

function isValidSelectionRange(
  textLength: number,
  start: number,
  end: number,
): boolean {
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    start <= end &&
    end <= textLength
  );
}

/**
 * Convert absolute UTF-16 selection offsets into zero-based line/character
 * pairs in a single forward pass over line breaks (CRLF, CR, LF).
 */
function attachEditorRanges(
  text: string,
  problems: EditorPositionedBeltProblem[],
): void {
  const requests: OffsetRequest[] = [];

  for (let i = 0; i < problems.length; i++) {
    const selection = problems[i]!.selection;
    if (
      selection === undefined ||
      !isValidSelectionRange(text.length, selection.start, selection.end)
    ) {
      continue;
    }
    requests.push({
      problemIndex: i,
      endpoint: "start",
      offset: selection.start,
    });
    requests.push({ problemIndex: i, endpoint: "end", offset: selection.end });
  }

  requests.sort((a, b) => a.offset - b.offset);

  const starts = new Map<number, EditorPosition>();
  const ends = new Map<number, EditorPosition>();

  let cursor = 0;
  let line = 0;
  let lineStart = 0;

  for (const request of requests) {
    while (cursor < request.offset) {
      const codeUnit = text.charCodeAt(cursor);
      if (codeUnit === 0x0a) {
        cursor++;
        line++;
        lineStart = cursor;
      } else if (codeUnit === 0x0d) {
        cursor++;
        if (cursor < text.length && text.charCodeAt(cursor) === 0x0a) {
          if (cursor === request.offset) {
            break;
          }
          cursor++;
        }
        line++;
        lineStart = cursor;
      } else {
        cursor++;
      }
    }

    const position: EditorPosition = {
      line,
      character: request.offset - lineStart,
    };

    if (request.endpoint === "start") {
      starts.set(request.problemIndex, position);
    } else {
      ends.set(request.problemIndex, position);
    }
  }

  for (let i = 0; i < problems.length; i++) {
    const problem = problems[i]!;
    const start = starts.get(i);
    const end = ends.get(i);
    if (
      problem.selection !== undefined &&
      start !== undefined &&
      end !== undefined
    ) {
      problem.range = {
        start,
        end,
        kind: problem.selection.kind,
      };
    }
  }
}

/**
 * Run readBeltWithDiagnosticSelections on the original source text and mode,
 * converting each absolute UTF-16 selection range into zero-based line and
 * UTF-16 character start/exclusive-end pairs in one pass over line breaks.
 * Retains line, field, message, fix, optional column, and optional selection;
 * omits range when no valid selection is present.
 */
export function readBeltWithDiagnosticEditorPositions(
  text: string,
  mode: "local" | "portable",
): BeltDiagnosticEditorPositionResult {
  const result = readBeltWithDiagnosticSelections(text, mode);
  if (result.ok) {
    return result;
  }

  const problems: EditorPositionedBeltProblem[] = result.problems.map(
    (problem) => {
      const copy: EditorPositionedBeltProblem = {
        line: problem.line,
        field: problem.field,
        message: problem.message,
        fix: problem.fix,
      };
      if (problem.column !== undefined) {
        copy.column = problem.column;
      }
      if (problem.selection !== undefined) {
        copy.selection = {
          start: problem.selection.start,
          end: problem.selection.end,
          kind: problem.selection.kind,
        };
      }
      return copy;
    },
  );

  attachEditorRanges(text, problems);

  return { ok: false, problems };
}

import type { BeltProblem } from "./belt-reader.ts";

export type BeltErrorExcerptOptions = {
  /** Compact excerpts for long single lines around each located field. */
  compact?: boolean;
  /** Maximum line length in Unicode code points before compacting (default: 120). */
  maxLineLength?: number;
  /** Code points of context to keep around each located field (default: 24). */
  contextChars?: number;
};

type LocatedProblem = {
  line: number;
  problem: BeltProblem;
};

type ExcerptGroup = {
  start: number;
  end: number;
  problems: LocatedProblem[];
};

type Span = {
  start: number;
  end: number;
};

type LineFieldMap = {
  spans: Map<string, Span>;
  ambiguous: Set<string>;
};

const DEFAULT_MAX_LINE_LENGTH = 120;
const DEFAULT_CONTEXT_CHARS = 24;
const MERGE_GAP_CODE_POINTS = 3;
const MAX_SCAN_DEPTH = 32;
const ELLIPSIS = "...";

/** Format reader problems with nearby source lines for the caller to display. */
export function formatBeltErrorExcerpt(
  text: string,
  problems: readonly BeltProblem[],
  options?: BeltErrorExcerptOptions,
): string {
  const compact = options?.compact === true;
  const maxLineLength = normalizePositiveInt(
    options?.maxLineLength,
    DEFAULT_MAX_LINE_LENGTH,
  );
  const contextChars = normalizeNonNegativeInt(
    options?.contextChars,
    DEFAULT_CONTEXT_CHARS,
  );

  const lines = text.split(/\r\n|\n|\r/);
  const located: LocatedProblem[] = [];
  const unavailable: BeltProblem[] = [];

  for (const problem of problems) {
    const line = problem.line;
    if (Number.isInteger(line) && line >= 1 && line <= lines.length) {
      located.push({ line, problem });
    } else {
      unavailable.push(problem);
    }
  }
  located.sort((a, b) => a.line - b.line);

  const groups: ExcerptGroup[] = [];
  for (const entry of located) {
    const start = Math.max(1, entry.line - 1);
    const end = Math.min(lines.length, entry.line + 1);
    const previous = groups.at(-1);
    if (previous && start <= previous.end) {
      previous.end = Math.max(previous.end, end);
      previous.problems.push(entry);
    } else {
      groups.push({ start, end, problems: [entry] });
    }
  }

  const sections = groups.map((group) => {
    const diagnostics = group.problems
      .map((entry) => formatProblem(entry.problem, entry.line))
      .join("\n");
    const problemsByLine = new Map<number, BeltProblem[]>();
    for (const entry of group.problems) {
      const list = problemsByLine.get(entry.line);
      if (list) list.push(entry.problem);
      else problemsByLine.set(entry.line, [entry.problem]);
    }

    const sourceLines: string[] = [];
    for (let line = group.start; line <= group.end; line++) {
      const rawLine = lines[line - 1]!;
      const lineProblems = problemsByLine.get(line);
      const marker = lineProblems ? ">" : " ";
      const prefix = `${marker} ${String(line).padStart(4)} | `;
      if (!compact) {
        sourceLines.push(`${prefix}${rawLine}`);
        continue;
      }

      const formatted = formatCompactSourceLine(
        rawLine,
        lineProblems,
        maxLineLength,
        contextChars,
      );
      sourceLines.push(`${prefix}${formatted.line}`);
      for (const note of formatted.notes) {
        sourceLines.push(note);
      }
    }
    return `${diagnostics}\n  Source:\n${sourceLines.join("\n")}`;
  });

  sections.push(...unavailable.map((problem) => formatProblem(problem)));
  return sections.join("\n\n");
}

function formatProblem(problem: BeltProblem, line = problem.line): string {
  return `- ${problem.field} (line ${line}): ${problem.message}\n  Fix: ${problem.fix}`;
}

function normalizePositiveInt(value: number | undefined, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) {
    return fallback;
  }
  return Math.floor(value);
}

function normalizeNonNegativeInt(value: number | undefined, fallback: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return Math.floor(value);
}

function mapCodePoints(text: string): {
  points: string[];
  unitToPoint: number[];
} {
  const points: string[] = [];
  const unitToPoint = new Array<number>(text.length + 1);
  let unit = 0;
  for (const ch of text) {
    unitToPoint[unit] = points.length;
    if (ch.length === 2) unitToPoint[unit + 1] = points.length;
    points.push(ch);
    unit += ch.length;
  }
  unitToPoint[text.length] = points.length;
  return { points, unitToPoint };
}

function mapGraphemeBoundaries(text: string, unitToPoint: readonly number[]) {
  const boundaries = [0];
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const segment of segmenter.segment(text)) {
    const point = unitToPoint[segment.index];
    if (point !== undefined && point !== boundaries.at(-1)) {
      boundaries.push(point);
    }
  }
  const end = unitToPoint.at(-1);
  if (end !== undefined && end !== boundaries.at(-1)) boundaries.push(end);
  return boundaries;
}

function alignGraphemeStart(boundaries: readonly number[], point: number) {
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (boundaries[middle]! <= point) low = middle + 1;
    else high = middle;
  }
  return boundaries[Math.max(0, low - 1)]!;
}

function alignGraphemeEnd(boundaries: readonly number[], point: number) {
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (boundaries[middle]! < point) low = middle + 1;
    else high = middle;
  }
  return boundaries[Math.min(low, boundaries.length - 1)]!;
}

function formatCompactSourceLine(
  rawLine: string,
  lineProblems: readonly BeltProblem[] | undefined,
  maxLineLength: number,
  contextChars: number,
): { line: string; notes: string[] } {
  const { points, unitToPoint } = mapCodePoints(rawLine);
  if (points.length <= maxLineLength) {
    return { line: rawLine, notes: [] };
  }
  const graphemeBoundaries = mapGraphemeBoundaries(rawLine, unitToPoint);

  if (!lineProblems || lineProblems.length === 0) {
    const end = alignGraphemeEnd(
      graphemeBoundaries,
      Math.min(maxLineLength, points.length),
    );
    return {
      line: `${points.slice(0, end).join("")}${ELLIPSIS}`,
      notes: [],
    };
  }

  const fieldMap = scanLineFields(rawLine);
  const spans: Span[] = [];
  const ambiguousFields: string[] = [];
  const seenAmbiguous = new Set<string>();

  for (const problem of lineProblems) {
    const span = lookupFieldSpan(fieldMap, problem.field);
    if (span) {
      const startPt = unitToPoint[span.start] ?? 0;
      const endPt = unitToPoint[span.end] ?? points.length;
      const winStart = alignGraphemeStart(
        graphemeBoundaries,
        Math.max(0, startPt - contextChars),
      );
      const boundedEnd = Math.min(
        endPt + contextChars,
        winStart + maxLineLength,
      );
      const winEnd = alignGraphemeEnd(
        graphemeBoundaries,
        Math.min(points.length, Math.max(startPt + 1, boundedEnd)),
      );
      spans.push({ start: winStart, end: winEnd });
    } else if (!seenAmbiguous.has(problem.field)) {
      seenAmbiguous.add(problem.field);
      ambiguousFields.push(problem.field);
    }
  }

  if (spans.length === 0) {
    const fieldList = ambiguousFields.join(", ");
    return {
      line: `${ELLIPSIS} (location ambiguous for ${fieldList})`,
      notes: [],
    };
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Span[] = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end + MERGE_GAP_CODE_POINTS) {
      previous.end = Math.max(previous.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }

  const parts = merged.map((span) =>
    points.slice(span.start, span.end).join(""),
  );
  const leading = merged[0]!.start > 0 ? ELLIPSIS : "";
  const trailing = merged.at(-1)!.end < points.length ? ELLIPSIS : "";
  const line = `${leading}${parts.join(ELLIPSIS)}${trailing}`;
  const notes =
    ambiguousFields.length > 0
      ? [`  Note: location ambiguous for ${ambiguousFields.join(", ")}`]
      : [];
  return { line, notes };
}

function lookupFieldSpan(
  fieldMap: LineFieldMap | null,
  field: string,
): Span | undefined {
  if (!fieldMap || field === "$") return undefined;
  if (fieldMap.ambiguous.has(field)) return undefined;
  const direct = fieldMap.spans.get(field);
  if (direct) return direct;
  if (field.startsWith('"') && field.endsWith('"')) {
    try {
      const decoded = JSON.parse(field);
      if (typeof decoded === "string") {
        if (fieldMap.ambiguous.has(decoded)) return undefined;
        return fieldMap.spans.get(decoded);
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function scanLineFields(line: string): LineFieldMap | null {
  const spans = new Map<string, Span>();
  const ambiguous = new Set<string>();
  const record = (path: string, start: number, end: number) => {
    if (ambiguous.has(path)) return;
    if (spans.has(path)) {
      spans.delete(path);
      ambiguous.add(path);
      return;
    }
    spans.set(path, { start, end });
  };

  let i = 0;
  const len = line.length;
  const skipWs = () => {
    while (i < len && (line[i] === " " || line[i] === "\t")) i++;
  };
  const atComment = () =>
    line[i] === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t");

  const readQuoted = (): {
    value: string;
    start: number;
    end: number;
  } | null => {
    const start = i;
    const quote = line[i++]!;
    while (i < len) {
      const ch = line[i++]!;
      if (quote === '"' && ch === "\\") {
        if (i >= len) return null;
        i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && line[i] === "'") {
          i++;
          continue;
        }
        const raw = line.slice(start, i);
        if (quote === '"') {
          try {
            const value = JSON.parse(raw);
            if (typeof value !== "string") return null;
            return { value, start, end: i };
          } catch {
            return null;
          }
        }
        return {
          value: raw.slice(1, -1).replaceAll("''", "'"),
          start,
          end: i,
        };
      }
    }
    return null;
  };

  const readPlainScalar = (
    stopAtColon: boolean,
  ): { value: string; start: number; end: number } | null => {
    const start = i;
    while (i < len) {
      const ch = line[i]!;
      if (atComment()) break;
      if (ch === "," || ch === "]" || ch === "}" || ch === "[" || ch === "{") {
        break;
      }
      if (
        stopAtColon &&
        ch === ":" &&
        (i + 1 === len || /[\s,\]}]/.test(line[i + 1]!))
      ) {
        break;
      }
      i++;
    }
    let end = i;
    while (end > start && (line[end - 1] === " " || line[end - 1] === "\t")) {
      end--;
    }
    if (end <= start) return null;
    return { value: line.slice(start, end), start, end };
  };

  const parseValue = (path: string, depth: number): Span | null => {
    if (depth > MAX_SCAN_DEPTH) return null;
    skipWs();
    if (i >= len || atComment()) return null;
    const ch = line[i]!;
    if (ch === "{") {
      const objStart = i++;
      skipWs();
      while (i < len && line[i] !== "}") {
        const keyToken =
          line[i] === '"' || line[i] === "'"
            ? readQuoted()
            : readPlainScalar(true);
        if (!keyToken) return null;
        skipWs();
        if (line[i] !== ":") return null;
        i++;
        const childPath =
          path === "$" ? keyToken.value : `${path}.${keyToken.value}`;
        const valSpan = parseValue(childPath, depth + 1);
        if (!valSpan) return null;
        if (/[.\[]/.test(keyToken.value)) {
          if (path !== "$") {
            ambiguous.add(childPath);
          } else {
            record(keyToken.value, keyToken.start, valSpan.end);
          }
        } else {
          record(childPath, keyToken.start, valSpan.end);
        }
        skipWs();
        if (line[i] === ",") {
          i++;
          skipWs();
          continue;
        }
        if (line[i] === "}") break;
        return null;
      }
      if (line[i] !== "}") return null;
      return { start: objStart, end: ++i };
    }
    if (ch === "[") {
      const arrStart = i++;
      let index = 0;
      skipWs();
      while (i < len && line[i] !== "]") {
        const elemPath = `${path}[${index++}]`;
        const elemSpan = parseValue(elemPath, depth + 1);
        if (!elemSpan) return null;
        record(elemPath, elemSpan.start, elemSpan.end);
        skipWs();
        if (line[i] === ",") {
          i++;
          skipWs();
          continue;
        }
        if (line[i] === "]") break;
        return null;
      }
      if (line[i] !== "]") return null;
      return { start: arrStart, end: ++i };
    }
    if (ch === '"' || ch === "'") {
      const token = readQuoted();
      return token ? { start: token.start, end: token.end } : null;
    }
    const token = readPlainScalar(false);
    return token ? { start: token.start, end: token.end } : null;
  };

  skipWs();
  if (i >= len || atComment()) return null;

  if (line[i] === "{" || line[i] === "[") {
    const parsed = parseValue("$", 0);
    if (!parsed) return null;
    skipWs();
    if (i < len && !atComment()) return null;
    return { spans, ambiguous };
  }

  // Handle a block YAML key whose value is a single-line flow collection, e.g. `items: [{...}]`.
  const blockKey =
    line[i] === '"' || line[i] === "'" ? readQuoted() : readPlainScalar(true);
  if (!blockKey) return null;
  skipWs();
  if (line[i] !== ":") return null;
  i++;
  skipWs();
  if (i >= len || (line[i] !== "{" && line[i] !== "[")) return null;
  const valSpan = parseValue(blockKey.value, 0);
  if (!valSpan) return null;
  skipWs();
  if (i < len && !atComment()) return null;
  record(blockKey.value, blockKey.start, valSpan.end);
  return { spans, ambiguous };
}

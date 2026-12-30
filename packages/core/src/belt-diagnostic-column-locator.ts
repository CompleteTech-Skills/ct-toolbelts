import { readBelt, type Belt, type BeltProblem } from "./belt-reader.ts";

export type LocatedBeltProblem = BeltProblem & {
  column?: number;
};

export type LocateBeltDiagnosticsResult =
  { ok: true; belt: Belt } | { ok: false; problems: LocatedBeltProblem[] };

type SourcePos = {
  line: number;
  column: number;
};

type LocationIndex = {
  positions: Map<string, SourcePos>;
  ambiguous: Set<string>;
};

type SourceLine = {
  number: number;
  start: number;
  end: number;
  indent: number;
  bodyStart: number;
  bodyEnd: number;
  raw: string;
  body: string;
};

const MAX_SCAN_DEPTH = 32;

function rootFieldName(field: string): string {
  return /[.\[]/.test(field) ? JSON.stringify(field) : field;
}

function childFieldPath(parent: string, key: string): string {
  return parent === "$" ? rootFieldName(key) : `${parent}.${key}`;
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function positionAt(
  source: string,
  lineStarts: readonly number[],
  offset: number,
): SourcePos {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  const lineStart = lineStarts[low]!;
  const prefix = source.slice(lineStart, offset);
  return {
    line: low + 1,
    column: [...prefix].length + 1,
  };
}

function recordLocation(
  index: LocationIndex,
  field: string,
  pos: SourcePos,
): void {
  if (index.ambiguous.has(field)) return;
  if (index.positions.has(field)) {
    index.positions.delete(field);
    index.ambiguous.add(field);
    return;
  }
  index.positions.set(field, pos);
}

function stripLineCommentEnd(raw: string, flowDepth: number): number {
  let quote = "";
  let escaped = false;
  let scalarStarted = false;
  let depth = flowDepth;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && raw[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if (c === "#" && (i === 0 || raw[i - 1] === " " || raw[i - 1] === "\t")) {
      let end = i;
      while (end > 0 && (raw[end - 1] === " " || raw[end - 1] === "\t")) end--;
      return end;
    }
    if (!scalarStarted && (c === '"' || c === "'")) {
      quote = c;
      scalarStarted = true;
    } else if (!scalarStarted && (c === "[" || c === "{")) {
      depth++;
    } else if (depth > 0 && (c === "]" || c === "}")) {
      depth--;
      scalarStarted = true;
    } else if (
      (c === "," && depth > 0) ||
      (c === ":" &&
        (i + 1 === raw.length ||
          raw[i + 1] === " " ||
          raw[i + 1] === "\t" ||
          (depth > 0 && /[\[\]{},]/.test(raw[i + 1]!)))) ||
      (c === "-" &&
        !scalarStarted &&
        (i + 1 === raw.length || /\s/.test(raw[i + 1]!)))
    ) {
      scalarStarted = false;
    } else if (!/\s/.test(c)) {
      scalarStarted = true;
    }
  }
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === " " || raw[end - 1] === "\t")) end--;
  return end;
}

function unquoteYamlKey(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed[0] === '"') {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (trimmed[0] === "'") {
    for (let i = 1; i < trimmed.length; i++) {
      if (trimmed[i] !== "'") continue;
      if (trimmed[i + 1] === "'") {
        i++;
        continue;
      }
      if (i !== trimmed.length - 1) return undefined;
      return trimmed.slice(1, -1).replaceAll("''", "'");
    }
    return undefined;
  }
  return trimmed;
}

function scanJson(
  source: string,
  lineStarts: readonly number[],
  index: LocationIndex,
): boolean {
  let i = source.startsWith("\uFEFF") ? 1 : 0;
  try {
    JSON.parse(source.slice(i));
  } catch {
    return false;
  }

  const ws = (): void => {
    while (i < source.length && /\s/.test(source[i]!)) i++;
  };

  const readString = (): string => {
    const start = i++;
    let escaped = false;
    while (i < source.length) {
      const c = source[i++]!;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') return JSON.parse(source.slice(start, i)) as string;
    }
    throw new Error("unterminated string");
  };

  const visit = (path: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH) return;
    ws();
    if (i >= source.length) return;
    const ch = source[i];
    if (ch === "{") {
      i++;
      ws();
      while (i < source.length && source[i] !== "}") {
        const keyOffset = i;
        const key = readString();
        const child = childFieldPath(path, key);
        recordLocation(index, child, positionAt(source, lineStarts, keyOffset));
        ws();
        if (source[i++] !== ":") return;
        visit(child, depth + 1);
        ws();
        if (source[i] === ",") {
          i++;
          ws();
          continue;
        }
        break;
      }
      if (source[i] === "}") i++;
      return;
    }
    if (ch === "[") {
      i++;
      ws();
      let itemIndex = 0;
      while (i < source.length && source[i] !== "]") {
        ws();
        const itemPath = `${path}[${itemIndex++}]`;
        recordLocation(index, itemPath, positionAt(source, lineStarts, i));
        visit(itemPath, depth + 1);
        ws();
        if (source[i] === ",") {
          i++;
          ws();
          continue;
        }
        break;
      }
      if (source[i] === "]") i++;
      return;
    }
    if (ch === '"') {
      readString();
      return;
    }
    while (i < source.length && !/[\s,\]}]/.test(source[i]!)) i++;
  };

  try {
    visit("$", 0);
  } catch {
    return false;
  }
  return true;
}

function scanFlow(
  source: string,
  startOffset: number,
  lineStarts: readonly number[],
  field: string,
  index: LocationIndex,
): number {
  let i = startOffset;

  const skipWsAndComments = (): void => {
    while (i < source.length) {
      const c = source[i]!;
      if (c === " " || c === "\t" || c === "\n") {
        i++;
        continue;
      }
      if (
        c === "#" &&
        (i === 0 ||
          source[i - 1] === " " ||
          source[i - 1] === "\t" ||
          source[i - 1] === "\n")
      ) {
        while (i < source.length && source[i] !== "\n") i++;
        continue;
      }
      break;
    }
  };

  const readQuoted = (): { text: string; ok: boolean } => {
    const start = i;
    const quote = source[i++]!;
    while (i < source.length) {
      const ch = source[i++]!;
      if (quote === '"' && ch === "\\") {
        if (i < source.length) i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && source[i] === "'") {
          i++;
          continue;
        }
        return { text: source.slice(start, i), ok: true };
      }
    }
    return { text: source.slice(start, i), ok: false };
  };

  const visit = (path: string, depth: number): boolean => {
    if (depth > MAX_SCAN_DEPTH) return false;
    skipWsAndComments();
    if (i >= source.length) return false;
    const c = source[i]!;
    if (c === "[" || c === "{") {
      const isArray = c === "[";
      const endChar = isArray ? "]" : "}";
      i++;
      skipWsAndComments();
      let itemIndex = 0;
      while (i < source.length && source[i] !== endChar) {
        if (source[i] === ",") return false;
        if (isArray) {
          const itemPath = `${path}[${itemIndex++}]`;
          recordLocation(index, itemPath, positionAt(source, lineStarts, i));
          if (!visit(itemPath, depth + 1)) return false;
        } else {
          const keyOffset = i;
          let keyText: string;
          if (source[i] === '"' || source[i] === "'") {
            const quoted = readQuoted();
            if (!quoted.ok) return false;
            keyText = quoted.text;
          } else {
            const keyStart = i;
            while (
              i < source.length &&
              !(
                source[i] === ":" &&
                (i + 1 === source.length || /[\s,\]}]/.test(source[i + 1]!))
              ) &&
              !/[,{}\[\]]/.test(source[i]!)
            ) {
              i++;
            }
            keyText = source.slice(keyStart, i);
          }
          const key = unquoteYamlKey(keyText);
          if (key === undefined || key === "__proto__") return false;
          skipWsAndComments();
          if (source[i] !== ":") return false;
          i++;
          const child = childFieldPath(path, key);
          recordLocation(
            index,
            child,
            positionAt(source, lineStarts, keyOffset),
          );
          if (!visit(child, depth + 1)) return false;
        }
        skipWsAndComments();
        if (source[i] === endChar) break;
        if (source[i] !== ",") return false;
        i++;
        skipWsAndComments();
      }
      if (source[i] !== endChar) return false;
      i++;
      return true;
    }
    if (c === '"' || c === "'") {
      return readQuoted().ok;
    }
    const start = i;
    while (i < source.length && !/[,\]}]/.test(source[i]!)) {
      if (
        source[i] === "#" &&
        i > start &&
        (source[i - 1] === " " || source[i - 1] === "\t")
      ) {
        while (i < source.length && source[i] !== "\n") i++;
        break;
      }
      i++;
    }
    return i > start;
  };

  visit(field, 0);
  return i;
}

function findBlockColon(s: string): number {
  let quote = "";
  let escaped = false;
  let previous = "";
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && s[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if (
      (c === '"' || c === "'") &&
      (!previous || /[\[\]{},:]/.test(previous))
    ) {
      quote = c;
      continue;
    }
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (
      c === ":" &&
      depth === 0 &&
      (i + 1 === s.length || /\s/.test(s[i + 1]!))
    ) {
      return i;
    }
    if (c !== " " && c !== "\t") previous = c;
  }
  return -1;
}

function flowBalanceDelta(s: string): number {
  let quote = "";
  let escaped = false;
  let previous = "";
  let delta = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && s[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if (
      (c === '"' || c === "'") &&
      (!previous || /[\[\]{},:]/.test(previous))
    ) {
      quote = c;
      continue;
    }
    if (c === "[" || c === "{") delta++;
    else if (c === "]" || c === "}") delta--;
    if (c !== " " && c !== "\t") previous = c;
  }
  return delta;
}

function scanYaml(
  source: string,
  lineStarts: readonly number[],
  index: LocationIndex,
): void {
  const rawLines = source.split("\n");
  const lines: SourceLine[] = [];
  let flowDepth = 0;

  for (let idx = 0; idx < rawLines.length; idx++) {
    let raw = rawLines[idx]!;
    const lineStart = lineStarts[idx]!;
    let bomShift = 0;
    if (idx === 0 && raw.startsWith("\uFEFF")) {
      raw = raw.slice(1);
      bomShift = 1;
    }
    const leadingMatch = raw.match(/^\s*/);
    if (leadingMatch && leadingMatch[0].includes("\t")) return;
    const commentEnd = stripLineCommentEnd(raw, flowDepth);
    const clean = raw.slice(0, commentEnd);
    const indent = clean.length - clean.replace(/^ +/, "").length;
    const body = clean.slice(indent);
    if (!body) continue;
    if (/^(?:%|---(?:\s|$)|\.\.\.(?:\s|$))/.test(body)) return;
    flowDepth = Math.max(0, flowDepth + flowBalanceDelta(body));
    lines.push({
      number: idx + 1,
      start: lineStart + bomShift,
      end: lineStart + bomShift + raw.length,
      indent,
      bodyStart: lineStart + bomShift + indent,
      bodyEnd: lineStart + bomShift + commentEnd,
      raw,
      body,
    });
  }

  let pos = 0;

  const consumeFlowValue = (
    valueOffset: number,
    valueText: string,
    field: string,
  ): void => {
    scanFlow(source, valueOffset, lineStarts, field, index);
    let balance = flowBalanceDelta(valueText);
    while (balance > 0 && pos < lines.length) {
      const next = lines[pos++]!;
      balance += flowBalanceDelta(next.body);
    }
  };

  const scanBlock = (indent: number, field: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH) return;
    const first = lines[pos];
    if (!first || first.indent !== indent) return;
    const isList = first.body === "-" || first.body.startsWith("- ");

    if (isList) {
      let itemIndex = 0;
      while (
        pos < lines.length &&
        lines[pos]!.indent === indent &&
        (lines[pos]!.body === "-" || lines[pos]!.body.startsWith("- "))
      ) {
        const row = lines[pos++]!;
        const itemPath = `${field}[${itemIndex++}]`;
        recordLocation(
          index,
          itemPath,
          positionAt(source, lineStarts, row.bodyStart),
        );
        const afterDash = row.body.slice(1);
        const leadingSpaces =
          afterDash.length - afterDash.replace(/^ +/, "").length;
        const rest = afterDash.slice(leadingSpaces);
        const restOffset = row.bodyStart + 1 + leadingSpaces;
        if (!rest) {
          if (pos < lines.length && lines[pos]!.indent > indent) {
            scanBlock(lines[pos]!.indent, itemPath, depth + 1);
          }
          continue;
        }
        if (/^-(?:\s|$)/.test(rest)) return;

        const colon = findBlockColon(rest);
        if (colon >= 0 && !rest.startsWith("[") && !rest.startsWith("{")) {
          const key = unquoteYamlKey(rest.slice(0, colon));
          if (key === undefined || key === "__proto__") return;
          const firstChild = childFieldPath(itemPath, key);
          recordLocation(
            index,
            firstChild,
            positionAt(source, lineStarts, restOffset),
          );
          const afterColon = rest.slice(colon + 1);
          const valSpaces =
            afterColon.length - afterColon.replace(/^ +/, "").length;
          const val = afterColon.slice(valSpaces);
          const valOffset = restOffset + colon + 1 + valSpaces;
          const siblingIndent = row.indent + 1 + leadingSpaces;

          if (val) {
            if (val.startsWith("[") || val.startsWith("{")) {
              consumeFlowValue(valOffset, val, firstChild);
            }
          } else if (pos < lines.length && lines[pos]!.indent > indent) {
            scanBlock(lines[pos]!.indent, firstChild, depth + 1);
          }

          while (pos < lines.length && lines[pos]!.indent > indent) {
            const childRow = lines[pos]!;
            if (childRow.indent !== siblingIndent) return;
            if (childRow.body === "-" || childRow.body.startsWith("- ")) break;
            const ci = findBlockColon(childRow.body);
            if (ci < 0) return;
            pos++;
            const ck = unquoteYamlKey(childRow.body.slice(0, ci));
            if (ck === undefined || ck === "__proto__") return;
            const childPath = childFieldPath(itemPath, ck);
            recordLocation(
              index,
              childPath,
              positionAt(source, lineStarts, childRow.bodyStart),
            );
            const cAfter = childRow.body.slice(ci + 1);
            const cSpaces = cAfter.length - cAfter.replace(/^ +/, "").length;
            const cv = cAfter.slice(cSpaces);
            const cvOffset = childRow.bodyStart + ci + 1 + cSpaces;
            if (cv) {
              if (cv.startsWith("[") || cv.startsWith("{")) {
                consumeFlowValue(cvOffset, cv, childPath);
              }
            } else if (
              pos < lines.length &&
              (lines[pos]!.indent > siblingIndent ||
                (lines[pos]!.indent === siblingIndent &&
                  (lines[pos]!.body === "-" ||
                    lines[pos]!.body.startsWith("- "))))
            ) {
              scanBlock(lines[pos]!.indent, childPath, depth + 1);
            }
          }
        } else if (rest.startsWith("[") || rest.startsWith("{")) {
          consumeFlowValue(restOffset, rest, itemPath);
        }
      }
      return;
    }

    while (
      pos < lines.length &&
      lines[pos]!.indent === indent &&
      !(lines[pos]!.body === "-" || lines[pos]!.body.startsWith("- "))
    ) {
      const row = lines[pos++]!;
      const colon = findBlockColon(row.body);
      if (colon < 1) return;
      const key = unquoteYamlKey(row.body.slice(0, colon));
      if (key === undefined || key === "__proto__") return;
      const childPath = childFieldPath(field, key);
      recordLocation(
        index,
        childPath,
        positionAt(source, lineStarts, row.bodyStart),
      );
      const afterColon = row.body.slice(colon + 1);
      const valSpaces =
        afterColon.length - afterColon.replace(/^ +/, "").length;
      const val = afterColon.slice(valSpaces);
      const valOffset = row.bodyStart + colon + 1 + valSpaces;
      if (val) {
        if (val.startsWith("[") || val.startsWith("{")) {
          consumeFlowValue(valOffset, val, childPath);
        }
      } else if (pos < lines.length && lines[pos]!.indent > indent) {
        scanBlock(lines[pos]!.indent, childPath, depth + 1);
      } else if (
        pos < lines.length &&
        lines[pos]!.indent === indent &&
        (lines[pos]!.body === "-" || lines[pos]!.body.startsWith("- "))
      ) {
        scanBlock(indent, childPath, depth + 1);
      }
    }
  };

  if (lines.length > 0) {
    scanBlock(lines[0]!.indent, "$", 1);
  }
}

function buildLocationIndex(text: string): LocationIndex {
  const source = normalizeLineEndings(text);
  const lineStarts = buildLineStarts(source);
  const index: LocationIndex = {
    positions: new Map(),
    ambiguous: new Set(),
  };
  if (scanJson(source, lineStarts, index)) {
    return index;
  }
  index.positions.clear();
  index.ambiguous.clear();
  scanYaml(source, lineStarts, index);
  return index;
}

/**
 * Run readBelt on the original text and mode, enriching each diagnostic with an
 * optional one-based character column when the field path resolves unambiguously
 * on the reported line.
 */
export function readBeltWithDiagnosticColumns(
  text: string,
  mode: "local" | "portable",
): LocateBeltDiagnosticsResult {
  const result = readBelt(text, mode);
  if (result.ok) {
    return result;
  }

  const index = buildLocationIndex(text);
  const problems: LocatedBeltProblem[] = result.problems.map((problem) => {
    const base: LocatedBeltProblem = {
      line: problem.line,
      field: problem.field,
      message: problem.message,
      fix: problem.fix,
    };
    const located = index.positions.get(problem.field);
    if (
      located &&
      !index.ambiguous.has(problem.field) &&
      located.line === problem.line
    ) {
      base.column = located.column;
    }
    return base;
  });

  return { ok: false, problems };
}

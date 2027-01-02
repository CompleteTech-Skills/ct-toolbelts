import type { IndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

const REFERENCE_DEFINITION_PATTERN =
  /^ {0,3}\[([^\[\]\r\n]+)\]:\s+(?:<([^<>\r\n]+)>|(\S+))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*$/u;

function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/gu, " ").toLowerCase();
}

function findClosingBracket(
  text: string,
  openIndex: number,
  allowNested: boolean,
): number {
  let depth = 0;
  for (let i = openIndex + 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === "[") {
      if (!allowNested) return -1;
      depth++;
      continue;
    }
    if (ch === "]") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

function parseInlineDestinationEnd(text: string, openParen: number): number {
  let i = openParen + 1;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  if (i >= text.length) return -1;

  if (text[i] === "<") {
    i++;
    const start = i;
    while (i < text.length && text[i] !== ">") {
      if (text[i] === "\n" || text[i] === "\r") return -1;
      if (text[i] === "\\" && i + 1 < text.length) {
        i += 2;
        continue;
      }
      i++;
    }
    if (i >= text.length || text[i] !== ">" || i === start) return -1;
    i++;
  } else {
    const start = i;
    let parenDepth = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "\\") {
        if (i + 1 >= text.length) return -1;
        i += 2;
        continue;
      }
      if (ch === "\n" || ch === "\r" || ch === " " || ch === "\t") break;
      if (ch === "(") {
        parenDepth++;
        i++;
        continue;
      }
      if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth--;
        i++;
        continue;
      }
      i++;
    }
    if (parenDepth !== 0 || i === start) return -1;
  }

  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  if (i >= text.length) return -1;

  const titleOpen = text[i];
  if (titleOpen === '"' || titleOpen === "'" || titleOpen === "(") {
    const titleClose = titleOpen === "(" ? ")" : titleOpen;
    i++;
    while (i < text.length && text[i] !== titleClose) {
      if (text[i] === "\n" || text[i] === "\r") return -1;
      if (text[i] === "\\") {
        if (i + 1 >= text.length) return -1;
        i += 2;
        continue;
      }
      i++;
    }
    if (i >= text.length || text[i] !== titleClose) return -1;
    i++;
    while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  }

  if (i >= text.length || text[i] !== ")") return -1;
  return i;
}

function stripReferenceDefinitions(text: string): {
  body: string;
  definitions: Set<string>;
} {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/u);
  const definitions = new Set<string>();
  const kept: string[] = [];
  let removedAny = false;

  for (const line of lines) {
    const match = REFERENCE_DEFINITION_PATTERN.exec(line);
    if (match) {
      const key = normalizeReferenceLabel(match[1] ?? "");
      if (key.length > 0) {
        definitions.add(key);
        removedAny = true;
        continue;
      }
    }
    kept.push(line);
  }

  if (!removedAny) return { body: text, definitions };

  // Trim blank lines left only because trailing or leading reference definitions were removed.
  while (kept.length > 0 && kept[0]!.trim() === "") kept.shift();
  while (kept.length > 0 && kept[kept.length - 1]!.trim() === "") kept.pop();

  const collapsed: string[] = [];
  for (const line of kept) {
    if (
      line.trim() === "" &&
      collapsed.length > 0 &&
      collapsed[collapsed.length - 1]!.trim() === ""
    ) {
      continue;
    }
    collapsed.push(line);
  }
  return { body: collapsed.join(newline), definitions };
}

/**
 * Strip ordinary Markdown inline link destinations and reference-style link
 * definitions from a description while preserving human-readable link labels,
 * punctuation, ordinary parentheses, surrounding sentences, and incomplete
 * markup.
 *
 * Limitations:
 * - Does not parse CommonMark autolinks (`<https://...>`), bare URLs, or
 *   multi-line link definitions/titles.
 * - Image syntax (`![alt](url)`) is left unchanged rather than stripped.
 * - Inline link labels with nested markup are emitted verbatim.
 */
export function stripMarkdownLinkDestinations(text: string): string {
  const { body, definitions } = stripReferenceDefinitions(text);
  let result = "";

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;

    if (ch === "\\") {
      result += ch;
      if (i + 1 < body.length) {
        result += body[i + 1]!;
        i++;
      }
      continue;
    }

    if (ch === "!" && body[i + 1] === "[") {
      result += "![";
      i++;
      continue;
    }

    if (ch === "[") {
      const closeBracket = findClosingBracket(body, i, true);
      if (closeBracket !== -1) {
        const label = body.slice(i + 1, closeBracket);
        const nextChar = body[closeBracket + 1];

        if (nextChar === "(") {
          const endParen = parseInlineDestinationEnd(body, closeBracket + 1);
          if (endParen !== -1) {
            result += label;
            i = endParen;
            continue;
          }
        } else if (nextChar === "[" && definitions.size > 0) {
          const refEnd = findClosingBracket(body, closeBracket + 1, false);
          if (refEnd !== -1) {
            const rawRef = body.slice(closeBracket + 2, refEnd);
            const key = normalizeReferenceLabel(
              rawRef.trim() === "" ? label : rawRef,
            );
            if (definitions.has(key)) {
              result += label;
              i = refEnd;
              continue;
            }
          }
        } else if (definitions.size > 0) {
          const key = normalizeReferenceLabel(label);
          if (key.length > 0 && definitions.has(key)) {
            result += label;
            i = closeBracket;
            continue;
          }
        }
      }
    }

    result += ch;
  }

  return result;
}

/**
 * Return a copy of an index entry whose description has ordinary Markdown link
 * destinations and reference definitions removed without modifying the input
 * entry or any source-stated fields.
 */
export function preprocessMarkdownLinkDescriptions(
  entry: IndexEntry,
): IndexEntry {
  const copy = structuredClone(entry);
  if (copy.description !== undefined) {
    copy.description = stripMarkdownLinkDestinations(copy.description);
  }
  return copy;
}

/**
 * Run the existing `inferFields` helper after preprocessing Markdown link
 * destinations out of the entry description. Source-stated fields are
 * preserved and inferred fields retain their `worked-out` origin marker.
 */
export function inferFieldsWithStrippedMarkdownLinks(
  entry: IndexEntry,
): IndexEntry {
  return inferFields(preprocessMarkdownLinkDescriptions(entry));
}

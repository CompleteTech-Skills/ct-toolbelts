import { estimateItemSize } from "./item-size.ts";

export type LineEndingPair = {
  id: string;
  lfText: string;
  crlfText: string;
};

export type LineEndingItemEffect = {
  id: string;
  lineBreakCount: number;
  lfCodePoints: number;
  crlfCodePoints: number;
  codePointDifference: number;
  lfEstimatedTokens: number;
  crlfEstimatedTokens: number;
  estimatedTokenDifference: number;
  estimateBasis: "synthetic";
};

export type LineEndingEffects = {
  items: LineEndingItemEffect[];
  totals: {
    itemCount: number;
    lfCodePoints: number;
    crlfCodePoints: number;
    codePointDifference: number;
    lfEstimatedTokens: number;
    crlfEstimatedTokens: number;
    estimatedTokenDifference: number;
  };
};

function codePointCount(text: string): number {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

function newlineCount(text: string): number {
  let count = 0;
  for (const character of text) {
    if (character === "\n") count += 1;
  }
  return count;
}

function normalizeLfDelivery(text: string, label: string): string {
  if (text.includes("\r")) {
    throw new RangeError(`${label} must use LF line endings only`);
  }
  return text;
}

function normalizeCrlfDelivery(text: string, label: string): string {
  let normalized = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\r") {
      if (text[index + 1] !== "\n") {
        throw new RangeError(`${label} must use CRLF line endings only`);
      }
      normalized += "\n";
      index += 1;
    } else if (character === "\n") {
      throw new RangeError(`${label} must use CRLF line endings only`);
    } else {
      normalized += character;
    }
  }
  return normalized;
}

/** Compare matched LF and CRLF deliveries without returning either source text. */
export function estimateLineEndingEffects(
  pairs: readonly LineEndingPair[],
): LineEndingEffects {
  if (!Array.isArray(pairs)) throw new TypeError("Pairs must be an array");

  const ids = new Set<string>();
  const items: LineEndingItemEffect[] = [];
  let lfCodePoints = 0;
  let crlfCodePoints = 0;
  let lfEstimatedTokens = 0;
  let crlfEstimatedTokens = 0;

  for (const pair of pairs) {
    if (typeof pair !== "object" || pair === null) {
      throw new TypeError("Each pair must be an object");
    }
    if (typeof pair.id !== "string" || pair.id.trim() === "") {
      throw new TypeError("Each pair id must be a non-empty string");
    }
    if (ids.has(pair.id)) throw new RangeError("Pair ids must be unique");
    ids.add(pair.id);
    if (typeof pair.lfText !== "string" || typeof pair.crlfText !== "string") {
      throw new TypeError("Each pair must contain LF and CRLF text");
    }

    const lf = normalizeLfDelivery(pair.lfText, "LF text");
    const crlf = normalizeCrlfDelivery(pair.crlfText, "CRLF text");
    if (lf !== crlf) {
      const lfWithoutFinalNewline = lf.endsWith("\n") ? lf.slice(0, -1) : lf;
      const crlfWithoutFinalNewline = crlf.endsWith("\n")
        ? crlf.slice(0, -1)
        : crlf;
      if (
        lfWithoutFinalNewline === crlfWithoutFinalNewline &&
        lf.endsWith("\n") !== crlf.endsWith("\n")
      ) {
        throw new RangeError("Pair has a missing final newline");
      }
      throw new RangeError("Pair contains unrelated text edits");
    }

    const itemLfCodePoints = codePointCount(pair.lfText);
    const itemCrlfCodePoints = codePointCount(pair.crlfText);
    const itemLfEstimatedTokens = estimateItemSize(pair.lfText);
    const itemCrlfEstimatedTokens = estimateItemSize(pair.crlfText);
    const item: LineEndingItemEffect = {
      id: pair.id,
      lineBreakCount: newlineCount(lf),
      lfCodePoints: itemLfCodePoints,
      crlfCodePoints: itemCrlfCodePoints,
      codePointDifference: itemCrlfCodePoints - itemLfCodePoints,
      lfEstimatedTokens: itemLfEstimatedTokens,
      crlfEstimatedTokens: itemCrlfEstimatedTokens,
      estimatedTokenDifference: itemCrlfEstimatedTokens - itemLfEstimatedTokens,
      estimateBasis: "synthetic",
    };
    items.push(item);
    lfCodePoints += itemLfCodePoints;
    crlfCodePoints += itemCrlfCodePoints;
    lfEstimatedTokens += itemLfEstimatedTokens;
    crlfEstimatedTokens += itemCrlfEstimatedTokens;
  }

  return {
    items,
    totals: {
      itemCount: items.length,
      lfCodePoints,
      crlfCodePoints,
      codePointDifference: crlfCodePoints - lfCodePoints,
      lfEstimatedTokens,
      crlfEstimatedTokens,
      estimatedTokenDifference: crlfEstimatedTokens - lfEstimatedTokens,
    },
  };
}

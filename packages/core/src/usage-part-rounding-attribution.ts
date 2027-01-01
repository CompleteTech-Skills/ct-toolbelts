export type UsageTextPart = {
  /** Stable identity of one complete text part. */
  name: string;
  text: string;
};

export type UsagePartRoundingAttribution = {
  /** Estimated tokens in the summary by itself. */
  summaryEstimatedTokens: number;
  parts: {
    name: string;
    minimumMarginalEstimatedTokens: number;
    maximumMarginalEstimatedTokens: number;
  }[];
};

const ALL_REMAINDERS = 0b1111;

const isCompleteText = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (
        i + 1 >= text.length ||
        text.charCodeAt(i + 1) < 0xdc00 ||
        text.charCodeAt(i + 1) > 0xdfff
      ) {
        return false;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
};

const codePointLength = (text: string): number => {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < text.length &&
      (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00
    ) {
      i += 1;
    }
    count += 1;
  }
  return count;
};

const estimatedTokens = (characters: number): number =>
  Math.ceil(characters / 4);

const rotateLeft4 = (mask: number, shift: number): number =>
  shift === 0
    ? mask
    : ((mask << shift) | (mask >>> (4 - shift))) & ALL_REMAINDERS;

const addRemainder = (mask: number, remainder: number): number =>
  remainder === 0 ? mask : mask | rotateLeft4(mask, remainder);

const combineRemainders = (left: number, right: number): number => {
  if (left === ALL_REMAINDERS || right === ALL_REMAINDERS) {
    return ALL_REMAINDERS;
  }
  let combined = 0;
  for (let shift = 0; shift < 4; shift += 1) {
    if ((right & (1 << shift)) !== 0) {
      combined |= rotateLeft4(left, shift);
    }
  }
  return combined;
};

/**
 * Attribute rounded token increases across all orders of complete named parts,
 * with the summary always read first. Values are estimates using one token per
 * four Unicode code points and rounding the combined text once. The summary
 * and every part must be complete text with well-formed UTF-16; stream chunks
 * that may split a surrogate pair must be combined before attribution.
 */
export function usagePartRoundingAttribution(input: {
  summary: string;
  parts: readonly UsageTextPart[];
}): UsagePartRoundingAttribution {
  if (typeof input.summary !== "string" || !Array.isArray(input.parts)) {
    throw new TypeError("summary and complete text parts are required");
  }
  if (!isCompleteText(input.summary)) {
    throw new TypeError("summary must be complete well-formed text");
  }

  const uniqueParts: UsageTextPart[] = [];
  const byName = new Map<string, string>();
  for (const part of input.parts) {
    if (part === null || typeof part !== "object") {
      throw new TypeError("each complete text part needs a name and text");
    }
    const name = part.name;
    const text = part.text;
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      typeof text !== "string" ||
      !isCompleteText(text)
    ) {
      throw new TypeError(
        "each complete text part needs a name and well-formed text",
      );
    }
    const previous = byName.get(name);
    if (previous !== undefined) {
      if (previous !== text) {
        throw new TypeError("one part identity cannot have conflicting text");
      }
      continue;
    }
    byName.set(name, text);
    uniqueParts.push({ name, text });
  }

  const summaryCharacters = codePointLength(input.summary);
  const count = uniqueParts.length;
  const partCharacters = new Array<number>(count);
  const partRemainders = new Uint8Array(count);
  const prefix = new Uint8Array(count);

  let prefixMask = 1 << (summaryCharacters % 4);
  for (let index = 0; index < count; index += 1) {
    prefix[index] = prefixMask;
    const length = codePointLength(uniqueParts[index].text);
    const remainder = length % 4;
    partCharacters[index] = length;
    partRemainders[index] = remainder;
    prefixMask = addRemainder(prefixMask, remainder);
  }

  const result = new Array<{
    name: string;
    minimumMarginalEstimatedTokens: number;
    maximumMarginalEstimatedTokens: number;
  }>(count);

  let suffixMask = 1;
  for (let index = count - 1; index >= 0; index -= 1) {
    const reachable = combineRemainders(prefix[index], suffixMask);
    const ownLength = partCharacters[index];
    const ownRemainder = partRemainders[index];
    const fullTokens = Math.floor(ownLength / 4);
    let minIncrease = Infinity;
    let maxIncrease = -Infinity;
    for (let remainder = 0; remainder < 4; remainder += 1) {
      if ((reachable & (1 << remainder)) === 0) continue;
      const increase =
        Math.ceil((remainder + ownRemainder) / 4) -
        Math.ceil(remainder / 4) +
        fullTokens;
      if (increase < minIncrease) minIncrease = increase;
      if (increase > maxIncrease) maxIncrease = increase;
    }
    result[index] = {
      name: uniqueParts[index].name,
      minimumMarginalEstimatedTokens: minIncrease,
      maximumMarginalEstimatedTokens: maxIncrease,
    };
    suffixMask = addRemainder(suffixMask, ownRemainder);
  }

  return {
    summaryEstimatedTokens: estimatedTokens(summaryCharacters),
    parts: result,
  };
}

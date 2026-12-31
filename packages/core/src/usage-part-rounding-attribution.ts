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

const codePointLength = (text: string): number => Array.from(text).length;
const estimatedTokens = (characters: number): number =>
  Math.ceil(characters / 4);

const addRemainder = (reachable: ReadonlySet<number>, remainder: number) => {
  const result = new Set<number>();
  for (const current of reachable) {
    result.add((current + remainder) % 4);
  }
  return result;
};

/**
 * Attribute rounded token increases across all orders of complete named parts,
 * with the summary always read first. Values are estimates using one token per
 * four Unicode code points and rounding the combined text once.
 */
export function usagePartRoundingAttribution(input: {
  summary: string;
  parts: readonly UsageTextPart[];
}): UsagePartRoundingAttribution {
  if (typeof input.summary !== "string" || !Array.isArray(input.parts)) {
    throw new TypeError("summary and complete text parts are required");
  }

  const uniqueParts: UsageTextPart[] = [];
  const byName = new Map<string, string>();
  for (const part of input.parts) {
    if (
      part === null ||
      typeof part !== "object" ||
      typeof part.name !== "string" ||
      part.name.length === 0 ||
      typeof part.text !== "string"
    ) {
      throw new TypeError("each complete text part needs a name and text");
    }
    const previous = byName.get(part.name);
    if (previous !== undefined) {
      if (previous !== part.text) {
        throw new TypeError("one part identity cannot have conflicting text");
      }
      continue;
    }
    byName.set(part.name, part.text);
    uniqueParts.push(part);
  }

  const summaryCharacters = codePointLength(input.summary);
  const partCharacters = uniqueParts.map((part) => codePointLength(part.text));
  const prefixRemainders: Set<number>[] = [new Set([0])];
  for (const characters of partCharacters) {
    prefixRemainders.push(
      new Set([
        ...prefixRemainders[prefixRemainders.length - 1]!,
        ...addRemainder(
          prefixRemainders[prefixRemainders.length - 1]!,
          characters % 4,
        ),
      ]),
    );
  }
  const suffixRemainders: Set<number>[] = Array.from(
    { length: partCharacters.length + 1 },
    () => new Set<number>(),
  );
  suffixRemainders[partCharacters.length] = new Set([0]);
  for (let index = partCharacters.length - 1; index >= 0; index -= 1) {
    suffixRemainders[index] = new Set([
      ...suffixRemainders[index + 1]!,
      ...addRemainder(suffixRemainders[index + 1]!, partCharacters[index]! % 4),
    ]);
  }

  const result = uniqueParts.map((part, index) => {
    const reachable = new Set<number>();
    for (const before of prefixRemainders[index]!) {
      for (const after of suffixRemainders[index + 1]!) {
        reachable.add((summaryCharacters + before + after) % 4);
      }
    }

    const ownRemainder = partCharacters[index] % 4;
    const increases = [...reachable].map(
      (remainder) =>
        Math.ceil((remainder + ownRemainder) / 4) -
        Math.ceil(remainder / 4) +
        Math.floor(partCharacters[index] / 4),
    );
    return {
      name: part.name,
      minimumMarginalEstimatedTokens: Math.min(...increases),
      maximumMarginalEstimatedTokens: Math.max(...increases),
    };
  });

  return {
    summaryEstimatedTokens: estimatedTokens(summaryCharacters),
    parts: result,
  };
}

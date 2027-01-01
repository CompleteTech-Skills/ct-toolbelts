import type { FieldMatch, IndexHit } from "./index-search.ts";

export type QueryMatchFieldContrast = {
  firstId: string;
  secondId: string;
  commonMatches: FieldMatch[];
  firstOnlyFields: FieldMatch["field"][];
  secondOnlyFields: FieldMatch["field"][];
  firstOnlyWords: string[];
  secondOnlyWords: string[];
};

function distinctMatches(matches: readonly FieldMatch[]): FieldMatch[] {
  const seen = new Set<string>();
  const result: FieldMatch[] = [];
  for (const match of matches) {
    const key = JSON.stringify([match.field, match.word]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ field: match.field, word: match.word });
  }
  return result;
}

function distinctFields(matches: readonly FieldMatch[]): FieldMatch["field"][] {
  return [...new Set(matches.map((match) => match.field))];
}

function distinctWords(matches: readonly FieldMatch[]): string[] {
  return [...new Set(matches.map((match) => match.word))];
}

/** Compare the matching evidence for two hits on the same supplied page. */
export function contrastQueryMatches(
  hits: readonly IndexHit[],
  firstId: string,
  secondId: string,
): QueryMatchFieldContrast | undefined {
  const first = hits.find((hit) => hit.id === firstId);
  const second = hits.find((hit) => hit.id === secondId);
  if (first === undefined || second === undefined) return undefined;

  const firstMatches = distinctMatches(first.matched);
  const secondMatches = distinctMatches(second.matched);
  const secondKeys = new Set(
    secondMatches.map((match) => JSON.stringify([match.field, match.word])),
  );
  const firstKeys = new Set(
    firstMatches.map((match) => JSON.stringify([match.field, match.word])),
  );
  const commonMatches = firstMatches.filter((match) =>
    secondKeys.has(JSON.stringify([match.field, match.word])),
  );

  const firstWords = new Set(distinctWords(firstMatches));
  const secondWords = new Set(distinctWords(secondMatches));

  return {
    firstId,
    secondId,
    commonMatches,
    firstOnlyFields: distinctFields(firstMatches).filter(
      (field) => !distinctFields(secondMatches).includes(field),
    ),
    secondOnlyFields: distinctFields(secondMatches).filter(
      (field) => !distinctFields(firstMatches).includes(field),
    ),
    firstOnlyWords: [...firstWords].filter((word) => !secondWords.has(word)),
    secondOnlyWords: [...secondWords].filter((word) => !firstWords.has(word)),
  };
}

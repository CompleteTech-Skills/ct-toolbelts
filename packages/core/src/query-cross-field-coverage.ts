import type { FieldMatch, IndexHit } from "./index-search.ts";

export type CrossFieldCoverage = {
  id: string;
  /** Distinct matched words, preserving the first spelling and order in the hit. */
  words: string[];
  /** A minimum, deterministically ordered set of fields covering every word. */
  fields: { field: FieldMatch["field"]; words: string[] }[];
  /** True when one field alone accounts for every distinct matched word. */
  singleField: boolean;
};

const FIELD_ORDER: readonly FieldMatch["field"][] = [
  "name",
  "task",
  "useCase",
  "category",
  "tag",
  "description",
  "kind",
];

/**
 * Find the smallest set of fields that accounts for a hit's distinct matched
 * words. The short result line and search result are not modified.
 */
export function explainCrossFieldCoverage(hit: IndexHit): CrossFieldCoverage {
  if (hit === null || typeof hit !== "object" || Array.isArray(hit)) {
    throw new TypeError("hit must be an object");
  }
  if (!Array.isArray(hit.matched)) {
    throw new TypeError("hit.matched must be an array");
  }

  const words: string[] = [];
  const seenWords = new Set<string>();
  const wordsByField = new Map<FieldMatch["field"], Set<string>>();
  for (const match of hit.matched) {
    if (
      match === null ||
      typeof match !== "object" ||
      typeof match.word !== "string" ||
      !FIELD_ORDER.includes(match.field)
    ) {
      throw new TypeError("hit.matched must contain valid field matches");
    }
    if (!seenWords.has(match.word)) {
      seenWords.add(match.word);
      words.push(match.word);
    }
    let fieldWords = wordsByField.get(match.field);
    if (fieldWords === undefined) {
      fieldWords = new Set<string>();
      wordsByField.set(match.field, fieldWords);
    }
    fieldWords.add(match.word);
  }

  const candidates = FIELD_ORDER.filter((field) => wordsByField.has(field));
  let selected: FieldMatch["field"][] = [];
  for (let size = 1; size <= candidates.length; size++) {
    const combination: FieldMatch["field"][] = [];
    const findCover = (start: number): boolean => {
      if (combination.length === size) {
        const covered = new Set<string>();
        for (const field of combination) {
          for (const word of wordsByField.get(field)!) covered.add(word);
        }
        if (covered.size !== words.length) return false;
        selected = [...combination];
        return true;
      }
      const remaining = size - combination.length;
      for (let index = start; index <= candidates.length - remaining; index++) {
        combination.push(candidates[index]!);
        if (findCover(index + 1)) return true;
        combination.pop();
      }
      return false;
    };
    if (findCover(0)) break;
  }

  return {
    id: hit.id,
    words,
    fields: selected.map((field) => ({
      field,
      words: words.filter((word) => wordsByField.get(field)!.has(word)),
    })),
    singleField: selected.length === 1,
  };
}

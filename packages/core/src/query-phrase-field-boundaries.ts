import type { IndexEntry } from "./index-entry.ts";
import { taskText } from "./index-entry.ts";
import {
  entryDetails,
  hasEffectiveQueryText,
  indexFieldValueMatchesWord,
  searchIndex,
  type FieldMatch,
  type IndexQuery,
} from "./index-search.ts";

export type QueryPhraseFieldValue = {
  value: string;
  matchedWords: string[];
  accountsForEveryMatchedWord: boolean;
};

export type QueryPhraseFieldBoundary = {
  field: "task" | "useCase";
  origin: "stated" | "worked-out";
  matchedWords: string[];
  values: QueryPhraseFieldValue[];
  anySingleValueAccountsForEveryMatchedWord: boolean;
};

export type QueryPhraseFieldBoundaries =
  | { status: "unavailable"; reason: "missing-id" | "not-matched"; id: string }
  | { status: "available"; id: string; fields: QueryPhraseFieldBoundary[] };

function uniqueWords(matches: readonly FieldMatch[]): string[] {
  return [...new Set(matches.map(({ word }) => word))];
}

function fieldBoundary(
  entry: IndexEntry,
  field: "task" | "useCase",
  matchedWords: string[],
): QueryPhraseFieldBoundary | undefined {
  const marked = field === "task" ? entry.tasks : entry.useCases;
  if (marked === undefined) return undefined;
  const candidates =
    field === "task"
      ? (entry.tasks?.value.map(taskText) ?? [])
      : (entry.useCases?.value ?? []);

  const values = candidates.flatMap((value) => {
    const words = matchedWords.filter((word) =>
      indexFieldValueMatchesWord(value, word),
    );
    return words.length === 0
      ? []
      : [
          {
            value,
            matchedWords: words,
            accountsForEveryMatchedWord: words.length === matchedWords.length,
          },
        ];
  });
  if (values.length < 2) return undefined;

  return {
    field,
    origin: marked.origin,
    matchedWords: [...matchedWords],
    values,
    anySingleValueAccountsForEveryMatchedWord: values.some(
      ({ accountsForEveryMatchedWord }) => accountsForEveryMatchedWord,
    ),
  };
}

/** Explain same-field query words split across distinct task/use-case values. */
export function explainQueryPhraseFieldBoundaries(
  entries: readonly IndexEntry[],
  id: string,
  query: IndexQuery,
): QueryPhraseFieldBoundaries {
  const entry = entryDetails(entries, id);
  if (entry === undefined)
    return { status: "unavailable", reason: "missing-id", id };

  const hit = searchIndex([entry], { ...query, limit: 1, offset: 0 }).hits.find(
    (candidate) => candidate.id === id,
  );
  if (hit === undefined)
    return { status: "unavailable", reason: "not-matched", id };

  const textHit = hasEffectiveQueryText(query.text)
    ? searchIndex([entry], {
        text: query.text,
        limit: 1,
        offset: 0,
      }).hits.find((candidate) => candidate.id === id)
    : undefined;

  const fields: QueryPhraseFieldBoundary[] = [];
  for (const field of ["task", "useCase"] as const) {
    const words = uniqueWords(
      textHit?.matched.filter((match) => match.field === field) ?? [],
    );
    if (words.length < 2) continue;
    const boundary = fieldBoundary(entry, field, words);
    if (boundary !== undefined) fields.push(boundary);
  }
  return { status: "available", id, fields };
}

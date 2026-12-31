import type { IndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

/** Maximum UTF-16 code unit length allowed for an index entry useCase label. */
export const MAX_USE_CASE_LENGTH = 120;

/** Maximum number of worked-out useCase labels emitted per entry. */
export const MAX_INFERRED_USE_CASES = 5;

const USE_CASE_PATTERN =
  /\buse\s+(?:this\s+)?(?:skill\s+)?when\s+([^.!?\n]+)/giu;
const NEGATION_BEFORE_PATTERN =
  /\b(?:(?:do|does|should|must|can|will|may|would|could|shall)\s+not|(?:should|must|would|could|shall)n['’]t|shan['’]t|won['’]t|cannot|can’t|can't|don’t|don't|doesn’t|doesn't|never)\s*$/iu;

/**
 * Infer complete use case phrases from a description without clipping overlong
 * matches. Any candidate exceeding MAX_USE_CASE_LENGTH UTF-16 code units is
 * abstained from while later complete candidates continue to be considered.
 */
export function inferUseCasesWithoutCutoff(
  description: string | undefined,
): string[] | undefined {
  if (!description) return undefined;
  const result: string[] = [];
  for (const match of description.matchAll(USE_CASE_PATTERN)) {
    const before = description.slice(0, match.index).trimEnd();
    if (NEGATION_BEFORE_PATTERN.test(before)) continue;
    const value = (match[1] ?? "").trim();
    if (!value || value.length > MAX_USE_CASE_LENGTH) continue;
    if (!result.includes(value)) result.push(value);
    if (result.length === MAX_INFERRED_USE_CASES) break;
  }
  return result.length > 0 ? result : undefined;
}

/**
 * Run inferFields while preventing clipped useCase fragments from being stored.
 * Stated labels survive unchanged, categories and tasks are untouched, and any
 * valid inferred useCase list retains its "worked-out" origin.
 */
export function inferFieldsWithoutUseCaseCutoff(entry: IndexEntry): IndexEntry {
  const result = inferFields(entry);
  if (entry.useCases?.origin === "stated") return result;
  delete result.useCases;
  const value = inferUseCasesWithoutCutoff(entry.description);
  if (value !== undefined) {
    result.useCases = { value, origin: "worked-out" };
  }
  return result;
}

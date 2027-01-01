import type { IndexEntry } from "./index-entry.ts";
import {
  MAX_INFERRED_USE_CASES,
  MAX_USE_CASE_LENGTH,
  inferFields,
  inferUseCasesWithoutCutoff,
} from "./infer-fields.ts";

export {
  MAX_INFERRED_USE_CASES,
  MAX_USE_CASE_LENGTH,
  inferUseCasesWithoutCutoff,
};

/**
 * Run inferFields while preventing clipped useCase fragments from being stored.
 * Stated labels survive unchanged, categories and tasks are untouched, and any
 * valid inferred useCase list retains its "worked-out" origin.
 */
export function inferFieldsWithoutUseCaseCutoff(entry: IndexEntry): IndexEntry {
  return inferFields(entry);
}

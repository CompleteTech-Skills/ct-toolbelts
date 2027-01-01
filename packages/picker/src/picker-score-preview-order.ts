import {
  selectSearchResult,
  type SelectSearchResultOptions,
  type SelectSearchResultOutcome,
} from "./search-result-selection.ts";

export type PickerScorePreviewSelection = Omit<
  SelectSearchResultOptions,
  "requestId" | "previewScore"
> & { requestId: string };

export type PickerScorePreviewOrderOptions = {
  previewScore: SelectSearchResultOptions["previewScore"];
};

export type PickerScorePreviewOrder = {
  select(
    selection: PickerScorePreviewSelection,
  ): Promise<SelectSearchResultOutcome | null>;
  clear(): void;
  current(): SelectSearchResultOutcome | null;
};

/** Keeps a displayed score preview bound to the latest picker selection. */
export function createPickerScorePreviewOrder(
  options: PickerScorePreviewOrderOptions,
): PickerScorePreviewOrder {
  let generation = 0;
  let published: SelectSearchResultOutcome | null = null;

  return {
    async select(selection) {
      const selectedGeneration = ++generation;
      try {
        const outcome = await selectSearchResult({
          ...selection,
          requestId: `${selection.requestId}:${selectedGeneration}`,
          previewScore: options.previewScore,
        });
        if (selectedGeneration !== generation) return null;
        published = outcome;
        return outcome;
      } catch {
        if (selectedGeneration !== generation) return null;
        const failure: SelectSearchResultOutcome = {
          ok: false,
          message: "Could not calculate load score preview.",
        };
        published = failure;
        return failure;
      }
    },
    clear() {
      generation += 1;
      published = null;
    },
    current() {
      return published;
    },
  };
}

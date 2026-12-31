import type { SuggestItem } from "./belt-item-suggestion.ts";

export type SuggestionChoice =
  | { status: "load"; items: SuggestItem[]; canLoadLater: SuggestItem[] }
  | { status: "cancelled" }
  | { status: "needs-choice" };

export type SingleItemLoadProposal = {
  type: "load";
  items: SuggestItem[];
};

export type LaterSelection =
  | { status: "fresh-selection-required"; remaining: [] }
  | { status: "unavailable"; remaining: SuggestItem[] }
  | { status: "ready"; remaining: SuggestItem[]; proposal: null }
  | {
      status: "ready";
      remaining: SuggestItem[];
      proposal: SingleItemLoadProposal;
    };

/** Rebuild the later-item choice from a prior choice and current session membership. */
export function selectOmittedBeltItem(o: {
  choice: SuggestionChoice;
  originalBeltRevision: string;
  currentBeltRevision: string;
  currentMembership: readonly string[];
  selectedId?: string;
}): LaterSelection {
  if (o.originalBeltRevision !== o.currentBeltRevision) {
    return { status: "fresh-selection-required", remaining: [] };
  }

  if (o.choice.status !== "load") {
    return { status: "unavailable", remaining: [] };
  }

  const loaded = new Set(o.currentMembership);
  const remaining = o.choice.canLoadLater.filter(
    (item) => !loaded.has(item.id),
  );
  if (o.selectedId === undefined) {
    return { status: "ready", remaining, proposal: null };
  }

  const selected = remaining.find((item) => item.id === o.selectedId);
  if (!selected) return { status: "unavailable", remaining };
  return {
    status: "ready",
    remaining,
    proposal: { type: "load", items: [selected] },
  };
}

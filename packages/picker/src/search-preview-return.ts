import type { ActionValues } from "./picker-view.ts";
import { readPicks, type SearchState } from "./search-view.ts";
import type { SearchSelectionSnapshot } from "./search-result-selection.ts";

type PickIdentity = {
  id: string;
  identity: string;
};

/** Local picker state used to restore item checks after a score preview. */
export type SearchPreviewReturnState = {
  text: string;
  picks: readonly PickIdentity[];
};

function resultIdentity(row: SearchSelectionSnapshot["rows"][number]): string {
  return JSON.stringify([
    row.id,
    row.kind,
    row.name,
    row.provider,
    row.sources,
  ]);
}

function currentIdentities(
  snapshot: SearchSelectionSnapshot,
): Map<string, string> {
  return new Map(snapshot.rows.map((row) => [row.id, resultIdentity(row)]));
}

function reconcile(
  state: SearchPreviewReturnState,
  snapshot: SearchSelectionSnapshot,
): SearchPreviewReturnState {
  if (state.text !== snapshot.text) {
    return { text: snapshot.text, picks: [] };
  }
  const identities = currentIdentities(snapshot);
  return {
    text: snapshot.text,
    picks: state.picks.filter(
      (pick) => identities.get(pick.id) === pick.identity,
    ),
  };
}

export function startSearchPreviewReturn(
  snapshot: SearchSelectionSnapshot,
): SearchPreviewReturnState {
  return { text: snapshot.text, picks: [] };
}

/** Capture a submitted item selection; View belt and cancellation keep it. */
export function updateSearchPreviewReturn(
  previous: SearchPreviewReturnState,
  snapshot: SearchSelectionSnapshot,
  values: ActionValues,
): SearchPreviewReturnState {
  const reconciled = reconcile(previous, snapshot);
  const actions = values.action;
  if (
    !Array.isArray(actions) ||
    actions.length !== 1 ||
    actions[0] !== "pick-items"
  ) {
    return reconciled;
  }

  const raw = values.item;
  if (!Array.isArray(raw)) return { text: snapshot.text, picks: [] };
  if (raw.length === 0) return { text: snapshot.text, picks: [] };
  const selection = readPicks(values, snapshot.rows);
  if (!selection.ok) return reconciled;
  const identities = currentIdentities(snapshot);
  return {
    text: snapshot.text,
    picks: selection.ids.map((id) => ({ id, identity: identities.get(id)! })),
  };
}

export function returnToSearchResults(
  snapshot: SearchSelectionSnapshot,
  previous: SearchPreviewReturnState,
): SearchState {
  const reconciled = reconcile(previous, snapshot);
  if (
    snapshot.state.state !== "results" &&
    snapshot.state.state !== "offline"
  ) {
    return snapshot.state;
  }
  return {
    ...snapshot.state,
    selectedIds: reconciled.picks.map((pick) => pick.id),
  };
}

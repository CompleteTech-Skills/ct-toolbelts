import type {
  PartialBeltCompletion,
  SingleItemLoad,
} from "../../../core/src/partial-belt-completion.ts";
import type { DraftItem } from "../../../core/src/belt-draft.ts";
import type { CombinedSearchResults } from "../../../core/src/combined-search-results.ts";
import type { ItemRef } from "../../../core/src/session-events.ts";
import { createScreen, type ScreenEvent, type ScreenView } from "./screen.ts";

const PREVIOUS_NEED = "previous-need";
const NEXT_NEED = "next-need";
const ADD_SELECTED = "add-selected";
const REMOVE_ADDED = "remove-added";
const FINISH = "finish";
const CANCEL = "cancel";
const CANDIDATE_PREFIX = "candidate:";
const ADDED_PREFIX = "added:";

type Candidate = CombinedSearchResults["results"][number];
export type PiPartialBeltBuilderResult =
  | { status: "finished"; added: { ref: ItemRef; item: DraftItem["item"] }[] }
  | { status: "cancelled"; added: { ref: ItemRef; item: DraftItem["item"] }[] };

export type PiPartialBeltBuilderOptions = {
  completion: PartialBeltCompletion;
  searchResultsForNeed(need: string): CombinedSearchResults;
  resolveDraftItem(candidate: Candidate, need: string): DraftItem;
  load(candidate: Candidate, need: string): SingleItemLoad;
  onFinish(result: PiPartialBeltBuilderResult): void;
};

export type PiPartialBeltBuilder = {
  screen: ReturnType<typeof createScreen>;
  view(): {
    need: string | null;
    needs: string[];
    missing: string[];
    candidates: Candidate[];
    added: { ref: ItemRef; item: DraftItem["item"] }[];
    notices: string[];
  };
  switchNeed(delta: -1 | 1): void;
  add(resultId: string): Promise<void>;
  remove(ref: ItemRef): boolean;
  finish(): void;
  cancel(): void;
};

function refKey(ref: ItemRef): string {
  return JSON.stringify([ref.kind, ref.id]);
}

function itemLabel(item: DraftItem["item"]): string {
  return item.kind === "skill"
    ? item.name
    : `${item.server}: ${item.tools.map((tool) => tool.name).join(", ")}`;
}

export function createPiPartialBeltBuilder(
  options: PiPartialBeltBuilderOptions,
): PiPartialBeltBuilder {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  const initial = options.completion.missing();
  const allNeeds = [
    ...new Set([...initial, ...(options.completion.offer?.missing ?? [])]),
  ];
  let needIndex = Math.max(
    0,
    allNeeds.findIndex((need) => initial.includes(need)),
  );
  let notice = "";
  let ended = false;
  let finishing = false;
  let cancelRequested = false;
  const pendingAdds = new Set<Promise<void>>();

  function viewState() {
    const need = allNeeds[needIndex];
    const candidates =
      need === undefined ? [] : options.searchResultsForNeed(need).results;
    const added = options.completion.added();
    const missing = options.completion.missing();
    return {
      need: allNeeds[needIndex] ?? null,
      needs: [...allNeeds],
      missing,
      candidates: [...candidates],
      added,
      notices: [
        ...(options.completion.offer === null
          ? []
          : [options.completion.offer.text]),
        `Need ${allNeeds.length === 0 ? 0 : needIndex + 1}/${allNeeds.length}: ${allNeeds[needIndex] ?? "none"}`,
        `Still uncovered: ${missing.length ? missing.join(", ") : "none"}`,
        ...(notice ? [notice] : []),
      ],
    };
  }

  function screenView(): ScreenView {
    const state = viewState();
    return {
      title: "Complete partial belt",
      query: "",
      notices: state.notices,
      rows: [
        ...state.candidates.map((candidate) => ({
          id: `${CANDIDATE_PREFIX}${candidate.id}`,
          text: candidate.name,
          detail: `candidate ${candidate.id}`,
          selected: false,
        })),
        ...state.added.map(({ ref, item }) => ({
          id: `${ADDED_PREFIX}${refKey(ref)}`,
          text: `Added: ${itemLabel(item)}`,
          detail: `${ref.kind}:${ref.id}`,
          selected: false,
        })),
      ],
      actions: [
        {
          id: PREVIOUS_NEED,
          label: "Previous need",
          enabled: !finishing && allNeeds.length > 1,
          confirm: false,
        },
        {
          id: NEXT_NEED,
          label: "Next need",
          enabled: !finishing && allNeeds.length > 1,
          confirm: false,
        },
        {
          id: ADD_SELECTED,
          label: "Add selected",
          enabled:
            !finishing && state.need !== null && state.candidates.length > 0,
          confirm: false,
        },
        {
          id: REMOVE_ADDED,
          label: "Remove added",
          enabled: !finishing && state.added.length > 0,
          confirm: false,
        },
        { id: FINISH, label: "Finish", enabled: !finishing, confirm: false },
        { id: CANCEL, label: "Cancel", enabled: !finishing, confirm: false },
      ],
    };
  }

  let screen: ReturnType<typeof createScreen>;
  function refresh(): void {
    screen.update(screenView());
  }

  function requireActive(): void {
    if (ended || finishing)
      throw new Error("Partial belt builder is already finishing");
  }

  function switchNeed(delta: -1 | 1): void {
    requireActive();
    if (allNeeds.length > 0) {
      needIndex = (needIndex + delta + allNeeds.length) % allNeeds.length;
    }
    notice = "";
    refresh();
  }

  async function performAdd(resultId: string): Promise<void> {
    requireActive();
    const need = allNeeds[needIndex];
    if (need === undefined) return;
    const searchResults = options.searchResultsForNeed(need);
    const candidate = searchResults.results.find(
      (entry) => entry.id === resultId,
    );
    if (candidate === undefined)
      throw new RangeError(`Candidate not found: ${resultId}`);
    const result = await options.completion.addSelected({
      need,
      resultId,
      draftItem: options.resolveDraftItem(candidate, need),
      load: options.load(candidate, need),
      searchResults,
    });
    notice =
      result.status === "waiting" || result.status === "refused"
        ? `${candidate.name} remains uncovered: ${result.message}`
        : result.status === "already-there"
          ? `${candidate.name} was already added.`
          : `${candidate.name} added for ${need}.`;
    refresh();
  }

  function add(resultId: string): Promise<void> {
    requireActive();
    const pending = performAdd(resultId);
    pendingAdds.add(pending);
    void pending
      .finally(() => {
        pendingAdds.delete(pending);
        if (finishing && pendingAdds.size === 0) {
          if (cancelRequested) completeCancel();
          else completeFinish();
        }
      })
      .catch(() => {});
    return pending;
  }

  function completeFinish(): void {
    if (ended) return;
    ended = true;
    options.onFinish({ status: "finished", added: options.completion.added() });
  }

  function completeCancel(): void {
    if (ended) return;
    ended = true;
    options.onFinish({
      status: "cancelled",
      added: options.completion.added(),
    });
  }

  function remove(ref: ItemRef): boolean {
    requireActive();
    const removed = options.completion.remove(ref);
    notice = removed
      ? `Removed ${ref.kind}:${ref.id}; needs were recomputed.`
      : "That addition is no longer present.";
    refresh();
    return removed;
  }

  function finish(): void {
    requireActive();
    if (pendingAdds.size > 0) {
      finishing = true;
      refresh();
      return;
    }
    completeFinish();
  }

  function cancel(): void {
    requireActive();
    if (pendingAdds.size > 0) {
      finishing = true;
      cancelRequested = true;
      refresh();
      return;
    }
    completeCancel();
  }

  screen = createScreen(screenView(), (event: ScreenEvent) => {
    if (event.type === "close") {
      if (ended || finishing) return;
      cancel();
      return;
    }
    if (event.type !== "action") return;
    if (event.actionId === PREVIOUS_NEED) switchNeed(-1);
    else if (event.actionId === NEXT_NEED) switchNeed(1);
    else if (
      event.actionId === ADD_SELECTED &&
      event.rowId?.startsWith(CANDIDATE_PREFIX)
    ) {
      const candidateId = event.rowId.slice(CANDIDATE_PREFIX.length);
      const need = allNeeds[needIndex];
      const candidate =
        need === undefined
          ? undefined
          : options
              .searchResultsForNeed(need)
              .results.find((entry) => entry.id === candidateId);
      void add(candidateId).catch((error: unknown) => {
        notice = `${candidate?.name ?? candidateId} could not be added: ${error instanceof Error ? error.message : String(error)}`;
        refresh();
      });
    } else if (
      event.actionId === REMOVE_ADDED &&
      event.rowId?.startsWith(ADDED_PREFIX)
    ) {
      const key = event.rowId.slice(ADDED_PREFIX.length);
      const entry = options.completion
        .added()
        .find((candidate) => refKey(candidate.ref) === key);
      if (entry !== undefined) remove(entry.ref);
    } else if (event.actionId === FINISH) finish();
    else if (event.actionId === CANCEL) cancel();
  });

  return { screen, view: viewState, switchNeed, add, remove, finish, cancel };
}

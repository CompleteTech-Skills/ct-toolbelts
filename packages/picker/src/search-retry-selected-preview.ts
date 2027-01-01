import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import { combineSearchResults } from "../../core/src/combined-search-results.ts";
import {
  searchAllSources,
  type SearchSource,
} from "../../core/src/parallel-search.ts";
import type { StartTimer } from "../../core/src/parallel-search.ts";
import {
  buildSearchSelection,
  selectSearchResult,
  type ResolveSelectionResult,
  type ScorePreviewRequest,
  type ScorePreviewResult,
  type SearchSelectionSnapshot,
  type SelectionItemTarget,
} from "./search-result-selection.ts";
import {
  createSkippedSourceRetryPage,
  type SkippedSourceRetryPageController,
} from "./skipped-source-retry-page.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { searchView } from "./search-view.ts";

export type SearchRetrySelectedPreviewOptions = {
  sources: readonly SearchSource<{ text: string }, SourceListing>[];
  timeLimitMs: number;
  resolveItems(
    target: SelectionItemTarget,
  ): ResolveSelectionResult | Promise<ResolveSelectionResult>;
  previewScore(
    request: ScorePreviewRequest,
  ): ScorePreviewResult | Promise<ScorePreviewResult>;
  requestId?: () => string;
  now?: () => number;
  startTimer?: StartTimer;
};

export type SearchRetrySelectedPreview = {
  page(): Promise<string>;
  currentView(): PickerView;
  currentSnapshot(): SearchSelectionSnapshot | null;
  actions: Readonly<
    Record<
      string,
      (
        values: ActionValues,
      ) => Promise<{ title: string; main: string; announcement: string | null }>
    >
  >;
};

const BACK = "retry-preview-back";

function combineView(
  base: PickerView,
  nodes: ViewNode[],
  note: string | null,
): PickerView {
  return {
    title: base.title,
    body: [
      ...(note ? [el("p", { role: "status" }, note)] : []),
      ...base.body,
      ...nodes,
    ],
    announcement: note ?? base.announcement,
  };
}

/** Offline injectable search/retry loop that returns to the exact selection preview. */
export function createSearchRetrySelectedPreview(
  options: SearchRetrySelectedPreviewOptions,
): SearchRetrySelectedPreview {
  let snapshot: SearchSelectionSnapshot | null = null;
  let retryPage: SkippedSourceRetryPageController<
    { text: string },
    SourceListing
  > | null = null;
  let preview: PickerView | null = null;
  let selectedIds: string[] = [];
  let note: string | null = null;
  let sequence = 0;

  const retryForms = (): ViewNode[] => {
    if (!retryPage) return [];
    const state = retryPage.state();
    return state.outcome.skipped.map((entry) =>
      actionForm(
        "retry-source",
        {
          query: state.query,
          page: String(state.page),
          generation: String(state.generation),
          source: entry.source,
        },
        el(
          "button",
          { type: "submit" },
          `Retry ${entry.source}: ${entry.reason}`,
        ),
      ),
    );
  };
  const currentView = (): PickerView =>
    preview && snapshot
      ? combineView(
          preview,
          [
            ...retryForms(),
            actionForm(
              BACK,
              {},
              el("button", { type: "submit" }, "Back to search results"),
            ),
          ],
          note,
        )
      : snapshot
        ? combineView(
            searchView(
              snapshot.state.state === "results" ||
                snapshot.state.state === "offline"
                ? { ...snapshot.state, selectedIds }
                : snapshot.state,
            ),
            retryForms(),
            note,
          )
        : {
            title: "Search",
            body: [
              el("p", {}, "Enter a search term to find skills and tools."),
            ],
            announcement: null,
          };
  const response = (view: PickerView) => renderUpdate(view);

  const search = async (values: ActionValues) => {
    const text = values.text?.length === 1 ? values.text[0] : undefined;
    if (typeof text !== "string" || text.trim() === "" || text.length > 200) {
      note = "Enter a search term of 1 to 200 characters.";
      return response(currentView());
    }
    preview = null;
    selectedIds = [];
    note = null;
    const outcome = await searchAllSources(
      options.sources,
      { text },
      { timeLimitMs: options.timeLimitMs },
    );
    snapshot = buildSearchSelection({
      text,
      combined: combineSearchResults(outcome),
      respondingSources: outcome.found.length,
    });
    retryPage = createSkippedSourceRetryPage(
      {
        query: text,
        page: 1,
        input: { text },
        sources: options.sources,
        outcome,
        timeLimitMs: options.timeLimitMs,
      },
      {
        ...(options.now ? { now: options.now } : {}),
        ...(options.startTimer ? { startTimer: options.startTimer } : {}),
      },
    );
    return response(currentView());
  };

  const choose = async (values: ActionValues) => {
    if (!snapshot) {
      note = "Search before choosing results.";
      return response(currentView());
    }
    const outcome = await selectSearchResult({
      requestId: options.requestId?.() ?? `retry-preview-${++sequence}`,
      values,
      snapshot,
      resolveItems: options.resolveItems,
      previewScore: options.previewScore,
    });
    if (!outcome.ok) {
      note = outcome.message;
      return response(currentView());
    }
    selectedIds =
      outcome.target.kind === "items" ? [...outcome.target.ids] : [];
    if (
      snapshot.state.state === "results" ||
      snapshot.state.state === "offline"
    ) {
      snapshot = { ...snapshot, state: { ...snapshot.state, selectedIds } };
    }
    preview = outcome.view;
    note = null;
    return response(currentView());
  };

  const actions = {
    search,
    "pick-items": choose,
    "retry-source": async (values: ActionValues) => {
      if (!retryPage || !snapshot) {
        note = "Search before retrying a source.";
        return response(currentView());
      }
      const oldSnapshot = snapshot;
      const result = await retryPage.handleAction(values);
      if (result.status !== "applied") {
        note = result.reason;
        return response(currentView());
      }
      const state = result.state;
      snapshot = buildSearchSelection({
        text: state.query,
        combined: combineSearchResults(state.outcome),
        respondingSources: state.outcome.found.length,
      });
      if (
        snapshot.state.state === "results" ||
        snapshot.state.state === "offline"
      ) {
        snapshot = { ...snapshot, state: { ...snapshot.state, selectedIds } };
      }
      if (preview && selectedIds.length) {
        const oldById = new Map(oldSnapshot.rows.map((row) => [row.id, row]));
        const remapped = selectedIds.map((id) => {
          if (snapshot?.skillsById.has(id)) return { previousId: id, id };
          const previous = oldSnapshot.skillsById.get(id);
          if (!previous || !snapshot) return null;
          const candidates = [...snapshot.skillsById.entries()].filter(
            ([, listing]) =>
              listing.name === previous.name &&
              listing.origin?.repo === previous.origin?.repo &&
              listing.origin?.path === previous.origin?.path &&
              previous.origin?.path !== undefined,
          );
          return candidates.length === 1
            ? { previousId: id, id: candidates[0]![0] }
            : null;
        });
        const disappeared = remapped.flatMap((entry, index) =>
          entry ? [] : [selectedIds[index]!],
        );
        if (disappeared.length) {
          preview = null;
          note = `A selected item is no longer available: ${disappeared.join(", ")}. Review the updated results and choose again.`;
          selectedIds = [];
          if (
            snapshot.state.state === "results" ||
            snapshot.state.state === "offline"
          ) {
            snapshot = {
              ...snapshot,
              state: { ...snapshot.state, selectedIds: [] },
            };
          }
        } else {
          const exactPicks = remapped.filter((entry) => entry !== null);
          selectedIds = exactPicks.map((entry) => entry.id);
          if (
            snapshot.state.state === "results" ||
            snapshot.state.state === "offline"
          ) {
            snapshot = {
              ...snapshot,
              state: { ...snapshot.state, selectedIds },
            };
          }
          const gains = exactPicks.flatMap(({ previousId, id }) => {
            const before = oldById.get(previousId);
            const after = snapshot?.rows.find((row) => row.id === id);
            const added =
              after?.sources.filter(
                (source) => !before?.sources.includes(source),
              ) ?? [];
            return added.length
              ? [
                  `${after?.name}: gained source information from ${added.join(", ")}`,
                ]
              : [];
          });
          if (gains.length > 0) {
            const rebuilt = await selectSearchResult({
              requestId: options.requestId?.() ?? `retry-preview-${++sequence}`,
              values: { action: ["pick-items"], item: selectedIds },
              snapshot,
              resolveItems: options.resolveItems,
              previewScore: options.previewScore,
            });
            if (!rebuilt.ok) {
              preview = null;
              note = `Review the updated selection again: ${rebuilt.message}`;
            } else {
              preview = rebuilt.view;
              note = gains.join("; ");
            }
          } else note = state.notice;
        }
      } else note = state.notice;
      return response(currentView());
    },
    [BACK]: async () => {
      preview = null;
      note = null;
      return response(currentView());
    },
  };
  return {
    page: async () => renderPage(currentView()),
    currentView,
    currentSnapshot: () => snapshot,
    actions,
  };
}

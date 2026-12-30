import type { LoadScore } from "../../core/src/load-score.ts";
import {
  handleUnload,
  loadedItemsView,
  type LoadedSnapshot,
  type UnloadDeps,
} from "./loaded-items.ts";
import {
  createWarningConfirmationReview,
  type WarningReviewInput,
} from "./warning-confirmation-review.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type WarningUnloadActionLoopInput = {
  readonly proposal: WarningReviewInput["proposal"];
  readonly options: WarningReviewInput["options"];
  readonly deps: UnloadDeps;
  /** Recalculate the full proposal against the latest loaded and retained snapshot. */
  readonly scoreProposal: (
    snapshot: LoadedSnapshot,
    proposal: WarningReviewInput["proposal"],
  ) => LoadScore;
};

export type WarningUnloadActionLoop = {
  readonly view: PickerView;
  handle(values: ActionValues): Promise<PickerView>;
};

function composeView(
  input: WarningUnloadActionLoopInput,
  snapshot: LoadedSnapshot,
  revision: number,
  notice?: string,
): PickerView {
  const proposalInput: WarningReviewInput = {
    proposal: {
      ...input.proposal,
      proposalId: `${input.proposal.proposalId}:unload-review-${revision}`,
    },
    score: input.scoreProposal(snapshot, input.proposal),
    options: input.options,
  };
  const review = createWarningConfirmationReview(proposalInput, notice);
  const currentScore = el(
    "p",
    {},
    el("strong", {}, `Current score: ${snapshot.warning.score}`),
  );
  const proposalAddsItems = input.proposal.items.some(
    (item) => !snapshot.loaded.some((loaded) => loaded.id === item.id),
  );
  const scoreDetails: ViewNode[] = [currentScore];
  if (proposalAddsItems) {
    scoreDetails.push(
      el("p", {}, el("strong", {}, `Proposed score: ${review.warning.score}`)),
    );
  }
  const loadedView = loadedItemsView(
    snapshot,
    undefined,
    input.deps.newSession,
  );
  return {
    title: "Load score review",
    body: [
      el("section", {}, ...scoreDetails),
      ...review.view.body,
      ...loadedView.body,
    ],
    announcement: [review.view.announcement, loadedView.announcement]
      .filter((part): part is string => part !== null)
      .join(" "),
  };
}

/** Connects a score review to loaded item unloads and fresh snapshot scoring. */
export async function createWarningUnloadActionLoop(
  input: WarningUnloadActionLoopInput,
): Promise<WarningUnloadActionLoop> {
  let revision = 0;
  const current = await input.deps.read();
  let view = composeView(input, current, revision);

  return {
    get view() {
      return view;
    },
    async handle(values: ActionValues): Promise<PickerView> {
      let refreshed: LoadedSnapshot | undefined;
      let refreshFailed = false;
      const deps: UnloadDeps = {
        ...input.deps,
        async read() {
          try {
            const snapshot = await input.deps.read();
            refreshed = snapshot;
            return snapshot;
          } catch (error) {
            refreshFailed = true;
            throw error;
          }
        },
      };
      let unloadView: PickerView;
      try {
        unloadView = await handleUnload(values, deps);
      } catch {
        return view;
      }
      if (refreshFailed || refreshed === undefined) {
        view = unloadView;
        return view;
      }
      revision += 1;
      view = composeView(
        input,
        refreshed,
        revision,
        unloadView.announcement ?? undefined,
      );
      return view;
    },
  };
}

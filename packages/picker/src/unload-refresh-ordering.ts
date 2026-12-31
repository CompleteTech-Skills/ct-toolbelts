import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
  type UnloadDeps,
} from "./loaded-items.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export { REFRESH_LOADED_ITEMS_ACTION } from "./loaded-items.ts";

export type UnloadRefreshCoordinator = {
  handle(values: ActionValues): Promise<PickerView>;
};

/** Keeps asynchronous updates ordered within one open picker view. */
export function createUnloadRefreshCoordinator(
  deps: UnloadDeps,
  initialView: PickerView,
  publish?: (view: PickerView) => void,
): UnloadRefreshCoordinator {
  let generation = 0;
  let currentView = initialView;
  let mutations = Promise.resolve();
  let pendingMutations = 0;
  const pendingOutcomes: string[] = [];
  let committedMutationView: PickerView | null = null;
  let latestRequestSettled = Promise.resolve();
  let settledGeneration = 0;

  function withPendingOutcomes(view: PickerView): PickerView {
    if (pendingOutcomes.length === 0) return view;
    return {
      ...view,
      announcement: [...pendingOutcomes, view.announcement]
        .filter(Boolean)
        .join(" "),
    };
  }

  return {
    async handle(values) {
      const request = ++generation;
      let settleRequest!: () => void;
      latestRequestSettled = new Promise<void>((resolve) => {
        settleRequest = resolve;
      });
      try {
        const rawActions = Object.hasOwn(values, "action")
          ? values.action
          : undefined;
        const isRefresh =
          Array.isArray(rawActions) &&
          rawActions.length === 1 &&
          rawActions[0] === REFRESH_LOADED_ITEMS_ACTION;
        let nextView: PickerView;
        if (isRefresh) {
          if (pendingMutations > 0) {
            const pending = mutations;
            await pending;
          }
          nextView = await handleUnload(values, deps);
        } else {
          const operation =
            pendingMutations === 0
              ? handleUnload(values, deps)
              : mutations.then(() => handleUnload(values, deps));
          pendingMutations += 1;
          const completed = operation.then(
            () => undefined,
            () => undefined,
          );
          mutations = completed.then(() => {
            pendingMutations -= 1;
          });
          const { outcome, ...view } = await operation;
          nextView = withPendingOutcomes(view);
          pendingOutcomes.push(outcome);
          committedMutationView = nextView;
        }
        if (request === generation) {
          if (isRefresh) nextView = withPendingOutcomes(nextView);
          pendingOutcomes.length = 0;
          committedMutationView = null;
          currentView = nextView;
          publish?.(nextView);
        }
      } catch (error) {
        if (request === generation) {
          if (committedMutationView !== null) {
            currentView = committedMutationView;
            publish?.(currentView);
            pendingOutcomes.length = 0;
            committedMutationView = null;
          }
          throw error;
        }
      } finally {
        if (request === generation) settledGeneration = request;
        settleRequest();
      }
      while (settledGeneration < generation) {
        const latest = latestRequestSettled;
        await latest;
      }
      return currentView;
    },
  };
}

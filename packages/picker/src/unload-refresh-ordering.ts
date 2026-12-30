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
  let mutationAnnouncement: string | null = null;
  let committedMutationView: PickerView | null = null;
  let latestRequestSettled = Promise.resolve();
  let settledGeneration = 0;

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
          nextView = await operation;
          if (nextView.announcement !== null) {
            mutationAnnouncement =
              mutationAnnouncement === null
                ? nextView.announcement
                : `${mutationAnnouncement} ${nextView.announcement}`;
          }
          nextView = { ...nextView, announcement: mutationAnnouncement };
          committedMutationView = nextView;
        }
        if (request === generation) {
          if (isRefresh && mutationAnnouncement !== null) {
            const announcement = nextView.announcement;
            nextView = {
              ...nextView,
              announcement:
                announcement === null
                  ? mutationAnnouncement
                  : `${mutationAnnouncement} ${announcement}`,
            };
            mutationAnnouncement = null;
          } else if (!isRefresh) {
            // The unload view already carries this announcement. Keep it only
            // when a newer request superseded that view and needs the message.
            mutationAnnouncement = null;
            committedMutationView = null;
          }
          currentView = nextView;
          publish?.(nextView);
        }
      } catch (error) {
        if (request === generation) {
          if (mutationAnnouncement !== null && committedMutationView !== null) {
            currentView = committedMutationView;
            publish?.(currentView);
            mutationAnnouncement = null;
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

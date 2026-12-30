import { handleUnload, type UnloadDeps } from "./loaded-items.ts";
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

  return {
    async handle(values) {
      const request = ++generation;
      try {
        const nextView = await handleUnload(values, deps);
        if (request === generation) {
          currentView = nextView;
          publish?.(nextView);
        }
      } catch (error) {
        if (request === generation) {
          throw error;
        }
      }
      return currentView;
    },
  };
}

import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
  type LoadedSnapshot,
  type UnloadDeps,
} from "../../../picker/src/loaded-items.ts";
import {
  createLoadedItemsScreen,
  type LoadedItemsScreen,
  type LoadedItemsScreenIntent,
} from "./loaded-items-screen.ts";

export type PiUnloadRefreshController = LoadedItemsScreen & {
  handleInput(data: string): Promise<void>;
};

export function createPiUnloadRefreshController(
  initialSnapshot: LoadedSnapshot,
  deps: UnloadDeps,
): PiUnloadRefreshController {
  let screen: LoadedItemsScreen;
  let operation: Promise<void> | null = null;
  let latestSnapshot: LoadedSnapshot | null = null;
  let successfulReads = 0;
  let unloadCalls = 0;
  let unloadConfirmed = false;
  let recoveryOnly = false;

  async function run(intent: LoadedItemsScreenIntent): Promise<void> {
    if (intent.type === "close") return;

    latestSnapshot = null;
    successfulReads = 0;
    unloadCalls = 0;
    unloadConfirmed = false;
    const observedDeps: UnloadDeps = {
      ...deps,
      async read() {
        const snapshot = await deps.read();
        latestSnapshot = snapshot;
        successfulReads += 1;
        return snapshot;
      },
      async unload(id) {
        unloadCalls += 1;
        const result = await deps.unload(id);
        unloadConfirmed = result.ok;
        return result;
      },
    };

    try {
      const result = await handleUnload(
        intent.type === "refresh"
          ? { action: [REFRESH_LOADED_ITEMS_ACTION] }
          : { item: [intent.id] },
        observedDeps,
      );
      const refreshed =
        intent.type === "refresh" ? successfulReads >= 1 : successfulReads >= 2;
      if (refreshed && latestSnapshot !== null) {
        recoveryOnly = false;
        screen.refresh(latestSnapshot, result.announcement ?? undefined, false);
      } else if (
        intent.type === "unload" &&
        (!unloadConfirmed || unloadCalls === 0) &&
        latestSnapshot !== null
      ) {
        screen.refresh(
          latestSnapshot,
          result.announcement ?? undefined,
          recoveryOnly,
        );
      } else if (
        intent.type === "unload" &&
        unloadConfirmed &&
        successfulReads >= 1
      ) {
        recoveryOnly = true;
        const previous = screen.snapshot();
        screen.refresh(
          {
            ...previous,
            loaded: previous.loaded.filter((row) => row.id !== intent.id),
          },
          result.announcement ??
            "Updated size and score data are unavailable. Refresh to read the current state.",
          true,
        );
      }
    } catch {
      if (intent.type === "unload" && unloadConfirmed && successfulReads >= 1) {
        recoveryOnly = true;
        const previous = screen.snapshot();
        screen.refresh(
          {
            ...previous,
            loaded: previous.loaded.filter((row) => row.id !== intent.id),
          },
          "Updated size and score data are unavailable. Refresh to read the current state.",
          true,
        );
      }
    }
  }

  screen = createLoadedItemsScreen(initialSnapshot, (intent) => {
    if (operation !== null) return;
    if (recoveryOnly && intent.type === "unload") return;
    operation = run(intent).finally(() => {
      operation = null;
    });
  });

  return {
    render: (width) => screen.render(width),
    snapshot: () => screen.snapshot(),
    refresh: (snapshot, notice) => {
      recoveryOnly = false;
      screen.refresh(snapshot, notice, false);
    },
    async handleInput(data) {
      screen.handleInput(data);
      await operation;
    },
  };
}

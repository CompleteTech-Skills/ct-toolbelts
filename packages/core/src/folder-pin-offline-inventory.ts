import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";

export type OfflineFolderPinResult =
  | { status: "available"; folder: CachedSkillFolder }
  | { status: "missing" }
  | { status: "error"; error: unknown };

export type OfflineFolderPinInventoryOptions = {
  cacheRoot: string;
  pins: readonly SkillFolderIdentity[];
};

function cloneResult(result: OfflineFolderPinResult): OfflineFolderPinResult {
  if (result.status === "available") {
    return {
      status: "available",
      folder: {
        path: result.folder.path,
        files: [...result.folder.files],
        identity: {
          repository: result.folder.identity.repository,
          folder: result.folder.identity.folder,
          commit: result.folder.identity.commit,
        },
      },
    };
  }
  if (result.status === "missing") {
    return { status: "missing" };
  }
  return { status: "error", error: result.error };
}

/** Reopen exact pins from the local cache without reading or fetching snapshots. */
export async function inventoryOfflineFolderPins(
  options: OfflineFolderPinInventoryOptions,
): Promise<OfflineFolderPinResult[]> {
  const cacheRoot = options.cacheRoot;
  const pins = options.pins.map((pin): SkillFolderIdentity => ({
    repository: pin.repository,
    folder: pin.folder,
    commit: pin.commit,
  }));
  const missing = new Error("No offline snapshot reader is available");
  const work = new Map<string, Promise<OfflineFolderPinResult>>();

  return Promise.all(
    pins.map((pin) => {
      const key = JSON.stringify([pin.repository, pin.folder, pin.commit]);
      let shared = work.get(key);
      if (!shared) {
        shared = cacheSkillFolder({
          ...pin,
          cacheRoot,
          readSnapshot: async () => {
            throw missing;
          },
        }).then(
          (folder): OfflineFolderPinResult => ({ status: "available", folder }),
          (error): OfflineFolderPinResult =>
            error === missing
              ? { status: "missing" }
              : { status: "error", error },
        );
        work.set(key, shared);
      }
      return shared.then(cloneResult);
    }),
  );
}

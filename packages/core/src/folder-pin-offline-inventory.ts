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

/** Reopen exact pins from the local cache without reading or fetching snapshots. */
export async function inventoryOfflineFolderPins(
  options: OfflineFolderPinInventoryOptions,
): Promise<OfflineFolderPinResult[]> {
  const missing = new Error("No offline snapshot reader is available");
  const work = new Map<string, Promise<OfflineFolderPinResult>>();

  const results = await Promise.all(
    options.pins.map((pin) => {
      const key = JSON.stringify([pin.repository, pin.folder, pin.commit]);
      let result = work.get(key);
      if (!result) {
        result = cacheSkillFolder({
          ...pin,
          cacheRoot: options.cacheRoot,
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
        work.set(key, result);
      }
      return result;
    }),
  );
  return results;
}

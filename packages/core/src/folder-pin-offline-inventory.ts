import {
  cacheSkillFolder,
  canonicalRepository,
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
  /** Optional read-only observer called once per underlying cache open attempt. */
  onCacheOpen?: (identity: SkillFolderIdentity) => void;
};

function workKey(pin: SkillFolderIdentity): string {
  if (
    typeof pin.commit !== "string" ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(pin.commit)
  ) {
    return JSON.stringify(["raw", pin.repository, pin.folder, pin.commit]);
  }
  try {
    return JSON.stringify([
      "canonical",
      canonicalRepository(pin.repository),
      pin.folder,
      pin.commit.toLowerCase(),
    ]);
  } catch {
    return JSON.stringify(["raw", pin.repository, pin.folder, pin.commit]);
  }
}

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
  const onCacheOpen = options.onCacheOpen;
  const missing = new Error("No offline snapshot reader is available");
  const work = new Map<string, Promise<OfflineFolderPinResult>>();

  return Promise.all(
    pins.map((pin) => {
      const key = workKey(pin);
      let shared = work.get(key);
      if (!shared) {
        onCacheOpen?.({ ...pin });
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

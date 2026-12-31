import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";

export type OfflineFolderPinResult =
  | { status: "available"; folder: CachedSkillFolder }
  | { status: "missing" }
  | { status: "error"; error: unknown };

export type OfflineFolderPinReader = (
  pin: SkillFolderIdentity,
  cacheRoot: string,
) => Promise<OfflineFolderPinResult>;

export type OfflineFolderPinInventoryOptions = {
  cacheRoot: string;
  pins: readonly SkillFolderIdentity[];
  /** Maximum distinct cache reads in flight at once. Defaults to 4. */
  maxConcurrency?: number;
  /** Optional offline reader override for testing or controlled reads. */
  readCachedFolder?: OfflineFolderPinReader;
};

/** Default maximum number of distinct offline cache reads in flight at once. */
export const DEFAULT_OFFLINE_PIN_READ_CONCURRENCY = 4;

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

async function readCachedPin(
  pin: SkillFolderIdentity,
  cacheRoot: string,
): Promise<OfflineFolderPinResult> {
  const missing = new Error("No offline snapshot reader is available");
  try {
    const folder = await cacheSkillFolder({
      ...pin,
      cacheRoot,
      readSnapshot: async () => {
        throw missing;
      },
    });
    return { status: "available", folder };
  } catch (error) {
    return error === missing
      ? { status: "missing" }
      : { status: "error", error };
  }
}

/**
 * Reopen exact pins from the local cache without reading or fetching snapshots.
 * Unique repository, folder, and commit tuples are snapshotted before awaiting
 * reads and processed with a bounded concurrency limit (default 4). Requested
 * order and repeated result positions are preserved.
 */
export async function inventoryOfflineFolderPins(
  options: OfflineFolderPinInventoryOptions,
): Promise<OfflineFolderPinResult[]> {
  const maxConcurrency =
    options.maxConcurrency ?? DEFAULT_OFFLINE_PIN_READ_CONCURRENCY;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new RangeError("maxConcurrency must be a positive integer");
  }

  const cacheRoot = options.cacheRoot;
  const readPin = options.readCachedFolder ?? readCachedPin;
  const positions: number[] = [];
  const queue: SkillFolderIdentity[] = [];
  const seen = new Map<string, number>();

  for (const pin of options.pins) {
    const snapshot: SkillFolderIdentity = {
      repository: pin.repository,
      folder: pin.folder,
      commit: pin.commit,
    };
    const key = JSON.stringify([
      snapshot.repository,
      snapshot.folder,
      snapshot.commit,
    ]);
    let index = seen.get(key);
    if (index === undefined) {
      index = queue.length;
      seen.set(key, index);
      queue.push(snapshot);
    }
    positions.push(index);
  }

  const uniqueResults = new Array<OfflineFolderPinResult>(queue.length);
  let nextIndex = 0;
  const workerCount = Math.min(maxConcurrency, queue.length);

  const runWorker = async (): Promise<void> => {
    while (nextIndex < queue.length) {
      const current = nextIndex++;
      const pin = queue[current]!;
      try {
        uniqueResults[current] = await readPin({ ...pin }, cacheRoot);
      } catch (error) {
        uniqueResults[current] = { status: "error", error };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return positions.map((index) => cloneResult(uniqueResults[index]!));
}

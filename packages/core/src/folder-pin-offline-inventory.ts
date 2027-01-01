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

export type OfflineFolderPinReader = (
  pin: SkillFolderIdentity,
  cacheRoot: string,
) => Promise<OfflineFolderPinResult>;

/** Default maximum number of distinct offline cache reads in flight at once. */
export const DEFAULT_OFFLINE_PIN_READ_CONCURRENCY = 4;

export type OfflineFolderPinInventoryOptions = {
  /** Maximum distinct cache reads in flight at once. Defaults to 4. */
  maxConcurrency?: number;
  /** Optional offline reader override for testing or controlled reads. */
  readCachedFolder?: OfflineFolderPinReader;
  cacheRoot: string;
  pins: readonly SkillFolderIdentity[];
  /** Optional read-only observer called once per underlying cache open attempt. */
  onCacheOpen?: (identity: SkillFolderIdentity) => void;
};

function isFullCommit(commit: unknown): commit is string {
  return (
    typeof commit === "string" && /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(commit)
  );
}

function samePinIdentity(
  candidate: SkillFolderIdentity,
  pinned: SkillFolderIdentity,
): boolean {
  if (!isFullCommit(candidate.commit) || !isFullCommit(pinned.commit)) {
    return false;
  }
  try {
    return (
      canonicalRepository(candidate.repository) ===
        canonicalRepository(pinned.repository) &&
      typeof candidate.folder === "string" &&
      candidate.folder === pinned.folder &&
      candidate.commit.toLowerCase() === pinned.commit.toLowerCase()
    );
  } catch {
    return false;
  }
}

function workKey(pin: SkillFolderIdentity): string {
  if (!isFullCommit(pin.commit)) {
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

function captureResult(
  result: OfflineFolderPinResult,
  pin: SkillFolderIdentity,
): OfflineFolderPinResult {
  if (result.status === "available") {
    const { folder } = result;
    const identity: SkillFolderIdentity = {
      repository: folder.identity.repository,
      folder: folder.identity.folder,
      commit: folder.identity.commit,
    };
    const path = folder.path;
    const files = [...folder.files];
    if (!samePinIdentity(identity, pin)) {
      return {
        status: "error",
        error: new Error(
          "Offline reader returned a folder identity that does not match the requested pin",
        ),
      };
    }
    return {
      status: "available",
      folder: { path, files, identity },
    };
  }
  if (result.status === "missing") {
    return { status: "missing" };
  }
  return { status: "error", error: result.error };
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

/**
 * Reopen exact pins from the local cache without reading or fetching snapshots.
 * Unique repository, folder, and commit tuples are snapshotted before awaiting
 * reads and processed with a bounded concurrency limit (default 4). Requested
 * order and repeated result positions are preserved.
 */
export async function inventoryOfflineFolderPins(
  options: OfflineFolderPinInventoryOptions,
): Promise<OfflineFolderPinResult[]> {
  const { maxConcurrency = DEFAULT_OFFLINE_PIN_READ_CONCURRENCY } = options;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new RangeError("maxConcurrency must be a positive integer");
  }

  const readCachedFolder = options.readCachedFolder;
  const cacheRoot = options.cacheRoot;
  const pins = options.pins.map((pin): SkillFolderIdentity => ({
    repository: pin.repository,
    folder: pin.folder,
    commit: pin.commit,
  }));
  const onCacheOpen = options.onCacheOpen;
  const missing = new Error("No offline snapshot reader is available");

  const work = new Map<string, number>();
  const queue: SkillFolderIdentity[] = [];
  return readQueuedPins(
    pins.map((pin) => {
      const key = workKey(pin);
      let shared = work.get(key);
      if (shared === undefined) {
        shared = queue.length;
        work.set(key, shared);
        queue.push(pin);
      }
      return shared;
    }),
    queue,
    maxConcurrency,
    readPin,
  );

  async function readPin(
    pin: SkillFolderIdentity,
  ): Promise<OfflineFolderPinResult> {
    try {
      let shared = readCachedFolder?.({ ...pin }, cacheRoot);
      if (!shared) {
        onCacheOpen?.({ ...pin });
        shared = cacheSkillFolder({
          ...pin,
          cacheRoot,
          readSnapshot: async () => {
            throw missing;
          },
        }).then((folder) => ({ status: "available" as const, folder }));
      }
      return captureResult(await shared, pin);
    } catch (error) {
      return error === missing
        ? { status: "missing" }
        : { status: "error", error };
    }
  }
}

async function readQueuedPins(
  positions: readonly number[],
  queue: readonly SkillFolderIdentity[],
  maxConcurrency: number,
  readPin: (pin: SkillFolderIdentity) => Promise<OfflineFolderPinResult>,
): Promise<OfflineFolderPinResult[]> {
  const results = new Array<OfflineFolderPinResult>(queue.length);
  let nextIndex = 0;
  const runWorker = async (): Promise<void> => {
    while (nextIndex < queue.length) {
      const current = nextIndex++;
      results[current] = await readPin(queue[current]!);
    }
  };
  const workerCount = Math.min(maxConcurrency, queue.length);
  await Promise.all(Array.from({ length: workerCount }, runWorker));
  return positions.map((index) => cloneResult(results[index]!));
}

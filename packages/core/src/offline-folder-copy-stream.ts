import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";
import {
  type CopyOfflineSkillFilesOptions,
  type OfflineFolderFileResult,
} from "./folder-offline-copy-set.ts";

type Fs = { readFile(path: string): Promise<Uint8Array> };
type Paths = { join(...parts: string[]): string };
declare const process: {
  getBuiltinModule(name: "node:fs/promises"): Fs;
  getBuiltinModule(name: "node:path"): Paths;
};
const { readFile } = process.getBuiltinModule("node:fs/promises");
const { join } = process.getBuiltinModule("node:path");

const DEFAULT_BATCH_SIZE = 32;

function validateRelativeFile(path: string): void {
  if (
    typeof path !== "string" ||
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path
      .split("/")
      .some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid relative skill file path");
  }
}

function identityOf(identity: SkillFolderIdentity): SkillFolderIdentity {
  return {
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  };
}

async function cachedPin(
  identity: SkillFolderIdentity,
  cacheRoot: string,
  readSnapshotOnMiss: CopyOfflineSkillFilesOptions["readSnapshotOnMiss"],
): Promise<CachedSkillFolder | undefined> {
  let callbackError: unknown;
  let callbackCalled = false;
  try {
    return await cacheSkillFolder({
      ...identityOf(identity),
      cacheRoot,
      readSnapshot: async (missingIdentity) => {
        callbackCalled = true;
        try {
          return await readSnapshotOnMiss(missingIdentity);
        } catch (error) {
          callbackError = error;
          throw error;
        }
      },
    });
  } catch (error) {
    if (callbackCalled && error === callbackError) return undefined;
    throw error;
  }
}

/** Yield selected cached files in request order, reading at most one bounded batch ahead. */
export async function* streamOfflineSkillFolderFiles(
  options: CopyOfflineSkillFilesOptions,
  batchSize = DEFAULT_BATCH_SIZE,
): AsyncGenerator<OfflineFolderFileResult> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error("Batch size must be a positive safe integer");
  }

  const { cacheRoot, readSnapshotOnMiss, readCachedFile = readFile } = options;
  for (const [requestIndex, request] of options.requests.entries()) {
    const pinned = identityOf(request);
    const files = [...request.files];
    for (const path of files) validateRelativeFile(path);
    if (files.length === 0) continue;

    const cached = await cachedPin(pinned, cacheRoot, readSnapshotOnMiss);
    const fileSet = cached ? new Set(cached.files) : undefined;
    for (let start = 0; start < files.length; start += batchSize) {
      const batch: OfflineFolderFileResult[] = [];
      const batchReads = cached ? new Map<string, Uint8Array>() : undefined;
      const end = Math.min(start + batchSize, files.length);
      for (let fileIndex = start; fileIndex < end; fileIndex += 1) {
        const path = files[fileIndex]!;
        const identity = identityOf(pinned);
        if (!cached) {
          batch.push({
            requestIndex,
            fileIndex,
            identity,
            path,
            status: "missing-pin",
          });
        } else if (!fileSet!.has(path)) {
          batch.push({
            requestIndex,
            fileIndex,
            identity,
            path,
            status: "missing-file",
          });
        } else {
          let bytes = batchReads!.get(path);
          if (!bytes) {
            const raw = await readCachedFile(
              join(cached.path, ...path.split("/")),
            );
            bytes = new Uint8Array(raw);
            batchReads!.set(path, bytes);
          }
          batch.push({
            requestIndex,
            fileIndex,
            identity,
            path,
            status: "read",
            bytes: new Uint8Array(bytes),
          });
        }
      }
      batchReads?.clear();
      for (const result of batch) yield result;
    }
  }
}

import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";
import {
  type CopyOfflineSkillFilesOptions,
  type OfflineFolderFileResult,
  type OfflineFolderCopyRequest,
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

function identityOf(request: OfflineFolderCopyRequest): SkillFolderIdentity {
  return {
    repository: request.repository,
    folder: request.folder,
    commit: request.commit,
  };
}

async function cachedPin(
  request: OfflineFolderCopyRequest,
  options: CopyOfflineSkillFilesOptions,
): Promise<CachedSkillFolder | undefined> {
  let callbackError: unknown;
  let callbackCalled = false;
  try {
    return await cacheSkillFolder({
      ...identityOf(request),
      cacheRoot: options.cacheRoot,
      readSnapshot: async (identity) => {
        callbackCalled = true;
        try {
          return await options.readSnapshotOnMiss(identity);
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

  for (const [requestIndex, request] of options.requests.entries()) {
    for (const path of request.files) validateRelativeFile(path);
    if (request.files.length === 0) continue;

    const identity = identityOf(request);
    const cached = await cachedPin(request, options);
    const cachedFiles = cached ? new Set(cached.files) : undefined;
    try {
      for (let start = 0; start < request.files.length; start += batchSize) {
        const batch: OfflineFolderFileResult[] = [];
        const end = Math.min(start + batchSize, request.files.length);
        for (let fileIndex = start; fileIndex < end; fileIndex += 1) {
          const path = request.files[fileIndex]!;
          if (!cached || !cachedFiles) {
            batch.push({
              requestIndex,
              fileIndex,
              identity,
              path,
              status: "missing-pin",
            });
          } else if (!cachedFiles.has(path)) {
            batch.push({
              requestIndex,
              fileIndex,
              identity,
              path,
              status: "missing-file",
            });
          } else {
            const bytes = await readFile(join(cached.path, ...path.split("/")));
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
        for (const result of batch) yield result;
      }
    } finally {
      cachedFiles?.clear();
    }
  }
}

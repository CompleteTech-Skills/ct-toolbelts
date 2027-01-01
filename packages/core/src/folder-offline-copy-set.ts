import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
  type SkillFolderSnapshot,
} from "./skill-folder-cache.ts";

type Reader = (identity: SkillFolderIdentity) => Promise<SkillFolderSnapshot>;
type Fs = {
  readFile(path: string): Promise<Uint8Array>;
};
type Paths = { join(...parts: string[]): string };
declare const process: {
  getBuiltinModule(name: "node:fs/promises"): Fs;
  getBuiltinModule(name: "node:path"): Paths;
};
const { readFile } = process.getBuiltinModule("node:fs/promises");
const { join } = process.getBuiltinModule("node:path");

export type OfflineFolderCopyRequest = SkillFolderIdentity & {
  files: readonly string[];
};

export type CopyOfflineSkillFilesOptions = {
  requests: readonly OfflineFolderCopyRequest[];
  cacheRoot: string;
  readSnapshotOnMiss: Reader;
  /** Local seam for counting cached payload reads in tests. */
  readCachedFile?: (path: string) => Promise<Uint8Array>;
};

export type OfflineFolderFileResult = {
  requestIndex: number;
  fileIndex: number;
  identity: SkillFolderIdentity;
  path: string;
} & (
  | { status: "missing-pin" }
  | { status: "missing-file" }
  | { status: "read"; bytes: Uint8Array }
);

export type OfflineSkillFolderCopySet = {
  results: OfflineFolderFileResult[];
};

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

/** Reads selected bytes from exact cached skill folder pins, preserving request order. */
export async function copyOfflineSkillFolderFiles(
  options: CopyOfflineSkillFilesOptions,
): Promise<OfflineSkillFolderCopySet> {
  const cacheRoot = options.cacheRoot;
  const readSnapshotOnMiss = options.readSnapshotOnMiss;
  const readCachedFile = options.readCachedFile ?? readFile;
  const successfulReads = new Map<string, Uint8Array>();
  const requests = options.requests.map((request) => ({
    repository: request.repository,
    folder: request.folder,
    commit: request.commit,
    files: [...request.files],
  }));
  const results: OfflineFolderFileResult[] = [];
  for (const [requestIndex, request] of requests.entries()) {
    for (const path of request.files) validateRelativeFile(path);
    if (request.files.length === 0) continue;

    let callbackError: unknown;
    let callbackCalled = false;
    let cached: CachedSkillFolder;
    try {
      cached = await cacheSkillFolder({
        repository: request.repository,
        folder: request.folder,
        commit: request.commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          callbackCalled = true;
          try {
            return await readSnapshotOnMiss(identity);
          } catch (error) {
            callbackError = error;
            throw error;
          }
        },
      });
    } catch (error) {
      if (!callbackCalled || error !== callbackError) throw error;
      for (const [fileIndex, path] of request.files.entries()) {
        results.push({
          requestIndex,
          fileIndex,
          identity: {
            repository: request.repository,
            folder: request.folder,
            commit: request.commit,
          },
          path,
          status: "missing-pin",
        });
      }
      continue;
    }

    const cachedFiles = new Set(cached.files);
    for (const [fileIndex, path] of request.files.entries()) {
      const identity: SkillFolderIdentity = {
        repository: request.repository,
        folder: request.folder,
        commit: request.commit,
      };
      if (!cachedFiles.has(path)) {
        results.push({
          requestIndex,
          fileIndex,
          identity,
          path,
          status: "missing-file",
        });
        continue;
      }
      const readKey = JSON.stringify([
        request.repository,
        request.folder,
        request.commit,
        path,
      ]);
      let bytes = successfulReads.get(readKey);
      if (!bytes) {
        bytes = Uint8Array.from(
          await readCachedFile(join(cached.path, ...path.split("/"))),
        );
        successfulReads.set(readKey, bytes);
      }
      results.push({
        requestIndex,
        fileIndex,
        identity,
        path,
        status: "read",
        bytes: new Uint8Array(bytes),
      });
    }
  }
  return { results };
}

import { streamOfflineSkillFolderFiles } from "./offline-folder-copy-stream.ts";
import type {
  OfflineRequiredFileCoverage,
  OfflineRequiredFileRequest,
} from "./offline-required-file-coverage.ts";
import type { SkillFolderIdentity } from "./skill-folder-cache.ts";

export type StreamOfflineRequiredFileCoverageOptions = {
  requests: readonly OfflineRequiredFileRequest[];
  cacheRoot: string;
};

type Presence = "unavailable" | "missing" | "present";

function toPresence(status: "missing-pin" | "missing-file" | "read"): Presence {
  if (status === "read") return "present";
  if (status === "missing-file") return "missing";
  return "unavailable";
}

function offlineCacheMiss(): Promise<never> {
  return Promise.reject(new Error("Offline cache miss"));
}

/** Stream offline required-file coverage records in request order without retaining file bytes. */
export async function* streamOfflineRequiredFileCoverage(
  options: StreamOfflineRequiredFileCoverageOptions,
  batchSize = 1,
): AsyncGenerator<OfflineRequiredFileCoverage> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error("Batch size must be a positive safe integer");
  }

  const cacheRoot = options.cacheRoot;
  const requests = options.requests.map((request) => ({
    repository: request.repository,
    folder: request.folder,
    commit: request.commit,
    supportingFiles: [...request.supportingFiles],
  }));

  for (const [requestIndex, request] of requests.entries()) {
    const identity: SkillFolderIdentity = {
      repository: request.repository,
      folder: request.folder,
      commit: request.commit,
    };
    let entry: Presence = "unavailable";
    const supportingFiles: OfflineRequiredFileCoverage["supportingFiles"] = [];

    for await (const result of streamOfflineSkillFolderFiles(
      {
        cacheRoot,
        readSnapshotOnMiss: offlineCacheMiss,
        requests: [
          {
            ...identity,
            files: ["SKILL.md", ...request.supportingFiles],
          },
        ],
      },
      batchSize,
    )) {
      const presence = toPresence(result.status);
      if (result.fileIndex === 0) {
        entry = presence;
      } else {
        supportingFiles.push({
          fileIndex: result.fileIndex - 1,
          path: result.path,
          status: presence,
        });
      }
    }

    let status: OfflineRequiredFileCoverage["status"];
    if (entry === "unavailable") status = "missing-pin";
    else if (entry === "missing") status = "missing-skill-md";
    else if (supportingFiles.some((file) => file.status !== "present"))
      status = "missing-companions";
    else status = "complete";

    yield {
      requestIndex,
      identity,
      status,
      entry,
      supportingFiles,
    };
  }
}

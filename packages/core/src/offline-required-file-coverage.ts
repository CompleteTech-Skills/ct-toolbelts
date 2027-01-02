import { copyOfflineSkillFolderFiles } from "./folder-offline-copy-set.ts";
import type { SkillFolderIdentity } from "./skill-folder-cache.ts";

export type OfflineRequiredFileRequest = SkillFolderIdentity & {
  supportingFiles: readonly string[];
};

export type OfflineRequiredFileCoverage = {
  requestIndex: number;
  identity: SkillFolderIdentity;
  status:
    "missing-pin" | "missing-skill-md" | "missing-companions" | "complete";
  entry: "unavailable" | "missing" | "present";
  supportingFiles: Array<{
    fileIndex: number;
    path: string;
    status: "unavailable" | "missing" | "present";
  }>;
};

export async function checkOfflineRequiredFileCoverage(options: {
  requests: readonly OfflineRequiredFileRequest[];
  cacheRoot: string;
}): Promise<OfflineRequiredFileCoverage[]> {
  const requests = options.requests.map((request) => ({
    repository: request.repository,
    folder: request.folder,
    commit: request.commit,
    supportingFiles: [...request.supportingFiles],
  }));
  const copied = await copyOfflineSkillFolderFiles({
    cacheRoot: options.cacheRoot,
    readSnapshotOnMiss: async () => {
      throw new Error("Offline cache miss");
    },
    requests: requests.map((request) => ({
      repository: request.repository,
      folder: request.folder,
      commit: request.commit,
      files: ["SKILL.md", ...request.supportingFiles],
    })),
  });

  const resultsByRequest: Array<
    Array<(typeof copied.results)[number] | undefined>
  > = requests.map(() => []);
  for (const result of copied.results) {
    const requestResults = resultsByRequest[result.requestIndex];
    if (requestResults) requestResults[result.fileIndex] = result;
  }

  return requests.map((request, requestIndex) => {
    const results = resultsByRequest[requestIndex]!;
    const entryResult = results[0];
    const entry =
      entryResult?.status === "read"
        ? "present"
        : entryResult?.status === "missing-file"
          ? "missing"
          : "unavailable";
    const supportingFiles = request.supportingFiles.map((path, index) => {
      const result = results[index + 1];
      return {
        fileIndex: index,
        path,
        status:
          result?.status === "read"
            ? ("present" as const)
            : result?.status === "missing-file"
              ? ("missing" as const)
              : ("unavailable" as const),
      };
    });

    let status: OfflineRequiredFileCoverage["status"];
    if (entry === "unavailable") status = "missing-pin";
    else if (entry === "missing") status = "missing-skill-md";
    else if (supportingFiles.some((file) => file.status !== "present"))
      status = "missing-companions";
    else status = "complete";

    return {
      requestIndex,
      identity: {
        repository: request.repository,
        folder: request.folder,
        commit: request.commit,
      },
      status,
      entry,
      supportingFiles,
    };
  });
}

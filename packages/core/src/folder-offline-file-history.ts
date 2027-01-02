import { copyOfflineSkillFolderFiles } from "./folder-offline-copy-set.ts";
import type {
  SkillFolderSnapshot,
  SkillFolderIdentity,
} from "./skill-folder-cache.ts";
import { compareCachedSkillFolderRevisions } from "./folder-offline-revision-diff.ts";

export type CompareOfflineSkillFileHistoryOptions = {
  identities: readonly SkillFolderIdentity[];
  paths: readonly string[];
  cacheRoot: string;
  readSnapshotOnMiss: (
    identity: SkillFolderIdentity,
  ) => Promise<SkillFolderSnapshot>;
};

export type OfflineSkillFileObservation = {
  position: number;
  identity: SkillFolderIdentity;
  status: "read" | "missing-file" | "missing-pin";
  bytes?: Uint8Array;
};

export type OfflineSkillFileByteRun = {
  firstPosition: number;
  lastPosition: number;
  bytes: Uint8Array;
};

export type OfflineSkillFileChange = {
  fromPosition: number;
  toPosition: number;
  byteChanged: boolean;
  executable: "only" | "with-byte-change" | null;
};

export type OfflineSkillFileHistory = {
  path: string;
  observations: OfflineSkillFileObservation[];
  identicalByteRuns: OfflineSkillFileByteRun[];
  changes: OfflineSkillFileChange[];
};

type IndexedRevisionDiff = {
  executableOnly: Set<string>;
  executableChanged: Set<string>;
};

function revisionPairKey(
  from: SkillFolderIdentity,
  to: SkillFolderIdentity,
): string {
  return JSON.stringify([
    from.repository,
    from.folder,
    from.commit,
    to.repository,
    to.folder,
    to.commit,
  ]);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

/** Reports selected file bytes at each exact cached pin, preserving sequence positions. */
export async function compareOfflineSkillFileHistory(
  options: CompareOfflineSkillFileHistoryOptions,
): Promise<OfflineSkillFileHistory[]> {
  const cacheRoot = options.cacheRoot;
  const paths = [...options.paths];
  const identities: SkillFolderIdentity[] = options.identities.map(
    (identity) => ({
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
    }),
  );
  const readSnapshotOnMiss = options.readSnapshotOnMiss;

  const copied = await copyOfflineSkillFolderFiles({
    requests: identities.map((identity) => ({
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
      files: [...paths],
    })),
    cacheRoot,
    readSnapshotOnMiss,
  });

  const revisionDiffs = new Map<string, Promise<IndexedRevisionDiff>>();
  const getRevisionDiff = (
    from: SkillFolderIdentity,
    to: SkillFolderIdentity,
  ): Promise<IndexedRevisionDiff> => {
    const key = revisionPairKey(from, to);
    const existing = revisionDiffs.get(key);
    if (existing) return existing;
    const pending = compareCachedSkillFolderRevisions({
      from: {
        repository: from.repository,
        folder: from.folder,
        commit: from.commit,
      },
      to: {
        repository: to.repository,
        folder: to.folder,
        commit: to.commit,
      },
      cacheRoot,
    }).then((diff) => {
      if (!diff.complete)
        throw new Error("Read observations must have complete cached pins");
      return {
        executableOnly: new Set(diff.executableOnly),
        executableChanged: new Set(diff.executableChanged),
      };
    });
    revisionDiffs.set(key, pending);
    return pending;
  };

  return Promise.all(
    paths.map(async (path, fileIndex) => {
      const observations = identities.map((identity, position) => {
        const result = copied.results[position * paths.length + fileIndex]!;
        return {
          position: position + 1,
          identity: {
            repository: identity.repository,
            folder: identity.folder,
            commit: identity.commit,
          },
          status: result.status,
          ...(result.status === "read" ? { bytes: result.bytes } : {}),
        } as OfflineSkillFileObservation;
      });
      const identicalByteRuns: OfflineSkillFileByteRun[] = [];
      for (const observation of observations) {
        if (observation.status !== "read") continue;
        const previous = identicalByteRuns.at(-1);
        const previousObservation = previous
          ? observations[previous.lastPosition - 1]
          : undefined;
        if (
          previous &&
          previous.lastPosition === observation.position - 1 &&
          previousObservation?.status === "read" &&
          sameBytes(previous.bytes, observation.bytes!)
        ) {
          previous.lastPosition = observation.position;
        } else {
          identicalByteRuns.push({
            firstPosition: observation.position,
            lastPosition: observation.position,
            bytes: observation.bytes!,
          });
        }
      }

      const changes: OfflineSkillFileChange[] = [];
      let previousRead: OfflineSkillFileObservation | undefined;
      for (const after of observations) {
        if (after.status !== "read") continue;
        if (!previousRead) {
          previousRead = after;
          continue;
        }
        const before = previousRead;
        const byteChanged = !sameBytes(before.bytes!, after.bytes!);
        const diff = await getRevisionDiff(before.identity, after.identity);
        const executableOnly = diff.executableOnly.has(path);
        const executableChanged = diff.executableChanged.has(path);
        if (byteChanged || executableOnly || executableChanged) {
          changes.push({
            fromPosition: before.position,
            toPosition: after.position,
            byteChanged,
            executable: executableOnly
              ? "only"
              : executableChanged
                ? "with-byte-change"
                : null,
          });
        }
        previousRead = after;
      }
      return { path, observations, identicalByteRuns, changes };
    }),
  );
}

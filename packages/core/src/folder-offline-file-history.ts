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

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

type ExecutableChangeIndex = {
  only: Set<string>;
  withByteChange: Set<string>;
};

function identityPairKey(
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

/** Reports selected file bytes at each exact cached pin, preserving sequence positions. */
export async function compareOfflineSkillFileHistory(
  options: CompareOfflineSkillFileHistoryOptions,
): Promise<OfflineSkillFileHistory[]> {
  const copied = await copyOfflineSkillFolderFiles({
    requests: options.identities.map((identity) => ({
      ...identity,
      files: options.paths,
    })),
    cacheRoot: options.cacheRoot,
    readSnapshotOnMiss: options.readSnapshotOnMiss,
  });
  const executableIndexCache = new Map<
    string,
    Promise<ExecutableChangeIndex>
  >();
  const getExecutableChanges = (
    from: SkillFolderIdentity,
    to: SkillFolderIdentity,
  ): Promise<ExecutableChangeIndex> => {
    const key = identityPairKey(from, to);
    let pending = executableIndexCache.get(key);
    if (!pending) {
      pending = compareCachedSkillFolderRevisions({
        from,
        to,
        cacheRoot: options.cacheRoot,
      }).then((diff) => {
        if (!diff.complete)
          throw new Error("Read observations must have complete cached pins");
        return {
          only: new Set(diff.executableOnly),
          withByteChange: new Set(diff.executableChanged),
        };
      });
      executableIndexCache.set(key, pending);
    }
    return pending;
  };
  return Promise.all(
    options.paths.map(async (path, fileIndex) => {
      const observations = options.identities.map((identity, position) => {
        const result =
          copied.results[position * options.paths.length + fileIndex]!;
        return {
          position: position + 1,
          identity: { ...identity },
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
        const executableIndex = await getExecutableChanges(
          before.identity,
          after.identity,
        );
        const executableOnly = executableIndex.only.has(path);
        const executableChanged = executableIndex.withByteChange.has(path);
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

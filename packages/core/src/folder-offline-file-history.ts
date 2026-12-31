import { copyOfflineSkillFolderFiles } from "./folder-offline-copy-set.ts";
import type {
  SkillFolderSnapshot,
  SkillFolderIdentity,
} from "./skill-folder-cache.ts";
import { compareCachedSkillFolderRevisionSequence } from "./folder-offline-intermediate-changes.ts";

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
  const sequence = await compareCachedSkillFolderRevisionSequence({
    identities: options.identities,
    cacheRoot: options.cacheRoot,
  });

  return options.paths.map((path, fileIndex) => {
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
    for (let index = 0; index + 1 < observations.length; index += 1) {
      const before = observations[index]!;
      const after = observations[index + 1]!;
      if (before.status !== "read" || after.status !== "read") continue;
      const byteChanged = !sameBytes(before.bytes!, after.bytes!);
      const diff = sequence.steps[index]?.diff;
      const executableOnly = diff?.executableOnly.includes(path) ?? false;
      const executableChanged = diff?.executableChanged.includes(path) ?? false;
      if (!byteChanged && !executableOnly && !executableChanged) continue;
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
    return { path, observations, identicalByteRuns, changes };
  });
}

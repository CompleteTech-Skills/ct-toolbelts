import { compareOfflineSkillFileHistory } from "./folder-offline-file-history.ts";
import { compareCachedSkillFolderRevisions } from "./folder-offline-revision-diff.ts";
import type {
  SkillFolderIdentity,
  SkillFolderSnapshot,
} from "./skill-folder-cache.ts";

export type CompareOfflineSkillFileRestorationOptions = {
  identities: readonly SkillFolderIdentity[];
  paths: readonly string[];
  cacheRoot: string;
  readSnapshotOnMiss: (
    identity: SkillFolderIdentity,
  ) => Promise<SkillFolderSnapshot>;
};

export type OfflineSkillFileRestoration = {
  path: string;
  fromPosition: number;
  toPosition: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  absent: Array<{ position: number; identity: SkillFolderIdentity }>;
  byteComparison: "same" | "different";
  executableComparison: "same" | "different";
};

export type OfflineSkillFileRestorationResult = {
  restorations: OfflineSkillFileRestoration[];
  incomplete: Array<{
    path: string;
    position: number;
    identity: SkillFolderIdentity;
    reason: "missing-pin";
  }>;
};

type Manifest = { files: Array<{ path: string; executable: boolean }> };
type BuiltinFs = { readFile(path: string, encoding: "utf8"): Promise<string> };
type BuiltinPath = {
  dirname(path: string): string;
  join(...parts: string[]): string;
};
const { readFile } = process.getBuiltinModule("node:fs/promises") as BuiltinFs;
const { dirname, join } = process.getBuiltinModule("node:path") as BuiltinPath;

function sameFolder(
  left: SkillFolderIdentity,
  right: SkillFolderIdentity,
): boolean {
  return (
    left.repository.toLowerCase() === right.repository.toLowerCase() &&
    left.folder === right.folder
  );
}

async function executableAt(
  identity: SkillFolderIdentity,
  path: string,
  cacheRoot: string,
): Promise<boolean> {
  const diff = await compareCachedSkillFolderRevisions({
    from: identity,
    to: identity,
    cacheRoot,
  });
  if (!diff.complete)
    throw new Error("Restoration pins must be complete cached pins");
  const { cacheSkillFolder } = await import("./skill-folder-cache.ts");
  class OfflineMiss extends Error {}
  const cached = await cacheSkillFolder({
    ...identity,
    cacheRoot,
    readSnapshot: async () => {
      throw new OfflineMiss();
    },
  });
  const manifest = JSON.parse(
    await readFile(join(dirname(cached.path), "manifest.json"), "utf8"),
  ) as Manifest;
  const entry = manifest.files.find((file) => file.path === path);
  if (!entry)
    throw new Error("Restored file is missing from its verified manifest");
  return entry.executable;
}

/** Finds files that return byte-identically after one or more confirmed absent pins. */
export async function compareOfflineSkillFileRestorations(
  options: CompareOfflineSkillFileRestorationOptions,
): Promise<OfflineSkillFileRestorationResult> {
  const histories = await compareOfflineSkillFileHistory(options);
  const restorations: OfflineSkillFileRestoration[] = [];
  const incomplete: OfflineSkillFileRestorationResult["incomplete"] = [];
  for (const history of histories) {
    let previous: (typeof history.observations)[number] | undefined;
    let absent: Array<{ position: number; identity: SkillFolderIdentity }> = [];
    for (const observation of history.observations) {
      if (observation.status === "missing-pin") {
        incomplete.push({
          path: history.path,
          position: observation.position,
          identity: { ...observation.identity },
          reason: "missing-pin",
        });
        previous = undefined;
        absent = [];
        continue;
      }
      if (observation.status === "missing-file") {
        if (previous)
          absent.push({
            position: observation.position,
            identity: { ...observation.identity },
          });
        continue;
      }
      if (
        previous &&
        absent.length &&
        sameFolder(previous.identity, observation.identity)
      ) {
        const fromExecutable = await executableAt(
          previous.identity,
          history.path,
          options.cacheRoot,
        );
        const toExecutable = await executableAt(
          observation.identity,
          history.path,
          options.cacheRoot,
        );
        restorations.push({
          path: history.path,
          fromPosition: previous.position,
          toPosition: observation.position,
          from: { ...previous.identity },
          to: { ...observation.identity },
          absent,
          byteComparison:
            previous.bytes!.every(
              (byte, index) => byte === observation.bytes![index],
            ) && previous.bytes!.length === observation.bytes!.length
              ? "same"
              : "different",
          executableComparison:
            fromExecutable === toExecutable ? "same" : "different",
        });
      }
      previous = observation;
      absent = [];
    }
  }
  return { restorations, incomplete };
}

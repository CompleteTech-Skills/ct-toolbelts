import {
  copyOfflineSkillFolderFiles,
  type OfflineFolderFileResult,
} from "./folder-offline-copy-set.ts";
import {
  inventoryOfflineFolderPins,
  type OfflineFolderPinReader,
} from "./folder-pin-offline-inventory.ts";
import type {
  SkillFolderIdentity,
  SkillFolderSnapshot,
} from "./skill-folder-cache.ts";

export type OfflineFolderRevisionRestorePlanOptions = {
  pins: readonly SkillFolderIdentity[];
  files: readonly string[];
  cacheRoot: string;
  readSnapshotOnMiss: (
    identity: SkillFolderIdentity,
  ) => Promise<SkillFolderSnapshot>;
  readCachedFolder?: OfflineFolderPinReader;
};

export type OfflineFolderRevisionRestoreFile = {
  requestIndex: number;
  path: string;
  bytes: Uint8Array;
};

export type OfflineFolderRevisionRestorePin = {
  pinIndex: number;
  identity: SkillFolderIdentity;
} & (
  | {
      status: "complete";
      files: OfflineFolderRevisionRestoreFile[];
      missingFiles: [];
    }
  | {
      status: "incomplete";
      files: OfflineFolderRevisionRestoreFile[];
      missingFiles: string[];
    }
  | { status: "missing-pin"; files: []; missingFiles: string[] }
  | { status: "error"; files: []; missingFiles: string[]; error: unknown }
);

export type OfflineFolderRevisionRestorePlan = {
  pins: OfflineFolderRevisionRestorePin[];
  candidates: Array<{
    pinIndex: number;
    identity: SkillFolderIdentity;
    files: OfflineFolderRevisionRestoreFile[];
  }>;
};

/** Plans exact-pin file restores from cached snapshots without combining revisions. */
export async function planOfflineFolderRevisionRestore(
  options: OfflineFolderRevisionRestorePlanOptions,
): Promise<OfflineFolderRevisionRestorePlan> {
  const pins = options.pins.map((identity) => ({ ...identity }));
  const initial = await inventoryOfflineFolderPins({
    cacheRoot: options.cacheRoot,
    pins,
    readCachedFolder: options.readCachedFolder,
  });
  const copiedByPin = new Map<number, OfflineFolderFileResult[]>();
  const failedByPin = new Map<number, unknown>();

  for (let pinIndex = 0; pinIndex < pins.length; pinIndex += 1) {
    const inventory = initial[pinIndex]!;
    if (inventory.status === "error") {
      failedByPin.set(pinIndex, inventory.error);
      continue;
    }
    try {
      const copied = await copyOfflineSkillFolderFiles({
        requests: [{ ...pins[pinIndex]!, files: options.files }],
        cacheRoot: options.cacheRoot,
        readSnapshotOnMiss: options.readSnapshotOnMiss,
      });
      copiedByPin.set(pinIndex, copied.results);
    } catch (error) {
      failedByPin.set(pinIndex, error);
    }
  }

  const finalInventory = await inventoryOfflineFolderPins({
    cacheRoot: options.cacheRoot,
    pins,
    readCachedFolder: options.readCachedFolder,
  });
  const planned = pins.map(
    (identity, pinIndex): OfflineFolderRevisionRestorePin => {
      const failed = failedByPin.get(pinIndex);
      if (failedByPin.has(pinIndex)) {
        return {
          pinIndex,
          identity,
          status: "error",
          error: failed,
          files: [],
          missingFiles: [...options.files],
        };
      }
      const inventory = finalInventory[pinIndex]!;
      if (inventory.status === "error") {
        return {
          pinIndex,
          identity,
          status: "error",
          error: inventory.error,
          files: [],
          missingFiles: [...options.files],
        };
      }
      if (inventory.status === "missing") {
        return {
          pinIndex,
          identity,
          status: "missing-pin",
          files: [],
          missingFiles: [...options.files],
        };
      }
      const copied = copiedByPin.get(pinIndex);
      const results = copied ?? [];
      const files: OfflineFolderRevisionRestoreFile[] = [];
      const missingFiles: string[] = [];
      for (const result of results) {
        if (result.status === "read")
          files.push({
            requestIndex: result.fileIndex,
            path: result.path,
            bytes: result.bytes,
          });
        else missingFiles.push(result.path);
      }
      if (missingFiles.length === 0) {
        return {
          pinIndex,
          identity,
          status: "complete",
          files,
          missingFiles: [],
        };
      }
      return { pinIndex, identity, status: "incomplete", files, missingFiles };
    },
  );
  return {
    pins: planned,
    candidates: planned.flatMap((pin) =>
      pin.status === "complete"
        ? [{ pinIndex: pin.pinIndex, identity: pin.identity, files: pin.files }]
        : [],
    ),
  };
}

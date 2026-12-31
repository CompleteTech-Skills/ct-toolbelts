import {
  compareCachedSkillFolderRevisionSequence,
  type CachedSkillFolderRevisionSequence,
} from "./folder-offline-intermediate-changes.ts";
import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";

type Hash = {
  update(data: string | Uint8Array): Hash;
  digest(encoding: "hex"): string;
};
type Manifest = {
  identity: SkillFolderIdentity;
  files: Array<{ path: string; executable: boolean }>;
};
type BuiltinCrypto = {
  createHash(algorithm: "sha256"): Hash;
};
type BuiltinFs = {
  readFile(path: string): Promise<Uint8Array>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
};
type BuiltinPath = {
  dirname(path: string): string;
  join(...parts: string[]): string;
};

const { getBuiltinModule } = process;
const { createHash } = getBuiltinModule("node:crypto") as BuiltinCrypto;
const { readFile } = getBuiltinModule("node:fs/promises") as BuiltinFs;
const { dirname, join } = getBuiltinModule("node:path") as BuiltinPath;

class OfflineSnapshotMissing extends Error {}

export type FolderFileReuseAcrossGapsOptions = {
  identities: readonly SkillFolderIdentity[];
  paths: readonly string[];
  cacheRoot: string;
};

export type FileModeChange = {
  step: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  fromExecutable: boolean;
  toExecutable: boolean;
};

export type PresentFileReuseRange = {
  status: "present";
  startIndex: number;
  endIndex: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  count: number;
  byteLength: number;
  sha256: string;
  initialExecutable: boolean;
  finalExecutable: boolean;
  modeChanged: boolean;
  modeChanges: FileModeChange[];
};

export type MissingFileReuseRange = {
  status: "missing";
  startIndex: number;
  endIndex: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  count: number;
};

export type UnknownFileReuseRange = {
  status: "unknown";
  startIndex: number;
  endIndex: number;
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  count: number;
};

export type FileReuseRange =
  PresentFileReuseRange | MissingFileReuseRange | UnknownFileReuseRange;

export type FolderFileReuseEntry = {
  path: string;
  ranges: FileReuseRange[];
  continuouslyIdentical: boolean;
  continuouslyIdenticalWithSameMode: boolean;
  hasUnknownInterval: boolean;
  modeChanges: FileModeChange[];
};

export type FolderFileReuseAcrossGapsResult = {
  complete: boolean;
  identities: SkillFolderIdentity[];
  sequence: CachedSkillFolderRevisionSequence;
  files: FolderFileReuseEntry[];
};

type LoadedPin = {
  fileSet: Set<string>;
  modeByPath: Map<string, boolean>;
  folderPath: string;
};

type FileObservation =
  | { status: "unknown" }
  | { status: "missing" }
  | { status: "present"; bytes: Uint8Array; executable: boolean };

function cloneIdentity(identity: SkillFolderIdentity): SkillFolderIdentity {
  return {
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  };
}

function pinKey(identity: SkillFolderIdentity): string {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
}

function validateRelativePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const validated: string[] = [];
  for (const path of paths) {
    if (typeof path !== "string" || path.length === 0) {
      throw new Error("Requested file path must be a non-empty string");
    }
    if (path.includes("\0") || path.includes("\\")) {
      throw new Error(`Invalid relative file path: ${path}`);
    }
    if (path.startsWith("/") || path.endsWith("/")) {
      throw new Error(`Invalid relative file path: ${path}`);
    }
    const segments = path.split("/");
    for (const segment of segments) {
      if (segment === "" || segment === "." || segment === "..") {
        throw new Error(`Invalid relative file path: ${path}`);
      }
    }
    if (!seen.has(path)) {
      seen.add(path);
      validated.push(path);
    }
  }
  return validated;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function openExactPinOffline(
  identity: SkillFolderIdentity,
  cacheRoot: string,
): Promise<CachedSkillFolder | undefined> {
  try {
    return await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async () => {
        throw new OfflineSnapshotMissing();
      },
    });
  } catch (error) {
    if (error instanceof OfflineSnapshotMissing) return undefined;
    throw error;
  }
}

async function loadPinMetadata(cached: CachedSkillFolder): Promise<LoadedPin> {
  const manifestPath = join(dirname(cached.path), "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
  const modeByPath = new Map<string, boolean>(
    manifest.files.map((file) => [file.path, file.executable]),
  );
  return {
    fileSet: new Set(cached.files),
    modeByPath,
    folderPath: cached.path,
  };
}

function buildRangesForPath(
  path: string,
  identities: readonly SkillFolderIdentity[],
  observations: readonly FileObservation[],
): FolderFileReuseEntry {
  const ranges: FileReuseRange[] = [];
  const allModeChanges: FileModeChange[] = [];

  let currentPresentBytes: Uint8Array | undefined;
  let currentPresentExecutable: boolean | undefined;

  for (let index = 0; index < observations.length; index += 1) {
    const observation = observations[index]!;
    const identity = identities[index]!;
    const previous = ranges.at(-1);

    if (observation.status === "unknown") {
      if (previous && previous.status === "unknown") {
        previous.endIndex = index;
        previous.to = cloneIdentity(identity);
        previous.count += 1;
      } else {
        ranges.push({
          status: "unknown",
          startIndex: index,
          endIndex: index,
          from: cloneIdentity(identity),
          to: cloneIdentity(identity),
          count: 1,
        });
      }
      currentPresentBytes = undefined;
      currentPresentExecutable = undefined;
      continue;
    }

    if (observation.status === "missing") {
      if (previous && previous.status === "missing") {
        previous.endIndex = index;
        previous.to = cloneIdentity(identity);
        previous.count += 1;
      } else {
        ranges.push({
          status: "missing",
          startIndex: index,
          endIndex: index,
          from: cloneIdentity(identity),
          to: cloneIdentity(identity),
          count: 1,
        });
      }
      currentPresentBytes = undefined;
      currentPresentExecutable = undefined;
      continue;
    }

    // observation.status === "present"
    if (
      previous &&
      previous.status === "present" &&
      currentPresentBytes !== undefined &&
      currentPresentExecutable !== undefined &&
      sameBytes(currentPresentBytes, observation.bytes)
    ) {
      if (currentPresentExecutable !== observation.executable) {
        const change: FileModeChange = {
          step: index,
          from: cloneIdentity(identities[index - 1]!),
          to: cloneIdentity(identity),
          fromExecutable: currentPresentExecutable,
          toExecutable: observation.executable,
        };
        previous.modeChanges.push(change);
        previous.modeChanged = true;
        allModeChanges.push(change);
      }
      previous.endIndex = index;
      previous.to = cloneIdentity(identity);
      previous.count += 1;
      previous.finalExecutable = observation.executable;
      currentPresentExecutable = observation.executable;
      continue;
    }

    ranges.push({
      status: "present",
      startIndex: index,
      endIndex: index,
      from: cloneIdentity(identity),
      to: cloneIdentity(identity),
      count: 1,
      byteLength: observation.bytes.length,
      sha256: sha256Hex(observation.bytes),
      initialExecutable: observation.executable,
      finalExecutable: observation.executable,
      modeChanged: false,
      modeChanges: [],
    });
    currentPresentBytes = observation.bytes;
    currentPresentExecutable = observation.executable;
  }

  const singlePresent =
    ranges.length === 1 && ranges[0]!.status === "present"
      ? ranges[0]!
      : undefined;

  return {
    path,
    ranges,
    continuouslyIdentical: singlePresent !== undefined,
    continuouslyIdenticalWithSameMode:
      singlePresent !== undefined && !singlePresent.modeChanged,
    hasUnknownInterval: ranges.some((range) => range.status === "unknown"),
    modeChanges: allModeChanges,
  };
}

/**
 * Determine which requested files stayed byte identical over uninterrupted runs
 * of cached commits using the existing revision sequence and exact pin cache.
 * Never fetches, executes, or modifies cached content.
 */
export async function analyzeFolderFileReuseAcrossGaps(
  options: FolderFileReuseAcrossGapsOptions,
): Promise<FolderFileReuseAcrossGapsResult> {
  const identities = options.identities.map(cloneIdentity);
  const paths = validateRelativePaths(options.paths);
  const cacheRoot = options.cacheRoot;

  const sequence = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });

  const missingKeys = new Set<string>();
  for (const gap of sequence.gaps) {
    for (const item of gap.missing) {
      missingKeys.add(pinKey(item));
    }
  }

  const loadedPins = new Map<string, LoadedPin | undefined>();
  const bytesCache = new Map<string, Uint8Array>();

  for (const identity of identities) {
    const key = pinKey(identity);
    if (loadedPins.has(key)) continue;
    if (missingKeys.has(key)) {
      loadedPins.set(key, undefined);
      continue;
    }
    const cached = await openExactPinOffline(identity, cacheRoot);
    if (!cached) {
      loadedPins.set(key, undefined);
      continue;
    }
    loadedPins.set(key, await loadPinMetadata(cached));
  }

  const files: FolderFileReuseEntry[] = [];
  for (const path of paths) {
    const observations: FileObservation[] = [];
    for (const identity of identities) {
      const key = pinKey(identity);
      const pin = loadedPins.get(key);
      if (!pin) {
        observations.push({ status: "unknown" });
        continue;
      }
      if (!pin.fileSet.has(path)) {
        observations.push({ status: "missing" });
        continue;
      }
      const executable = pin.modeByPath.get(path);
      if (executable === undefined) {
        throw new Error(`Verified cache manifest lacks ${path}`);
      }
      const fileCacheKey = `${key}\0${path}`;
      let bytes = bytesCache.get(fileCacheKey);
      if (!bytes) {
        bytes = await readFile(join(pin.folderPath, ...path.split("/")));
        bytesCache.set(fileCacheKey, bytes);
      }
      observations.push({ status: "present", bytes, executable });
    }
    files.push(buildRangesForPath(path, identities, observations));
  }

  return {
    complete: sequence.complete,
    identities,
    sequence,
    files,
  };
}

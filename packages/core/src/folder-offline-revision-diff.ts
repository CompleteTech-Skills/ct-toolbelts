import {
  cacheSkillFolder,
  canonicalRepository,
  type CachedSkillFolder,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";

type DirEntry = {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
};
type Manifest = {
  identity: SkillFolderIdentity;
  files: Array<{ path: string; executable: boolean }>;
};
type BuiltinFs = {
  readFile(path: string): Promise<Uint8Array>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readdir(path: string, options: { withFileTypes: true }): Promise<DirEntry[]>;
};
type BuiltinPath = {
  join(...parts: string[]): string;
  dirname(path: string): string;
};

const { getBuiltinModule } = process;
const { readFile, readdir } = getBuiltinModule("node:fs/promises") as BuiltinFs;
const { dirname, join } = getBuiltinModule("node:path") as BuiltinPath;

class OfflineSnapshotMissing extends Error {}

export type CompareCachedSkillFolderRevisionsOptions = {
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  cacheRoot: string;
};

export type CachedSkillFolderEmptyDirectoryDiff = {
  added: string[];
  removed: string[];
};

export type CachedSkillFolderRevisionDiff = {
  complete: true;
  identities: { from: SkillFolderIdentity; to: SkillFolderIdentity };
  added: string[];
  removed: string[];
  byteChanged: string[];
  executableOnly: string[];
  // Paths whose bytes and executable bit both changed.
  executableChanged: string[];
};

export type DetailedCachedSkillFolderRevisionDiff =
  CachedSkillFolderRevisionDiff & {
    emptyDirectories: CachedSkillFolderEmptyDirectoryDiff;
  };

export type IncompleteCachedSkillFolderRevisionDiff = {
  complete: false;
  identities: { from: SkillFolderIdentity; to: SkillFolderIdentity };
  missing: SkillFolderIdentity[];
};

type VerifiedPin = {
  files: Map<string, { bytes: Uint8Array; executable: boolean }>;
  emptyDirectories: Set<string>;
};

async function openExactPin(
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

async function listEmptyDirectories(root: string): Promise<Set<string>> {
  const emptyDirectories = new Set<string>();
  async function visit(directory: string, prefix: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    if (prefix && entries.length === 0) {
      emptyDirectories.add(prefix);
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink())
        throw new Error("Cached folder contains a link");
      if (entry.isDirectory()) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        await visit(join(directory, entry.name), path);
      } else if (!entry.isFile()) {
        throw new Error("Cached folder contains an unsupported entry");
      }
    }
  }
  await visit(root, "");
  return emptyDirectories;
}

async function readVerifiedPin(
  cached: CachedSkillFolder,
  includeEmptyDirectories: boolean,
): Promise<VerifiedPin> {
  const manifestPath = join(dirname(cached.path), "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Manifest;
  const modeByPath = new Map<string, boolean>(
    manifest.files.map((file) => [file.path, file.executable]),
  );
  const files = new Map<string, { bytes: Uint8Array; executable: boolean }>();
  for (const path of cached.files) {
    const executable = modeByPath.get(path);
    if (executable === undefined)
      throw new Error(`Verified cache manifest lacks ${path}`);
    files.set(path, {
      bytes: await readFile(join(cached.path, ...path.split("/"))),
      executable,
    });
  }
  const emptyDirectories = includeEmptyDirectories
    ? await listEmptyDirectories(cached.path)
    : new Set<string>();
  return { files, emptyDirectories };
}

function sameExactPin(
  left: SkillFolderIdentity,
  right: SkillFolderIdentity,
): boolean {
  try {
    return (
      canonicalRepository(left.repository) ===
        canonicalRepository(right.repository) &&
      left.folder === right.folder &&
      typeof left.commit === "string" &&
      typeof right.commit === "string" &&
      left.commit.toLowerCase() === right.commit.toLowerCase()
    );
  } catch {
    return false;
  }
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

function diffFiles(
  from: VerifiedPin["files"],
  to: VerifiedPin["files"],
): Omit<CachedSkillFolderRevisionDiff, "complete" | "identities"> {
  const added: string[] = [];
  const removed: string[] = [];
  const byteChanged: string[] = [];
  const executableOnly: string[] = [];
  const executableChanged: string[] = [];
  for (const path of [...new Set([...from.keys(), ...to.keys()])].sort()) {
    const before = from.get(path);
    const after = to.get(path);
    if (!before) added.push(path);
    else if (!after) removed.push(path);
    else {
      const bytesDiffer = !sameBytes(before.bytes, after.bytes);
      const modeDiffers = before.executable !== after.executable;
      if (bytesDiffer) byteChanged.push(path);
      if (modeDiffers && bytesDiffer) executableChanged.push(path);
      else if (modeDiffers) executableOnly.push(path);
    }
  }
  return { added, removed, byteChanged, executableOnly, executableChanged };
}

function diffEmptyDirectories(
  from: Set<string>,
  to: Set<string>,
): CachedSkillFolderEmptyDirectoryDiff {
  const added: string[] = [];
  const removed: string[] = [];
  for (const path of [...new Set([...from, ...to])].sort()) {
    const inFrom = from.has(path);
    const inTo = to.has(path);
    if (!inFrom && inTo) added.push(path);
    else if (inFrom && !inTo) removed.push(path);
  }
  return { added, removed };
}

async function loadVerifiedPair(
  options: CompareCachedSkillFolderRevisionsOptions,
  includeEmptyDirectories: boolean,
): Promise<
  | {
      complete: false;
      identities: { from: SkillFolderIdentity; to: SkillFolderIdentity };
      missing: SkillFolderIdentity[];
    }
  | {
      complete: true;
      identities: { from: SkillFolderIdentity; to: SkillFolderIdentity };
      from: VerifiedPin;
      to: VerifiedPin;
    }
> {
  const fromIdentity = { ...options.from };
  const toIdentity = { ...options.to };
  const cacheRoot = options.cacheRoot;
  const identities = { from: fromIdentity, to: toIdentity };
  const samePin = sameExactPin(fromIdentity, toIdentity);
  const fromCached = await openExactPin(fromIdentity, cacheRoot);
  const toCached = samePin
    ? fromCached
    : await openExactPin(toIdentity, cacheRoot);
  const missing = [
    ...(fromCached ? [] : [fromIdentity]),
    ...(toCached ? [] : [toIdentity]),
  ];
  if (missing.length) return { complete: false, identities, missing };

  const from = await readVerifiedPin(fromCached!, includeEmptyDirectories);
  const to = samePin
    ? from
    : await readVerifiedPin(toCached!, includeEmptyDirectories);
  return { complete: true, identities, from, to };
}

export async function compareCachedSkillFolderRevisions(
  options: CompareCachedSkillFolderRevisionsOptions,
): Promise<
  CachedSkillFolderRevisionDiff | IncompleteCachedSkillFolderRevisionDiff
> {
  const pair = await loadVerifiedPair(options, false);
  if (!pair.complete) return pair;
  return {
    complete: true,
    identities: pair.identities,
    ...diffFiles(pair.from.files, pair.to.files),
  };
}

export async function compareCachedSkillFolderRevisionsDetailed(
  options: CompareCachedSkillFolderRevisionsOptions,
): Promise<
  | DetailedCachedSkillFolderRevisionDiff
  | IncompleteCachedSkillFolderRevisionDiff
> {
  const pair = await loadVerifiedPair(options, true);
  if (!pair.complete) return pair;
  return {
    complete: true,
    identities: pair.identities,
    ...diffFiles(pair.from.files, pair.to.files),
    emptyDirectories: diffEmptyDirectories(
      pair.from.emptyDirectories,
      pair.to.emptyDirectories,
    ),
  };
}

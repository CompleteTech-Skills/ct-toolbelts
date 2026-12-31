import {
  cacheSkillFolder,
  type CachedSkillFolder,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";

type FileInfo = { executable: boolean };
type Manifest = {
  identity: SkillFolderIdentity;
  files: Array<{ path: string; executable: boolean }>;
};
type BuiltinFs = {
  readFile(path: string): Promise<Uint8Array>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
};
type BuiltinPath = {
  join(...parts: string[]): string;
  dirname(path: string): string;
};

const { getBuiltinModule } = process;
const { readFile } = getBuiltinModule("node:fs/promises") as BuiltinFs;
const { dirname, join } = getBuiltinModule("node:path") as BuiltinPath;

class OfflineSnapshotMissing extends Error {}

export type CompareCachedSkillFolderRevisionsOptions = {
  from: SkillFolderIdentity;
  to: SkillFolderIdentity;
  cacheRoot: string;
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

export type IncompleteCachedSkillFolderRevisionDiff = {
  complete: false;
  identities: { from: SkillFolderIdentity; to: SkillFolderIdentity };
  missing: SkillFolderIdentity[];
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

async function readVerifiedPin(
  cached: CachedSkillFolder,
): Promise<Map<string, { bytes: Uint8Array; executable: boolean }>> {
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
  return files;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

export async function compareCachedSkillFolderRevisions(
  options: CompareCachedSkillFolderRevisionsOptions,
): Promise<
  CachedSkillFolderRevisionDiff | IncompleteCachedSkillFolderRevisionDiff
> {
  const fromIdentity = { ...options.from };
  const toIdentity = { ...options.to };
  const cacheRoot = options.cacheRoot;
  const identities = { from: fromIdentity, to: toIdentity };
  const fromCached = await openExactPin(fromIdentity, cacheRoot);
  const toCached = await openExactPin(toIdentity, cacheRoot);
  const missing = [
    ...(fromCached ? [] : [fromIdentity]),
    ...(toCached ? [] : [toIdentity]),
  ];
  if (missing.length) return { complete: false, identities, missing };

  const from = await readVerifiedPin(fromCached!);
  const to = await readVerifiedPin(toCached!);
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
  return {
    complete: true,
    identities,
    added,
    removed,
    byteChanged,
    executableOnly,
    executableChanged,
  };
}

// Only the Node built-ins used by this module, without ambient Node types.
type FileInfo = {
  isDirectory(): boolean;
  isFile(): boolean;
};

declare const process: {
  getBuiltinModule(name: "node:crypto"): {
    createHash(algorithm: "sha256"): {
      update(data: string | Uint8Array): { digest(encoding: "hex"): string };
    };
    randomUUID(): string;
  };
  getBuiltinModule(name: "node:fs/promises"): {
    lstat(path: string): Promise<FileInfo>;
    mkdir(
      path: string,
      options: { recursive: true },
    ): Promise<string | undefined>;
    readFile(path: string): Promise<Uint8Array>;
    readFile(path: string, encoding: "utf8"): Promise<string>;
    readdir(
      path: string,
      options: { withFileTypes: true },
    ): Promise<Array<FileInfo & { name: string; isSymbolicLink(): boolean }>>;
    rename(from: string, to: string): Promise<void>;
    rm(path: string, options: { recursive: true; force: true }): Promise<void>;
    writeFile(path: string, data: string | Uint8Array): Promise<void>;
  };
  getBuiltinModule(name: "node:path"): {
    join(...parts: string[]): string;
  };
};

const { createHash, randomUUID } = process.getBuiltinModule("node:crypto");
const { lstat, mkdir, readFile, readdir, rename, rm, writeFile } =
  process.getBuiltinModule("node:fs/promises");
const { join } = process.getBuiltinModule("node:path");

export type SkillFolderIdentity = {
  repository: string;
  folder: string;
  commit: string;
};

export type SkillFolderEntry = {
  path: string;
  kind: "file" | "symlink";
  bytes?: Uint8Array;
  target?: string;
};

export type SkillFolderSnapshot = SkillFolderIdentity & {
  entries: SkillFolderEntry[];
};

export type CacheSkillFolderOptions = SkillFolderIdentity & {
  cacheRoot: string;
  readSnapshot: (identity: SkillFolderIdentity) => Promise<SkillFolderSnapshot>;
  writeFile?: (path: string, bytes: Uint8Array) => Promise<void>;
};

export type CachedSkillFolder = {
  path: string;
  files: string[];
  identity: SkillFolderIdentity;
};

type Manifest = {
  identity: SkillFolderIdentity;
  files: Array<{ path: string; sha256: string }>;
};

const defaultWriteFile = async (
  path: string,
  bytes: Uint8Array,
): Promise<void> => {
  await writeFile(path, bytes);
};

function validIdentity(identity: SkillFolderIdentity): void {
  if (
    !identity.repository ||
    identity.repository.includes("\\") ||
    identity.repository.includes("\0")
  ) {
    throw new Error("Invalid repository identity");
  }
  if (
    !identity.folder ||
    identity.folder.startsWith("/") ||
    identity.folder.includes("\\") ||
    identity.folder.includes("\0")
  ) {
    throw new Error("Invalid folder identity");
  }
  const segments = identity.folder.split("/");
  if (
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid folder identity");
  }
  if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(identity.commit)) {
    throw new Error("Commit must be an exact full hexadecimal object id");
  }
}

function sameIdentity(a: SkillFolderIdentity, b: SkillFolderIdentity): boolean {
  return (
    a.repository === b.repository &&
    a.folder === b.folder &&
    a.commit === b.commit
  );
}

function cacheKey(identity: SkillFolderIdentity): string {
  return createHash("sha256")
    .update(
      JSON.stringify([identity.repository, identity.folder, identity.commit]),
    )
    .digest("hex");
}

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateSnapshot(
  snapshot: SkillFolderSnapshot,
  identity: SkillFolderIdentity,
): Array<{ path: string; bytes: Uint8Array; sha256: string }> {
  if (!snapshot || !sameIdentity(snapshot, identity))
    throw new Error("Snapshot identity does not match request identity");
  if (!Array.isArray(snapshot.entries))
    throw new Error("Snapshot is incomplete: entries are missing");
  const seen = new Set<string>();
  const portablePaths = new Map<string, string>();
  const files: Array<{ path: string; bytes: Uint8Array; sha256: string }> = [];
  for (const entry of snapshot.entries) {
    if (!entry || typeof entry.path !== "string" || entry.kind !== "file") {
      throw new Error("Snapshot contains a link or invalid entry");
    }
    const path = entry.path;
    if (
      !path ||
      path.startsWith("/") ||
      path.includes("\\") ||
      path.includes("\0")
    ) {
      throw new Error(`Invalid snapshot entry path: ${path}`);
    }
    const segments = path.split("/");
    if (
      segments.some(
        (segment) =>
          !segment ||
          segment === "." ||
          segment === ".." ||
          /[<>:"|?*\x00-\x1f]/.test(segment) ||
          /[. ]$/.test(segment) ||
          /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment),
      )
    ) {
      throw new Error(`Invalid snapshot entry path: ${path}`);
    }
    for (let i = 1; i <= segments.length; i++) {
      const prefix = segments.slice(0, i).join("/");
      const key = prefix.normalize("NFD").toLowerCase().normalize("NFD");
      const previous = portablePaths.get(key);
      if (previous && previous !== prefix)
        throw new Error(`Duplicate portable snapshot path: ${prefix}`);
      portablePaths.set(key, prefix);
    }
    if (seen.has(path)) throw new Error(`Duplicate snapshot entry: ${path}`);
    seen.add(path);
    if (!(entry.bytes instanceof Uint8Array))
      throw new Error(`Invalid file bytes for ${path}`);
    const bytes = new Uint8Array(entry.bytes);
    files.push({
      path,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  if (!seen.has("SKILL.md"))
    throw new Error("Snapshot is incomplete: SKILL.md is missing");
  const portableFiles = new Set(
    [...seen].map((path) =>
      path.normalize("NFD").toLowerCase().normalize("NFD"),
    ),
  );
  for (const path of portableFiles) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (portableFiles.has(parts.slice(0, i).join("/")))
        throw new Error(`File and directory conflict in snapshot: ${path}`);
    }
  }
  return files.sort((a, b) => comparePaths(a.path, b.path));
}

async function listStoredFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  async function visit(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink())
        throw new Error("Cached folder contains a link");
      if (entry.isDirectory()) await visit(join(directory, entry.name), path);
      else if (entry.isFile()) files.push(path);
      else throw new Error("Cached folder contains an unsupported entry");
    }
  }
  await visit(root, "");
  return files.sort(comparePaths);
}

async function readCached(
  finalPath: string,
  identity: SkillFolderIdentity,
): Promise<CachedSkillFolder | undefined> {
  let entry;
  try {
    entry = await lstat(finalPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
  if (!entry.isDirectory())
    throw new Error("Cached entry is a link or unsupported type");
  const manifestPath = join(finalPath, "manifest.json");
  const manifestFile = await lstat(manifestPath);
  if (!manifestFile.isFile())
    throw new Error("Cached manifest is a link or unsupported type");
  const raw = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(raw) as Manifest;
  if (
    !manifest ||
    !sameIdentity(manifest.identity, identity) ||
    !Array.isArray(manifest.files)
  ) {
    throw new Error("Cached folder manifest identity is invalid");
  }
  const payload = join(finalPath, "payload");
  const payloadEntry = await lstat(payload);
  if (!payloadEntry.isDirectory())
    throw new Error("Cached payload is a link or unsupported type");
  const storedPaths = await listStoredFiles(payload);
  const expectedPaths = manifest.files
    .map((file) => file.path)
    .sort(comparePaths);
  if (JSON.stringify(storedPaths) !== JSON.stringify(expectedPaths))
    throw new Error("Cached folder is incomplete");
  for (const file of manifest.files) {
    const bytes = await readFile(join(payload, ...file.path.split("/")));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== file.sha256)
      throw new Error(`Cached file bytes do not match manifest: ${file.path}`);
  }
  if (!manifest.files.some((file) => file.path === "SKILL.md"))
    throw new Error("Cached folder is incomplete: SKILL.md is missing");
  return { path: payload, files: expectedPaths, identity };
}

export async function cacheSkillFolder(
  options: CacheSkillFolderOptions,
): Promise<CachedSkillFolder> {
  const identity: SkillFolderIdentity = {
    repository: options.repository,
    folder: options.folder,
    commit: options.commit,
  };
  validIdentity(identity);
  const finalPath = join(options.cacheRoot, cacheKey(identity));
  const existing = await readCached(finalPath, identity);
  if (existing) return existing;

  const snapshot = await options.readSnapshot(identity);
  const files = validateSnapshot(snapshot, identity);
  await mkdir(options.cacheRoot, { recursive: true });
  const stagingPath = join(
    options.cacheRoot,
    `.tmp-${cacheKey(identity)}-${randomUUID()}`,
  );
  const payloadPath = join(stagingPath, "payload");
  const putFile = options.writeFile ?? defaultWriteFile;
  try {
    await mkdir(payloadPath, { recursive: true });
    for (const file of files) {
      const target = join(payloadPath, ...file.path.split("/"));
      await mkdir(join(target, ".."), { recursive: true });
      await putFile(target, file.bytes);
      const stored = await readFile(target);
      if (createHash("sha256").update(stored).digest("hex") !== file.sha256) {
        throw new Error(
          `Stored file bytes do not match snapshot: ${file.path}`,
        );
      }
    }
    const manifest: Manifest = {
      identity,
      files: files.map(({ path, sha256 }) => ({ path, sha256 })),
    };
    await writeFile(
      join(stagingPath, "manifest.json"),
      JSON.stringify(manifest),
    );
    if (!(await readCached(stagingPath, identity)))
      throw new Error("Staged cache is incomplete");
    try {
      await rename(stagingPath, finalPath);
    } catch (error) {
      const raced = await readCached(finalPath, identity);
      if (raced) {
        await rm(stagingPath, { recursive: true, force: true });
        return raced;
      }
      throw error;
    }
  } catch (error) {
    await rm(stagingPath, { recursive: true, force: true });
    throw error;
  }
  return {
    path: join(finalPath, "payload"),
    files: files.map((file) => file.path),
    identity,
  };
}

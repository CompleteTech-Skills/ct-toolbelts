// Only the Node built-ins used by this module, without ambient Node types.
type FileInfo = {
  isDirectory(): boolean;
  isFile(): boolean;
};

type Hash = {
  update(data: string | Uint8Array): Hash;
  digest(encoding: "hex"): string;
};

declare const process: {
  platform: string;
  getBuiltinModule(name: "node:buffer"): {
    Buffer: {
      from(
        data: string,
        encoding: "base64",
      ): Uint8Array & {
        toString(
          encoding: "utf8" | "hex" | "base64",
          start?: number,
          end?: number,
        ): string;
      };
    };
    isUtf8(data: Uint8Array): boolean;
  };
  getBuiltinModule(name: "node:crypto"): {
    createHash(algorithm: "sha1" | "sha256"): Hash;
    randomUUID(): string;
  };
  getBuiltinModule(name: "node:fs/promises"): {
    lstat(
      path: string,
    ): Promise<
      FileInfo & { mode: number; nlink: number; dev: number; ino: number }
    >;
    link(from: string, to: string): Promise<void>;
    open(
      path: string,
      flags: "r" | "r+" | "wx",
    ): Promise<{
      writeFile(data: string | Uint8Array): Promise<void>;
      chmod(mode: number): Promise<void>;
      sync(): Promise<void>;
      close(): Promise<void>;
    }>;
    mkdir(path: string): Promise<void>;
    mkdir(
      path: string,
      options: { recursive: true },
    ): Promise<string | undefined>;
    readFile(path: string): Promise<Uint8Array>;
    readFile(path: string, encoding: "utf8"): Promise<string>;
    readdir(path: string): Promise<string[]>;
    readdir(
      path: string,
      options: { withFileTypes: true },
    ): Promise<Array<FileInfo & { name: string; isSymbolicLink(): boolean }>>;
    rm(path: string, options: { recursive: true; force: true }): Promise<void>;
  };
  getBuiltinModule(name: "node:path"): {
    join(...parts: string[]): string;
    resolve(path: string): string;
    dirname(path: string): string;
  };
};

const { Buffer, isUtf8 } = process.getBuiltinModule("node:buffer");
const { createHash, randomUUID } = process.getBuiltinModule("node:crypto");
const { link, lstat, mkdir, open, readFile, readdir, rm } =
  process.getBuiltinModule("node:fs/promises");
const { dirname, join, resolve } = process.getBuiltinModule("node:path");

export type SkillFolderIdentity = {
  repository: string;
  folder: string;
  commit: string;
};

export type SkillFolderEntry = {
  path: string;
  kind: "file" | "symlink";
  bytes?: Uint8Array;
  // Git 100755 vs 100644, not authorization to run anything.
  executable: boolean;
  target?: string;
};

// Base64 of raw Git object bodies, without the type and length header.
// Include the commit and the trees along the folder path and below it,
// keyed by lowercase object ID. No sibling blobs or sibling trees are needed.
type GitEvidence = {
  commit: string;
  trees: Record<string, string>;
};

export type SkillFolderSnapshot = SkillFolderIdentity & {
  complete: true;
  git: GitEvidence;
  entries: SkillFolderEntry[];
};

export type CacheSkillFolderOptions = SkillFolderIdentity & {
  cacheRoot: string;
  // The reader identifies the repository and rejects truncated reads. The
  // cache verifies the supplied objects against the pin, including on reuse.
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
  complete: true;
  git: GitEvidence;
  files: Array<{ path: string; sha256: string; executable: boolean }>;
};

type SnapshotFile = Manifest["files"][number] & { bytes: Uint8Array };

export function canonicalRepository(repository: string): string {
  // Only fold GitHub's two supported spellings, never a Git folder path.
  const match =
    typeof repository === "string" &&
    /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)$/i.exec(repository);
  if (!match || /\/\.{1,2}$/.test(repository))
    throw new Error("Invalid repository identity");
  return match[1]!.toLowerCase();
}

function validIdentity(identity: SkillFolderIdentity): void {
  if (
    !identity.folder ||
    (identity.folder !== "." && identity.folder.startsWith("/")) ||
    identity.folder.includes("\\") ||
    identity.folder.includes("\0")
  ) {
    throw new Error("Invalid folder identity");
  }
  const segments = identity.folder === "." ? [] : identity.folder.split("/");
  if (
    identity.folder !== "." &&
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("Invalid folder identity");
  }
  if (
    typeof identity.commit !== "string" ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(identity.commit)
  ) {
    throw new Error("Commit must be an exact full hexadecimal object id");
  }
}

function sameIdentity(
  candidate: SkillFolderIdentity,
  pinned: SkillFolderIdentity,
): boolean {
  return (
    canonicalRepository(candidate?.repository) === pinned.repository &&
    candidate.folder === pinned.folder &&
    typeof candidate.commit === "string" &&
    candidate.commit.toLowerCase() === pinned.commit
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

function portablePathKey(path: string): string {
  return [...path.normalize("NFD")]
    .map((character) =>
      character === "ẞ" ? "ss" : character.toUpperCase().toLowerCase(),
    )
    .join("")
    .normalize("NFD");
}

function gitId(
  commit: string,
  type: "blob" | "tree" | "commit",
  bytes: Uint8Array,
): string {
  return createHash(commit.length === 40 ? "sha1" : "sha256")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest("hex");
}

// Start with the requested ID, never a tree ID chosen by the reader. Keep
// only the verified metadata needed to repeat this walk on an offline hit.
function verifyGitFolder(
  identity: SkillFolderIdentity,
  evidence: GitEvidence,
  fileCount: number,
) {
  const { commit, folder } = identity;
  const width = commit.length / 2;
  function object(type: "commit" | "tree", id: string, data: string) {
    if (typeof data !== "string") throw new Error(`Missing Git ${type}`);
    const body = Buffer.from(data, "base64");
    if (gitId(commit, type, body) !== id)
      throw new Error(`Git ${type} does not match ${id}`);
    return body;
  }

  const body = object("commit", commit, evidence?.commit);
  const header = body.toString("utf8", 0, 6 + commit.length);
  if (!/^tree [0-9a-f]+\n$/.test(header) || header.length !== 6 + commit.length)
    throw new Error("Invalid Git commit tree header");
  const git: GitEvidence = { commit: body.toString("base64"), trees: {} };
  const parsedTrees = new Map<
    string,
    { raw: string; entries: Map<string, { mode: string; id: string }> }
  >();

  function tree(id: string, wanted?: string) {
    if (wanted === undefined) {
      const parsed = parsedTrees.get(id);
      if (parsed) {
        git.trees[id] = parsed.raw;
        return parsed.entries;
      }
    }
    const raw = object("tree", id, evidence.trees?.[id]);
    const encoded = raw.toString("base64");
    git.trees[id] = encoded;
    const entries = new Map<string, { mode: string; id: string }>();
    // Git encodes each entry as mode SP name NUL followed by a binary ID.
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const next = end + 1 + width;
      if (end < 0 || next > raw.length)
        throw new Error("Truncated Git tree entry");
      const start = offset;
      offset = next;
      // Unrelated siblings in an ancestor can have non-UTF-8 Git names.
      if (!isUtf8(raw.subarray(start, end))) {
        if (wanted !== undefined) continue;
        throw new Error("Invalid UTF-8 in Git folder");
      }
      const field = raw.toString("utf8", start, end);
      const space = field.indexOf(" ");
      const name = field.slice(space + 1);
      if (wanted !== undefined && name !== wanted) continue;
      if (space < 1 || !name || name.includes("/") || entries.has(name))
        throw new Error("Invalid Git tree entry");
      entries.set(name, {
        mode: field.slice(0, space),
        id: raw.toString("hex", end + 1, next),
      });
    }
    if (wanted === undefined) parsedTrees.set(id, { raw: encoded, entries });
    return entries;
  }

  let id = header.slice(5, -1);
  for (const segment of folder === "." ? [] : folder.split("/")) {
    const child = tree(id, segment).get(segment);
    if (child?.mode !== "40000")
      throw new Error("Folder missing from pinned Git commit");
    id = child.id;
  }

  const expected = new Map<string, { id: string; executable: boolean }>();
  const directories: string[] = [];
  const pending = [{ id, prefix: "" }];
  while (pending.length) {
    const current = pending.pop()!;
    const entries = tree(current.id);
    for (const [name, entry] of entries) {
      const path = current.prefix + name;
      if (entry.mode === "40000") {
        directories.push(path);
        pending.push({ id: entry.id, prefix: path + "/" });
      } else if (entry.mode === "100644" || entry.mode === "100755") {
        if (expected.size >= fileCount)
          throw new Error("Snapshot does not match pinned Git folder");
        expected.set(path, {
          id: entry.id,
          executable: entry.mode === "100755",
        });
      } else {
        throw new Error(`Unsupported Git mode for ${path}`);
      }
    }
  }

  if (expected.size !== fileCount)
    throw new Error("Snapshot does not match pinned Git folder");

  function verifyFile(path: string, executable: boolean, bytes: Uint8Array) {
    const file = expected.get(path);
    if (
      !file ||
      file.executable !== executable ||
      file.id !== gitId(commit, "blob", bytes)
    )
      throw new Error(`File does not match pinned Git commit: ${path}`);
  }
  return { git, verifyFile, directories };
}

function validatePortablePaths(files: string[], directories: string[]): void {
  const portablePaths = new Map<string, string>();
  function validatePath(path: string): void {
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
      const key = portablePathKey(prefix);
      const previous = portablePaths.get(key);
      if (previous && previous !== prefix)
        throw new Error(`Duplicate portable snapshot path: ${prefix}`);
      portablePaths.set(key, prefix);
    }
  }
  for (const path of directories) validatePath(path);
  for (const path of files) validatePath(path);
  const portableFiles = new Set(files.map((path) => portablePathKey(path)));
  const portableDirectories = new Set(
    directories.map((path) => portablePathKey(path)),
  );
  for (const path of portablePaths.keys()) {
    if (portableFiles.has(path) && portableDirectories.has(path))
      throw new Error(`File and directory conflict in snapshot: ${path}`);
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (portableFiles.has(parts.slice(0, i).join("/")))
        throw new Error(`File and directory conflict in snapshot: ${path}`);
    }
  }
}

function validateSnapshot(
  snapshot: SkillFolderSnapshot,
  identity: SkillFolderIdentity,
): SnapshotFile[] {
  if (!snapshot || !sameIdentity(snapshot, identity))
    throw new Error("Snapshot identity does not match request identity");
  if (snapshot.complete !== true)
    throw new Error("Snapshot completeness must be attested by the reader");
  if (!Array.isArray(snapshot.entries))
    throw new Error("Snapshot is incomplete: entries are missing");
  for (const entry of snapshot.entries) {
    if (!entry || typeof entry.path !== "string" || entry.kind !== "file") {
      throw new Error("Snapshot contains a link or invalid entry");
    }
  }
  validatePortablePaths(
    snapshot.entries.map((entry) => entry.path),
    [],
  );
  const seen = new Set<string>();
  const files: SnapshotFile[] = [];
  for (const entry of snapshot.entries) {
    const path = entry.path;
    if (seen.has(path)) throw new Error(`Duplicate snapshot entry: ${path}`);
    seen.add(path);
    const rawBytes = entry.bytes;
    if (!(rawBytes instanceof Uint8Array))
      throw new Error(`Invalid file bytes for ${path}`);
    if (typeof entry.executable !== "boolean")
      throw new Error(`Invalid executable flag for ${path}`);
    const bytes = new Uint8Array(rawBytes);
    files.push({
      path,
      bytes,
      executable: entry.executable,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  if (!seen.has("SKILL.md"))
    throw new Error("Snapshot is incomplete: SKILL.md is missing");
  return files.sort((a, b) => comparePaths(a.path, b.path));
}

async function listStoredFiles(
  root: string,
): Promise<{ files: string[]; directories: string[] }> {
  const files: string[] = [];
  const directories: string[] = [];
  async function visit(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink())
        throw new Error("Cached folder contains a link");
      if (entry.isDirectory()) {
        directories.push(path);
        await visit(join(directory, entry.name), path);
      } else if (entry.isFile()) files.push(path);
      else throw new Error("Cached folder contains an unsupported entry");
    }
  }
  await visit(root, "");
  return {
    files: files.sort(comparePaths),
    directories: directories.sort(comparePaths),
  };
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    codes.includes(error.code)
  );
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return; // Node cannot open directory handles here.
  try {
    const handle = await open(path, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!hasCode(error, "EINVAL", "ENOTSUP", "EOPNOTSUPP", "EISDIR"))
      throw error;
  }
}

async function writeSynced(
  path: string,
  data: string | Uint8Array,
  executable = false,
  writer?: CacheSkillFolderOptions["writeFile"],
): Promise<void> {
  if (writer) {
    if (typeof data === "string") throw new Error("Expected payload bytes");
    await writer(path, data);
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1)
      throw new Error("Invalid staged file");
  }
  const handle = await open(path, writer ? "r+" : "wx");
  try {
    if (!writer) await handle.writeFile(data);
    if (process.platform !== "win32")
      await handle.chmod(executable ? 0o755 : 0o644);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readManifest(
  finalPath: string,
  identity: SkillFolderIdentity,
  checksum?: string,
): Promise<Manifest> {
  if (!(await lstat(finalPath)).isDirectory())
    throw new Error("Cached entry is a link or unsupported type");
  const manifestPath = join(finalPath, "manifest.json");
  if (!(await lstat(manifestPath)).isFile())
    throw new Error("Cached manifest is a link or unsupported type");
  const raw = await readFile(manifestPath, "utf8");
  if (checksum && createHash("sha256").update(raw).digest("hex") !== checksum)
    throw new Error("Cached manifest is damaged");
  const manifest = JSON.parse(raw) as Manifest;
  if (
    !manifest ||
    !sameIdentity(manifest.identity, identity) ||
    !Array.isArray(manifest.files)
  ) {
    throw new Error("Cached folder manifest identity is invalid");
  }
  return manifest;
}

type Generation = { path: string; checksum: string };

const READ_VERIFY_CONCURRENCY = 8;

async function readCached(
  { path: finalPath, checksum }: Generation,
  identity: SkillFolderIdentity,
): Promise<CachedSkillFolder> {
  const manifest = await readManifest(finalPath, identity, checksum);
  if (manifest.complete !== true)
    throw new Error("Cached snapshot lacks a completeness attestation");
  const verified = verifyGitFolder(
    identity,
    manifest.git,
    manifest.files.length,
  );
  if (manifest.files.some((file) => !file || typeof file.path !== "string"))
    throw new Error("Invalid cached file path");
  validatePortablePaths(
    manifest.files.map((file) => file.path),
    verified.directories,
  );
  const payload = join(finalPath, "payload");
  const payloadEntry = await lstat(payload);
  if (!payloadEntry.isDirectory())
    throw new Error("Cached payload is a link or unsupported type");
  const stored = await listStoredFiles(payload);
  const expectedPaths = manifest.files
    .map((file) => file.path)
    .sort(comparePaths);
  if (
    JSON.stringify(stored.files) !== JSON.stringify(expectedPaths) ||
    JSON.stringify(stored.directories) !==
      JSON.stringify(verified.directories.sort(comparePaths))
  )
    throw new Error("Cached folder is incomplete");
  const files = manifest.files;
  const errors = new Array<unknown>(files.length);
  let nextIndex = 0;
  let firstFailureIndex = files.length;
  async function verifyEntry(index: number): Promise<void> {
    const file = files[index]!;
    const path = join(payload, ...file.path.split("/"));
    const executable = file.executable;
    if (
      typeof executable !== "boolean" ||
      (process.platform !== "win32" &&
        ((await lstat(path)).mode & 0o7111) !== (executable ? 0o111 : 0))
    )
      throw new Error(`Cached file mode does not match manifest: ${file.path}`);
    const bytes = await readFile(path);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== file.sha256)
      throw new Error(`Cached file bytes do not match manifest: ${file.path}`);
    verified.verifyFile(file.path, executable, bytes);
  }
  const workerCount = Math.min(READ_VERIFY_CONCURRENCY, files.length);
  const workers: Promise<void>[] = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push(
      (async () => {
        for (;;) {
          const index = nextIndex++;
          if (index >= firstFailureIndex) return;
          try {
            await verifyEntry(index);
          } catch (error) {
            errors[index] = error;
            if (index < firstFailureIndex) firstFailureIndex = index;
          }
        }
      })(),
    );
  }
  await Promise.all(workers);
  if (firstFailureIndex < files.length) throw errors[firstFailureIndex];
  if (!manifest.files.some((file) => file.path === "SKILL.md"))
    throw new Error("Cached folder is incomplete: SKILL.md is missing");
  return { path: payload, files: expectedPaths, identity };
}

// Even a zero-length record can be identified by its other hard link. Never
// infer publication from a staging directory alone: its writer may be live.
async function hasPublicationLink(
  root: string,
  names: string[],
  record: { nlink: number; dev: number; ino: number },
): Promise<boolean> {
  if (record.nlink < 2) return false;
  for (const name of names) {
    if (!/^\.entry-[a-f0-9-]{36}$/.test(name)) continue;
    const entry = join(root, name);
    try {
      if (!(await lstat(entry)).isDirectory()) continue;
      const other = await lstat(join(entry, "publication"));
      if (other.dev === record.dev && other.ino === record.ino) return true;
    } catch (error) {
      // Another writer may have just discarded its unpublished staging tree.
      if (!hasCode(error, "ENOENT")) throw error;
    }
  }
  return false;
}

// Only the highest published slot matters. Never walk a contiguous chain or
// fill a gap: earlier records may be missing, unreadable, or obsolete.
async function lookup(
  root: string,
  key: string,
  identity: SkillFolderIdentity,
): Promise<{ slot: string; current?: Generation; damage?: Error }> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    return { slot: join(root, key) };
  }
  let latest = -1n;
  const pattern = new RegExp(`^${key}(?:\\.([1-9][0-9]*))?$`);
  for (const name of names) {
    const match = pattern.exec(name);
    if (!match) continue;
    const index = BigInt(match[1] ?? "0");
    if (index > latest) latest = index;
  }
  if (latest < 0n) return { slot: join(root, key) };
  const slot = join(root, `${key}.${latest + 1n}`);
  const path = join(root, latest === 0n ? key : `${key}.${latest}`);
  const info = await lstat(path);
  if (latest === 0n && info.isDirectory()) {
    // Preserve legacy and ambiguous directories while publishing a separate
    // generation. Only treat an unreadable manifest as damage if a payload
    // directory identifies the expected legacy layout.
    try {
      await readManifest(path, identity);
    } catch (error) {
      if (!(error instanceof SyntaxError) && !hasCode(error, "ENOENT"))
        throw error;
      let payload: FileInfo;
      try {
        payload = await lstat(join(path, "payload"));
      } catch (payloadError) {
        if (hasCode(payloadError, "ENOENT")) throw error;
        throw payloadError;
      }
      if (!payload.isDirectory()) throw error;
    }
    return {
      slot,
      damage: new Error("Legacy cache requires a fresh snapshot"),
    };
  }
  if (!info.isFile())
    throw new Error("Cache destination is a link or unsupported type");
  const record = await readFile(path, "utf8");
  const match = /^([a-f0-9]{64}) ([a-f0-9-]{36}) ([a-f0-9]{64})$/.exec(record);
  if (!match || match[1] !== key) {
    if (!(await hasPublicationLink(root, names, info)))
      throw new Error("Unrecognized cache destination");
    return { slot, damage: new Error("Invalid cache publication record") };
  }
  return {
    slot,
    current: { path: join(root, `.entry-${match[2]}`), checksum: match[3]! },
  };
}

export async function cacheSkillFolder(
  options: CacheSkillFolderOptions,
): Promise<CachedSkillFolder> {
  const identity: SkillFolderIdentity = {
    repository: canonicalRepository(options.repository),
    folder: options.folder,
    commit: options.commit,
  };
  validIdentity(identity);
  identity.commit = identity.commit.toLowerCase();
  const root = resolve(options.cacheRoot);
  const { readSnapshot, writeFile } = options;
  const key = cacheKey(identity);
  const {
    slot,
    current,
    damage: recordDamage,
  } = await lookup(root, key, identity);
  let damage: unknown = recordDamage;
  if (current) {
    try {
      return await readCached(current, identity);
    } catch (error) {
      // A read failure such as EACCES or EIO isn't proof of corruption.
      if (
        error instanceof Error &&
        "code" in error &&
        !hasCode(error, "ENOENT", "ENOTDIR")
      )
        throw error;
      damage = error;
    }
  }
  let snapshot;
  try {
    snapshot = await readSnapshot({ ...identity });
  } catch (error) {
    const latest = await lookup(root, key, identity);
    if (latest.slot !== slot && latest.current)
      return readCached(latest.current, identity);
    if (damage)
      throw new Error(
        `Stored copy is damaged (${String(damage)}); could not refetch: ${String(error)}`,
        { cause: error },
      );
    throw error;
  }
  const files = validateSnapshot(snapshot, identity);
  const evidence = verifyGitFolder(identity, snapshot.git, files.length);
  validatePortablePaths(
    files.map((file) => file.path),
    evidence.directories,
  );
  for (const file of files)
    evidence.verifyFile(file.path, file.executable, file.bytes);
  const firstCreated = await mkdir(root, { recursive: true });
  if (firstCreated) {
    for (let path = root; ; path = dirname(path)) {
      await syncDirectory(dirname(path));
      if (path === firstCreated || dirname(path) === path) break;
    }
  }
  const id = randomUUID();
  const stagingPath = join(root, `.entry-${id}`);
  const payloadPath = join(stagingPath, "payload");
  await mkdir(stagingPath);
  const owned = await lstat(stagingPath);
  let published = false;
  try {
    await mkdir(payloadPath);
    const directories = new Set([payloadPath]);
    for (const directory of evidence.directories.sort(comparePaths)) {
      const target = join(payloadPath, ...directory.split("/"));
      await mkdir(target);
      directories.add(target);
    }
    for (const file of files) {
      const target = join(payloadPath, ...file.path.split("/"));
      let parent = payloadPath;
      for (const segment of file.path.split("/").slice(0, -1)) {
        parent = join(parent, segment);
        if (!directories.has(parent)) {
          await mkdir(parent);
          directories.add(parent);
        }
      }
      await writeSynced(target, file.bytes, file.executable, writeFile);
    }
    for (const directory of [...directories].reverse())
      await syncDirectory(directory);
    const manifest: Manifest = {
      identity,
      complete: true,
      git: evidence.git,
      files: files.map(({ path, sha256, executable }) => ({
        path,
        sha256,
        executable,
      })),
    };
    const raw = JSON.stringify(manifest);
    const checksum = createHash("sha256").update(raw).digest("hex");
    await writeSynced(join(stagingPath, "manifest.json"), raw);
    const record = join(stagingPath, "publication");
    await writeSynced(record, `${key} ${id} ${checksum}`);
    await syncDirectory(stagingPath);
    await syncDirectory(root);
    const verified = await readCached(
      { path: stagingPath, checksum },
      identity,
    );
    // A repair can be superseded and its slot removed while we stage. A
    // successful link into that gap would not make this generation current.
    const latest = await lookup(root, key, identity);
    if (latest.slot !== slot && latest.current)
      return await readCached(latest.current, identity);
    try {
      await link(record, latest.slot);
      published = true;
    } catch (error) {
      const winner = await lookup(root, key, identity);
      if (winner.slot !== latest.slot && winner.current) {
        published = winner.current.path === stagingPath;
        return await readCached(winner.current, identity);
      }
      throw error;
    }
    await syncDirectory(root);
    // Cover the same race between the final lookup and link itself.
    const winner = await lookup(root, key, identity);
    if (!winner.current)
      throw winner.damage ?? new Error("Cache publication disappeared");
    return winner.current.path === stagingPath &&
      winner.current.checksum === checksum
      ? verified
      : await readCached(winner.current, identity);
  } finally {
    if (!published) {
      const remaining = await lstat(stagingPath);
      if (
        remaining.dev === owned.dev &&
        remaining.ino === owned.ino &&
        remaining.isDirectory()
      )
        await rm(stagingPath, { recursive: true, force: true });
    }
  }
}

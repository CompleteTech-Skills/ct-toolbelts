import { isUtf8 } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  link,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { join, posix, resolve, win32 } from "node:path";
import { nodeEventFiles } from "./session-events.ts";

export type BeltOrigin = "saved" | "imported";
export type ReadLibraryBelt = (
  text: string,
  origin: BeltOrigin,
) =>
  | { ok: true; belt: { name: string; version: string } }
  | { ok: false; problems: readonly unknown[] };
export type LibraryEntry = {
  id: string;
  origin: BeltOrigin;
  storedAt: string;
  name: string;
  version: string;
  text: string;
};
export type LibraryReadProblem = {
  field?: string;
  line?: number;
  message?: string;
  fix?: string;
};
export type DetailedLibraryListing = {
  entries: Omit<LibraryEntry, "text">[];
  unreadable: { file: string; origin?: BeltOrigin }[];
  rejected: {
    file: string;
    origin: BeltOrigin;
    problems: LibraryReadProblem[];
  }[];
};
export type PutResult =
  | { status: "stored"; entry: LibraryEntry }
  | { status: "exists"; entry: LibraryEntry }
  | { status: "invalid"; problems: readonly unknown[] };
export type ReplaceIfUnchangedResult = PutResult | { status: "changed" };

type FileHandle = {
  writeFile(data: string): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
};
export type LibraryFs = {
  chmod(path: string, mode: number): Promise<void>;
  lstat(
    path: string,
  ): Promise<{ isFile(): boolean; isSymbolicLink(): boolean }>;
  link(existingPath: string, newPath: string): Promise<void>;
  mkdir(
    path: string,
    options: { recursive: true; mode: number },
  ): Promise<unknown>;
  open(path: string, flags: "wx", mode: number): Promise<FileHandle>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readdir(path: string): Promise<string[]>;
  rename(oldPath: string, newPath: string): Promise<void>;
  rm(path: string, options: { force: true }): Promise<void>;
};

const defaultFs: LibraryFs = {
  chmod,
  lstat,
  link,
  mkdir,
  open,
  async readFile(path, encoding) {
    const bytes = await readFile(path);
    if (!isUtf8(bytes)) throw new UnreadableLibraryEntryError();
    return bytes.toString(encoding);
  },
  readdir,
  rename,
  rm,
};
const validId = /^[a-f0-9]{64}$/;
const LIST_READ_CONCURRENCY = 8;

export function libraryRoot(
  platform: string,
  env: Record<string, string | undefined>,
  home: string,
): string {
  let path: typeof posix | typeof win32;
  let base: string;
  if (platform === "linux") {
    path = posix;
    const xdg = env.XDG_DATA_HOME;
    base =
      xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".local", "share");
  } else if (platform === "darwin") {
    path = posix;
    base = path.join(home, "Library", "Application Support");
  } else if (platform === "win32") {
    path = win32;
    const local = env.LOCALAPPDATA;
    base =
      local && path.isAbsolute(local)
        ? local
        : path.join(home, "AppData", "Local");
  } else {
    throw new Error("Unsupported platform");
  }
  if (!home || !path.isAbsolute(home)) throw new Error("Home must be absolute");
  return path.join(base, "ct-toolbelts", "belts");
}

function beltId(origin: BeltOrigin, name: string): string {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function validOrigin(value: unknown): value is BeltOrigin {
  return value === "saved" || value === "imported";
}

class UnreadableLibraryEntryError extends Error {
  constructor(cause?: unknown) {
    super("Existing library entry is unreadable", { cause });
  }
}

/** A create-only put found an existing destination but could not read it. */
export class LibraryClaimReadError extends Error {
  readonly code?: string;

  constructor(cause?: unknown) {
    super(
      cause instanceof Error
        ? cause.message
        : "Existing library entry is unreadable",
      { cause },
    );
    // Preserve the filesystem diagnostics for callers of put.
    if (
      cause instanceof Error &&
      "code" in cause &&
      typeof cause.code === "string"
    ) {
      this.code = cause.code;
    }
  }
}

export function openBeltLibrary(o: {
  root: string;
  read: ReadLibraryBelt;
  now: () => Date;
  fs?: Partial<LibraryFs>;
}) {
  const root = resolve(o.root);
  const { read, now } = o;
  const fs: LibraryFs = { ...defaultFs, ...o.fs };
  const filePath = (id: string) => join(root, `${id}.json`);

  function parseEntry(id: string, content: string): LibraryEntry {
    try {
      const raw: unknown = JSON.parse(content);
      if (!raw || typeof raw !== "object" || Array.isArray(raw))
        throw new UnreadableLibraryEntryError();
      const record = raw as Record<string, unknown>;
      if (
        record.format !== 1 ||
        !validOrigin(record.origin) ||
        typeof record.storedAt !== "string" ||
        !Number.isFinite(Date.parse(record.storedAt)) ||
        new Date(record.storedAt).toISOString() !== record.storedAt ||
        typeof record.text !== "string"
      )
        throw new UnreadableLibraryEntryError();
      const parsed = read(record.text, record.origin);
      if (
        !parsed.ok ||
        typeof parsed.belt.name !== "string" ||
        typeof parsed.belt.version !== "string" ||
        beltId(record.origin, parsed.belt.name) !== id
      )
        throw new UnreadableLibraryEntryError();
      return {
        id,
        origin: record.origin,
        storedAt: record.storedAt,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text: record.text,
      };
    } catch (error) {
      throw new UnreadableLibraryEntryError(error);
    }
  }

  async function readEntryOrThrow(
    id: string,
  ): Promise<LibraryEntry | undefined> {
    if (!validId.test(id)) return undefined;
    const path = filePath(id);
    let content: string;
    try {
      const info = await fs.lstat(path);
      if (!info.isFile() || info.isSymbolicLink())
        throw new UnreadableLibraryEntryError();
      content = await fs.readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    return parseEntry(id, content);
  }

  async function readEntry(id: string): Promise<LibraryEntry | undefined> {
    try {
      return await readEntryOrThrow(id);
    } catch (error) {
      if (error instanceof UnreadableLibraryEntryError) return undefined;
      throw error;
    }
  }

  async function ensureRoot() {
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    await fs.chmod(root, 0o700);
  }

  async function readListedFiles(
    names: string[],
  ): Promise<{ name: string; id: string; content?: string }[]> {
    const files: { name: string; id: string; content?: string }[] = names
      .filter((name) => name.endsWith(".json"))
      .map((name) => ({ name, id: name.slice(0, -5) }));
    let nextIndex = 0;
    async function worker() {
      while (nextIndex < files.length) {
        const index = nextIndex;
        nextIndex += 1;
        const file = files[index];
        if (!file || !validId.test(file.id)) continue;
        try {
          const path = filePath(file.id);
          const info = await fs.lstat(path);
          if (!info.isFile() || info.isSymbolicLink()) continue;
          file.content = await fs.readFile(path, "utf8");
        } catch {
          // Each broken entry is reported by the listing API that consumes it.
        }
      }
    }
    const workerCount = Math.min(LIST_READ_CONCURRENCY, files.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return files;
  }

  async function writeEntry(
    id: string,
    origin: BeltOrigin,
    name: string,
    version: string,
    text: string,
    replace: boolean,
  ): Promise<PutResult> {
    const target = filePath(id);
    const entry: LibraryEntry = {
      id,
      origin,
      storedAt: now().toISOString(),
      name,
      version,
      text,
    };
    const temp = join(root, `.belt-${randomBytes(16).toString("hex")}.tmp`);
    await ensureRoot();
    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(temp, "wx", 0o600);
      await handle.writeFile(
        JSON.stringify({ format: 1, origin, storedAt: entry.storedAt, text }),
      );
      await handle.sync();
      await handle.close();
      handle = undefined;
      if (replace) {
        await fs.rename(temp, target);
        return { status: "stored", entry };
      }
      try {
        await fs.link(temp, target);
        return { status: "stored", entry };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        let existing: LibraryEntry | undefined;
        try {
          existing = await readEntryOrThrow(id);
        } catch (cause) {
          throw new LibraryClaimReadError(cause);
        }
        if (!existing) throw new LibraryClaimReadError();
        return { status: "exists", entry: existing };
      }
    } finally {
      if (handle) await handle.close().catch(() => undefined);
      await fs.rm(temp, { force: true }).catch(() => undefined);
    }
  }

  async function put(
    text: string,
    origin: BeltOrigin,
    putOptions: { replace?: boolean } = {},
  ): Promise<PutResult> {
    if (!validOrigin(origin)) throw new Error("Invalid belt origin");
    const parsed = read(text, origin);
    if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
    const { name, version } = parsed.belt;
    if (typeof name !== "string" || typeof version !== "string")
      return { status: "invalid", problems: ["Invalid belt identity"] };
    const id = beltId(origin, name);
    if (!putOptions.replace)
      return writeEntry(id, origin, name, version, text, false);
    await ensureRoot();
    return nodeEventFiles().withLock(filePath(id), () =>
      writeEntry(id, origin, name, version, text, true),
    );
  }

  async function replaceIfUnchanged(
    id: string,
    expectedText: string,
    text: string,
    origin: BeltOrigin,
  ): Promise<ReplaceIfUnchangedResult> {
    if (!validId.test(id)) return { status: "changed" };
    if (!validOrigin(origin)) throw new Error("Invalid belt origin");
    const next = read(text, origin);
    if (!next.ok || beltId(origin, next.belt.name) !== id) {
      return next.ok
        ? { status: "changed" }
        : { status: "invalid", problems: next.problems };
    }
    const { name, version } = next.belt;
    if (typeof name !== "string" || typeof version !== "string")
      return { status: "invalid", problems: ["Invalid belt identity"] };
    try {
      return await nodeEventFiles().withLock(filePath(id), async () => {
        const current = await readEntry(id);
        if (
          !current ||
          current.text !== expectedText ||
          current.origin !== origin
        )
          return { status: "changed" };
        return writeEntry(id, origin, name, version, text, true);
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { status: "changed" };
      throw error;
    }
  }

  async function list(): Promise<{
    entries: LibraryEntry[];
    unreadable: string[];
  }> {
    let names: string[];
    try {
      names = await fs.readdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { entries: [], unreadable: [] };
      throw error;
    }
    const files = await readListedFiles(names);
    const entries: LibraryEntry[] = [];
    const unreadable: string[] = [];
    for (const { name, id, content } of files) {
      if (!validId.test(id) || content === undefined) {
        unreadable.push(name);
        continue;
      }
      let entry: LibraryEntry | undefined;
      try {
        entry = parseEntry(id, content);
      } catch {
        entry = undefined;
      }
      if (entry) entries.push(entry);
      else unreadable.push(name);
    }
    entries.sort((a, b) =>
      a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    );
    unreadable.sort();
    return { entries, unreadable };
  }

  async function listDetailed(): Promise<DetailedLibraryListing> {
    let names: string[];
    try {
      names = await fs.readdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return { entries: [], unreadable: [], rejected: [] };
      throw error;
    }
    const entries: DetailedLibraryListing["entries"] = [];
    const unreadable: DetailedLibraryListing["unreadable"] = [];
    const rejected: DetailedLibraryListing["rejected"] = [];
    const files = await readListedFiles(names);
    for (const { name, id, content } of files) {
      if (!validId.test(id)) {
        unreadable.push({ file: name });
        continue;
      }
      if (content === undefined) {
        unreadable.push({ file: name });
        continue;
      }
      let record: Record<string, unknown>;
      try {
        const raw: unknown = JSON.parse(content);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          unreadable.push({ file: name });
          continue;
        }
        record = raw as Record<string, unknown>;
      } catch {
        unreadable.push({ file: name });
        continue;
      }

      const origin = validOrigin(record.origin) ? record.origin : undefined;
      if (
        record.format !== 1 ||
        !origin ||
        typeof record.storedAt !== "string" ||
        !Number.isFinite(Date.parse(record.storedAt)) ||
        new Date(record.storedAt).toISOString() !== record.storedAt ||
        typeof record.text !== "string"
      ) {
        unreadable.push({ file: name, ...(origin ? { origin } : {}) });
        continue;
      }

      let parsed: ReturnType<ReadLibraryBelt>;
      try {
        parsed = read(record.text, origin);
      } catch {
        unreadable.push({ file: name, origin });
        continue;
      }
      if (!parsed.ok) {
        const problems = parsed.problems.map((problem): LibraryReadProblem => {
          if (!problem || typeof problem !== "object") return {};
          const value = problem as Record<string, unknown>;
          return {
            ...(typeof value.field === "string" ? { field: value.field } : {}),
            ...(typeof value.line === "number" && Number.isFinite(value.line)
              ? { line: value.line }
              : {}),
            ...(typeof value.message === "string"
              ? { message: value.message }
              : {}),
            ...(typeof value.fix === "string" ? { fix: value.fix } : {}),
          };
        });
        rejected.push({ file: name, origin, problems });
        continue;
      }
      if (
        typeof parsed.belt.name !== "string" ||
        typeof parsed.belt.version !== "string" ||
        beltId(origin, parsed.belt.name) !== id
      ) {
        unreadable.push({ file: name, origin });
        continue;
      }
      entries.push({
        id,
        origin,
        storedAt: record.storedAt,
        name: parsed.belt.name,
        version: parsed.belt.version,
      });
    }
    entries.sort((a, b) =>
      a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    );
    unreadable.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    rejected.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    return { entries, unreadable, rejected };
  }

  return {
    put,
    list,
    listDetailed,
    get: readEntry,
    readOrThrow: readEntryOrThrow,
    replaceIfUnchanged,
  };
}

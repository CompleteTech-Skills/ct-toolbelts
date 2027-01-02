import { createHash, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  readlink,
  readFile,
  rename,
  symlink,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { retryWindowsFileOperation } from "./lock-file.ts";

export type ItemRef = { kind: "skill" | "tool" | "belt"; id: string };
export type LoadCause = "user" | "automatic";
export type NewSessionEvent =
  | { type: "load"; item: ItemRef; cause: LoadCause }
  | { type: "unload"; item: ItemRef }
  | { type: "use"; item: ItemRef }
  | { type: "round-end" };
export type SessionEvent = NewSessionEvent & { time: string; round: number };
export type EventFiles = {
  mkdir(path: string): Promise<void>;
  read(path: string): Promise<string | null>;
  append(path: string, text: string): Promise<void>;
  truncate(path: string, byteLength: number): Promise<void>;
  withLock<T>(path: string, action: () => Promise<T>): Promise<T>;
};

const kinds = ["skill", "tool", "belt"] as const;
const ownKeys = (value: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(value).length === expected.length &&
  expected.every((key) => Object.hasOwn(value, key));

function invalid(): never {
  throw new TypeError("Invalid session event");
}

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function copyItem(value: unknown): ItemRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (!ownKeys(source, ["kind", "id"])) invalid();
  const { kind, id } = source;
  if (
    typeof kind !== "string" ||
    !kinds.includes(kind as ItemRef["kind"]) ||
    typeof id !== "string" ||
    id.length === 0 ||
    id.length > 300 ||
    /[\s\u0000-\u001f\u007f-\u009f]/u.test(id)
  )
    invalid();
  return Object.freeze({ kind: kind as ItemRef["kind"], id });
}

function copyNewEvent(value: unknown): NewSessionEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (source.type === "round-end") {
    if (!ownKeys(source, ["type"])) invalid();
    return { type: "round-end" };
  }
  if (source.type === "load") {
    if (!ownKeys(source, ["type", "item", "cause"])) invalid();
    if (source.cause !== "user" && source.cause !== "automatic") invalid();
    return { type: "load", item: copyItem(source.item), cause: source.cause };
  }
  if (source.type === "unload" || source.type === "use") {
    if (!ownKeys(source, ["type", "item"])) invalid();
    const item = copyItem(source.item);
    return source.type === "unload"
      ? { type: "unload", item }
      : { type: "use", item };
  }
  return invalid();
}

function readStored(value: unknown): SessionEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const source = value as Record<string, unknown>;
  if (typeof source.type !== "string") invalid();
  const type = source.type;
  const expected =
    type === "round-end"
      ? ["type", "time", "round"]
      : type === "load"
        ? ["type", "item", "cause", "time", "round"]
        : type === "use" || type === "unload"
          ? ["type", "item", "time", "round"]
          : [];
  if (!expected.length || !ownKeys(source, expected)) invalid();
  const { time, round } = source;
  if (
    typeof time !== "string" ||
    !Number.isFinite(Date.parse(time)) ||
    new Date(time).toISOString() !== time
  )
    invalid();
  if (!Number.isSafeInteger(round) || (round as number) < 1) invalid();
  const base = { time, round: round as number };
  if (type === "round-end") return Object.freeze({ type, ...base });
  const item = copyItem(source.item);
  if (type === "load") {
    if (source.cause !== "user" && source.cause !== "automatic") invalid();
    return Object.freeze({ type, item, cause: source.cause, ...base });
  }
  return Object.freeze({ type: type as "use" | "unload", item, ...base });
}

export async function openSessionEvents(o: {
  root: string;
  sessionId: string;
  files: EventFiles;
  now: () => Date;
}): Promise<{
  record(e: NewSessionEvent): Promise<SessionEvent | null>;
  refresh(): Promise<readonly SessionEvent[]>;
  list(): readonly SessionEvent[];
}> {
  if (!isAbsolute(o.root))
    throw new TypeError("Session event root must be absolute");
  const root = resolve(o.root);
  const path = join(
    root,
    `${createHash("sha256").update(o.sessionId).digest("hex")}.jsonl`,
  );
  const { files, now } = o;
  await files.mkdir(root);
  type ReplayState = {
    fileText: string | null;
    prefixText: string;
    events: SessionEvent[];
    loaded: Set<string>;
    used: Set<string>;
    round: number;
  };

  let events: SessionEvent[] = [];
  let loaded = new Set<string>();
  let used = new Set<string>();
  let round = 1;
  let cachedPrefix = "";
  let cachedEvents: SessionEvent[] = [];
  let cachedLoaded = new Set<string>();
  let cachedUsed = new Set<string>();
  let cachedRound = 1;

  function publish(state: ReplayState) {
    events = state.events;
    loaded = state.loaded;
    used = state.used;
    round = state.round;
    if (state.prefixText.length === 0 || state.prefixText.endsWith("\n")) {
      cachedPrefix = state.prefixText;
      cachedEvents = state.events;
      cachedLoaded = state.loaded;
      cachedUsed = state.used;
      cachedRound = state.round;
    } else {
      cachedPrefix = "";
      cachedEvents = [];
      cachedLoaded = new Set<string>();
      cachedUsed = new Set<string>();
      cachedRound = 1;
    }
  }

  async function replay(): Promise<ReplayState> {
    let fileText = await files.read(path);
    if (fileText !== null && fileText.length > 0) {
      if (
        cachedPrefix.length > 0 &&
        fileText.endsWith("\n") &&
        fileText.startsWith(cachedPrefix)
      ) {
        const tail = fileText.slice(cachedPrefix.length);
        const restored = [...cachedEvents];
        const nextLoaded = new Set(cachedLoaded);
        const nextUsed = new Set(cachedUsed);
        let nextRound = cachedRound;
        if (tail.length > 0) {
          const lines = tail.split("\n");
          const newlyParsed: SessionEvent[] = [];
          for (let index = 0; index < lines.length - 1; index++) {
            if (!lines[index]) invalid();
            let parsed: unknown;
            try {
              parsed = JSON.parse(lines[index]);
            } catch {
              invalid();
            }
            newlyParsed.push(readStored(parsed));
          }
          for (const event of newlyParsed) {
            if (event.round !== nextRound) invalid();
            if (event.type === "load") nextLoaded.add(itemKey(event.item));
            if (event.type === "unload") nextLoaded.delete(itemKey(event.item));
            if (event.type === "use") {
              if (!nextLoaded.has(itemKey(event.item))) invalid();
              nextUsed.add(itemKey(event.item));
            }
            if (event.type === "round-end") nextRound++;
            restored.push(event);
          }
        }
        return {
          fileText,
          prefixText: fileText,
          events: restored,
          loaded: nextLoaded,
          used: nextUsed,
          round: nextRound,
        };
      }

      const restored: SessionEvent[] = [];
      const lines = fileText.split("\n");
      const hasTornLastLine = !fileText.endsWith("\n");
      const completeCount = hasTornLastLine
        ? lines.length - 1
        : lines.length - 1;
      for (let index = 0; index < completeCount; index++) {
        if (!lines[index]) invalid();
        let parsed: unknown;
        try {
          parsed = JSON.parse(lines[index]);
        } catch {
          invalid();
        }
        restored.push(readStored(parsed));
      }
      let truncatedPrefix: string | null = null;
      if (hasTornLastLine) {
        const last = lines.at(-1)!;
        try {
          restored.push(readStored(JSON.parse(last)));
        } catch (error) {
          if (error instanceof SyntaxError) {
            // Defer truncation until complete records pass state checks.
            truncatedPrefix = fileText.slice(0, fileText.lastIndexOf("\n") + 1);
          } else {
            throw error;
          }
        }
      }

      const nextLoaded = new Set<string>();
      const nextUsed = new Set<string>();
      let nextRound = 1;
      for (const event of restored) {
        if (event.round !== nextRound) invalid();
        if (event.type === "load") nextLoaded.add(itemKey(event.item));
        if (event.type === "unload") nextLoaded.delete(itemKey(event.item));
        if (event.type === "use") {
          if (!nextLoaded.has(itemKey(event.item))) invalid();
          nextUsed.add(itemKey(event.item));
        }
        if (event.type === "round-end") nextRound++;
      }

      if (truncatedPrefix !== null) {
        // Remove only the incomplete final fragment before any later append.
        await files.truncate(path, Buffer.byteLength(truncatedPrefix, "utf8"));
        fileText = truncatedPrefix;
      }

      return {
        fileText,
        prefixText: fileText.endsWith("\n") ? fileText : "",
        events: restored,
        loaded: nextLoaded,
        used: nextUsed,
        round: nextRound,
      };
    }

    return {
      fileText,
      prefixText: "",
      events: [],
      loaded: new Set<string>(),
      used: new Set<string>(),
      round: 1,
    };
  }
  const initial = await files.withLock(path, replay);
  publish(initial);

  let queue: Promise<void> = Promise.resolve();
  return {
    async record(input) {
      const event = copyNewEvent(input);
      const pending = queue.then(() =>
        files.withLock(path, async () => {
          const state = await replay();
          const fileText = state.fileText;
          let nextLoaded = state.loaded;
          let nextUsed = state.used;
          const key = "item" in event ? itemKey(event.item) : "";
          if (event.type === "use") {
            if (!state.loaded.has(key))
              throw new Error("Cannot use an item that is not loaded");
            if (state.used.has(key)) {
              publish(state);
              return null;
            }
          }
          const date = now();
          if (!(date instanceof Date) || !Number.isFinite(date.getTime()))
            invalid();
          const timestamp = date.toISOString();
          let stored: SessionEvent;
          if (event.type === "load")
            stored = {
              type: "load",
              item: event.item,
              cause: event.cause,
              time: timestamp,
              round: state.round,
            };
          else if (event.type === "round-end")
            stored = { type: "round-end", time: timestamp, round: state.round };
          else
            stored = {
              type: event.type,
              item: event.item,
              time: timestamp,
              round: state.round,
            };
          const needsSeparator =
            fileText !== null &&
            fileText.length > 0 &&
            !fileText.endsWith("\n");
          Object.freeze(stored);
          const serialized = `${needsSeparator ? "\n" : ""}${JSON.stringify(stored)}\n`;
          await files.append(path, serialized);
          nextLoaded = new Set(state.loaded);
          nextUsed = new Set(state.used);
          if (event.type === "load") nextLoaded.add(key);
          if (event.type === "unload") nextLoaded.delete(key);
          if (event.type === "use") nextUsed.add(key);
          const nextFileText = (fileText ?? "") + serialized;
          publish({
            fileText: nextFileText,
            prefixText: nextFileText,
            events: [...state.events, stored],
            loaded: nextLoaded,
            used: nextUsed,
            round: state.round + (event.type === "round-end" ? 1 : 0),
          });
          return stored;
        }),
      );
      queue = pending.then(
        () => undefined,
        () => undefined,
      );
      return pending;
    },
    async refresh() {
      const pending = queue.then(() =>
        files.withLock(path, async () => {
          const state = await replay();
          publish(state);
          return Object.freeze([...events]);
        }),
      );
      queue = pending.then(
        () => undefined,
        () => undefined,
      );
      return pending;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

const localLocks = new Map<string, Promise<void>>();

export function nodeEventFiles(
  openFile: typeof open = open,
  platform = process.platform,
  renameFile: typeof rename = rename,
  lockFiles: {
    link?: typeof link;
    readFile?: typeof readFile;
    unlink?: typeof unlink;
  } = {},
): EventFiles {
  const retry = <T>(operation: () => Promise<T>) =>
    retryWindowsFileOperation(operation, { platform });
  const {
    link: publish = link,
    readFile: readLockFile = readFile,
    unlink: remove = unlink,
  } = lockFiles;
  const linkFile = (from: string, to: string) => retry(() => publish(from, to));
  const unlinkFile = (path: string) => retry(() => remove(path));
  // Publish the owner atomically. Windows symlinks can require elevated
  // privileges, and macOS may expose a raced lock as a non-symlink to readlink,
  // so use a fully written file on the same volume on both platforms.
  async function createLock(owner: string, path: string) {
    if (platform !== "win32" && platform !== "darwin")
      return symlink(owner, path);
    const pending = join(dirname(path), `${randomUUID()}.tmp`);
    const handle = await retry(() => openFile(pending, "wx", 0o600));
    try {
      try {
        await handle.writeFile(owner);
      } finally {
        await handle.close();
      }
      await linkFile(pending, path);
    } catch (error) {
      await unlinkFile(pending);
      throw error;
    }
    try {
      await unlinkFile(pending);
    } catch (error) {
      // A failed acquisition must not leave a live owner blocking retries.
      await releaseLock(path, owner).catch(() => undefined);
      throw error;
    }
  }
  // macOS may have legacy symlink locks, so inspect the lock before reading it.
  const readOwner = async (path: string) => {
    if (platform === "darwin") {
      const info = await lstat(path);
      return info.isSymbolicLink()
        ? readlink(path)
        : readLockFile(path, "utf8");
    }
    return platform === "win32" ? readLockFile(path, "utf8") : readlink(path);
  };

  async function currentOwner(path: string) {
    try {
      return await retry(() => readOwner(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    }
  }

  async function releaseLock(path: string, owner: string) {
    try {
      // Check ownership again if deletion was delayed by a sharing violation.
      await retry(async () => {
        if ((await readOwner(path)) === owner) await remove(path);
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  return {
    async mkdir(path) {
      if (platform === "win32")
        throw new Error(
          "Session event root privacy cannot be verified on Windows",
        );
      await mkdir(path, { recursive: true, mode: 0o700 });
      const directory = await lstat(path);
      if (!directory.isDirectory())
        throw new Error("Session event root must be a directory");
      if ((directory.mode & 0o077) !== 0)
        throw new Error("Session event root must be private");
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      const handle = await openFile(path, "a", 0o600);
      try {
        await handle.chmod(0o600);
        await handle.appendFile(text, "utf8");
      } finally {
        await handle.close();
      }
    },
    async truncate(path, byteLength) {
      const handle = await openFile(path, "r+");
      try {
        await handle.chmod(0o600);
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    // Contenders wait for live owners and remove locks after the owner exits.
    async withLock(path, action) {
      const previous = localLocks.get(path) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      localLocks.set(path, current);
      await previous;
      try {
        const lock = `${path}.lock`;
        const recovery = `${lock}.recovery`;
        const owner = `${process.pid}:${randomUUID()}`;
        const pidIsAlive = (value: string) => {
          const pid = Number(value.split(":", 1)[0]);
          if (!Number.isSafeInteger(pid) || pid < 1) return false;
          try {
            process.kill(pid, 0);
            return true;
          } catch (error) {
            return (error as NodeJS.ErrnoException).code !== "ESRCH";
          }
        };
        const removeStaleLock = async (
          file: string,
          expectedOwner: string,
        ): Promise<boolean> => {
          const tombstone = `${file}.${randomUUID()}.stale`;
          try {
            await retry(() => renameFile(file, tombstone));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT")
              return false;
            throw error;
          }

          const tombstoneOwner = await currentOwner(tombstone);
          if (tombstoneOwner === expectedOwner && !pidIsAlive(tombstoneOwner)) {
            await unlinkFile(tombstone);
            return true;
          }

          // Restore with an exclusive hard link so a newly-created lock is
          // never replaced. Keep retrying until the slot is available.
          for (;;) {
            try {
              await linkFile(tombstone, file);
              await unlinkFile(tombstone);
              return false;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "EEXIST") {
                await new Promise((resolve) => setTimeout(resolve, 10));
                continue;
              }
              if ((error as NodeJS.ErrnoException).code === "ENOENT")
                return false;
              throw error;
            }
          }
        };
        let acquired = false;
        while (!acquired) {
          let recoveryOwner: string;
          for (;;) {
            recoveryOwner = `${process.pid}:${randomUUID()}`;
            try {
              await createLock(recoveryOwner, recovery);
              break;
            } catch (recoveryError) {
              if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST")
                throw recoveryError;
              const currentRecovery = await currentOwner(recovery);
              if (currentRecovery === undefined) continue;
              if (!pidIsAlive(currentRecovery)) {
                // The holder may have released the gate and exited since our read.
                if ((await currentOwner(recovery)) !== currentRecovery)
                  continue;
                // There is no gate protecting recovery-gate reclamation.
                // Removing it here would let two contenders move a live
                // replacement out of the way. Fail closed instead.
                throw new Error(
                  "Stale session recovery lock requires manual removal",
                );
              } else {
                await new Promise((resolve) => setTimeout(resolve, 10));
              }
            }
          }
          let liveOwner = false;
          try {
            // Lock creation and stale-owner validation share the recovery gate.
            // An owner read before the gate could become stale while waiting.
            try {
              await createLock(owner, lock);
              acquired = true;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EEXIST")
                throw error;
              const holder = await currentOwner(lock);
              if (holder !== undefined) {
                liveOwner = pidIsAlive(holder);
                if (!liveOwner) await removeStaleLock(lock, holder);
              }
            }
          } catch (error) {
            await releaseLock(recovery, recoveryOwner).catch(() => undefined);
            throw error;
          }
          try {
            await releaseLock(recovery, recoveryOwner);
          } catch (error) {
            // Roll back the primary lock if we cannot release the recovery gate.
            if (acquired) await releaseLock(lock, owner).catch(() => undefined);
            throw error;
          }
          if (liveOwner)
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        let result;
        try {
          result = await action();
        } catch (error) {
          await releaseLock(lock, owner).catch(() => undefined);
          throw error;
        }
        await releaseLock(lock, owner);
        return result;
      } finally {
        if (localLocks.get(path) === current) localLocks.delete(path);
        release();
      }
    },
  };
}

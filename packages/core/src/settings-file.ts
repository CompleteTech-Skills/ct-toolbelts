import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { retryWindowsFileOperation } from "./lock-file.ts";

export type SettingsFiles = {
  read(path: string): Promise<string | null>;
  replace(path: string, text: string): Promise<void>;
  withLock<T>(path: string, action: () => Promise<T>): Promise<T>;
};

export class SettingsFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsFileError";
  }
}

function requireAbsolutePath(path: string): string {
  if (!isAbsolute(path)) {
    throw new TypeError("Settings file path must be absolute");
  }
  return resolve(path);
}

function hasExactEnvelopeKeys(value: Record<string, unknown>): boolean {
  return (
    Object.keys(value).length === 2 &&
    Object.hasOwn(value, "format") &&
    Object.hasOwn(value, "value")
  );
}

export function openSettingsFile<T>(o: {
  path: string;
  files: SettingsFiles;
  check: (value: unknown) => T;
  empty: T;
}): {
  read(): Promise<T>;
  update(change: (current: T) => T): Promise<T>;
} {
  const path = requireAbsolutePath(o.path);

  function validate(raw: unknown): T {
    try {
      return o.check(raw);
    } catch {
      throw new SettingsFileError(`Invalid settings file: ${path}`);
    }
  }

  async function readCurrent(): Promise<T> {
    const text = await o.files.read(path);
    if (text === null) return structuredClone(o.empty);

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SettingsFileError(`Damaged settings file: ${path}`);
    }

    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !hasExactEnvelopeKeys(parsed as Record<string, unknown>) ||
      (parsed as Record<string, unknown>).format !== 1
    ) {
      throw new SettingsFileError(`Invalid settings file: ${path}`);
    }

    return validate((parsed as Record<string, unknown>).value);
  }

  return {
    read(): Promise<T> {
      return readCurrent();
    },
    update(change: (current: T) => T): Promise<T> {
      return o.files.withLock(path, async () => {
        const current = await readCurrent();
        const draft = change(current);
        const next = validate(draft);
        const text = `${JSON.stringify({ format: 1, value: next })}\n`;
        await o.files.replace(path, text);
        return next;
      });
    },
  };
}

const localLocks = new Map<string, Promise<void>>();

function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
}

async function refuseSymlink(path: string): Promise<void> {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) {
      throw new SettingsFileError(
        `Settings file must not be a symbolic link: ${path}`,
      );
    }
  } catch (error) {
    if (isErrno(error, "ENOENT")) return;
    throw error;
  }
}

export function nodeSettingsFiles(
  lockOptions: {
    makeLockDirectory?: (path: string) => Promise<void>;
    removeLockDirectory?: (path: string) => Promise<void>;
    platform?: NodeJS.Platform;
    delay?: (ms: number) => Promise<void>;
    delayMs?: number;
    maxTransientAttempts?: number;
  } = {},
): SettingsFiles {
  const makeLockDirectory =
    lockOptions.makeLockDirectory ?? ((path) => mkdir(path));
  const removeLockDirectory = lockOptions.removeLockDirectory ?? rmdir;
  const retryLockOperation = <T>(operation: () => Promise<T>) =>
    retryWindowsFileOperation(operation, lockOptions);
  return {
    async read(rawPath) {
      const path = requireAbsolutePath(rawPath);
      await refuseSymlink(path);
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (isErrno(error, "ENOENT")) return null;
        throw error;
      }
    },

    async replace(rawPath, text) {
      const path = requireAbsolutePath(rawPath);
      const dir = dirname(path);
      await mkdir(dir, { recursive: true });
      await refuseSymlink(path);

      const temp = join(
        dir,
        `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`,
      );
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(temp, "wx", 0o600);
        await handle.chmod(0o600);
        await handle.writeFile(text, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        await refuseSymlink(path);
        await rename(temp, path);
      } catch (error) {
        if (handle) {
          await handle.close().catch(() => undefined);
        }
        await unlink(temp).catch(() => undefined);
        throw error;
      }
    },

    async withLock(rawPath, action) {
      const path = requireAbsolutePath(rawPath);
      const previous = localLocks.get(path) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolveLock) => {
        release = resolveLock;
      });
      localLocks.set(path, current);
      await previous;
      try {
        await mkdir(dirname(path), { recursive: true });
        const lock = `${path}.lock`;
        try {
          await retryLockOperation(() => makeLockDirectory(lock));
        } catch (error) {
          if (isErrno(error, "EEXIST")) {
            throw new SettingsFileError(`Settings file is locked: ${path}`);
          }
          throw error;
        }
        let result: unknown;
        let actionError: unknown;
        let actionFailed = false;
        try {
          result = await action();
        } catch (error) {
          actionFailed = true;
          actionError = error;
        }

        let cleanupError: unknown;
        let cleanupFailed = false;
        try {
          await retryLockOperation(() => removeLockDirectory(lock));
        } catch (error) {
          cleanupFailed = true;
          cleanupError = error;
        }
        if (actionFailed) throw actionError;
        if (cleanupFailed) throw cleanupError;
        return result as Awaited<ReturnType<typeof action>>;
      } finally {
        if (localLocks.get(path) === current) localLocks.delete(path);
        release();
      }
    },
  };
}

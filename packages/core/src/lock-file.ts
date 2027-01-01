const { open } = process.getBuiltinModule("node:fs/promises");
const { setTimeout: delay } = process.getBuiltinModule("node:timers/promises");

const WINDOWS_TRANSIENT_LOCK_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

export interface LockFileHandle {
  close(): Promise<void>;
}

export interface LockFileOptions {
  /** Filesystem open function. Defaults to `node:fs/promises.open`. */
  open?: (path: string, flags: "wx", mode: number) => Promise<LockFileHandle>;
  /** Target platform. Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /** Delay function in milliseconds. Defaults to `node:timers/promises.setTimeout`. */
  delay?: (ms: number) => Promise<void>;
  /** File mode passed to `open`. Defaults to `0o600`. */
  mode?: number;
  /** Maximum retries on `EEXIST`. Defaults to `500` (~5s at 10ms). */
  maxAttempts?: number;
  /** Maximum retries on Windows transient delete errors. Defaults to `20` (~200ms at 10ms). */
  maxTransientAttempts?: number;
  /** Delay between retries in milliseconds. Defaults to `10`. */
  delayMs?: number;
  /** Optional hook run after `EEXIST` before waiting for the next attempt. */
  onExist?: () => Promise<void>;
}

export function isWindowsTransientLockError(
  error: unknown,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") return false;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && WINDOWS_TRANSIENT_LOCK_CODES.has(code);
}

/** Retry a single file operation while Windows finishes releasing a handle. */
export async function retryWindowsFileOperation<T>(
  operation: () => Promise<T>,
  options: Pick<
    LockFileOptions,
    "platform" | "delay" | "delayMs" | "maxTransientAttempts"
  > = {},
): Promise<T> {
  const wait = options.delay ?? delay;
  const limit = options.maxTransientAttempts ?? 20;
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (
        attempt >= limit ||
        !isWindowsTransientLockError(error, options.platform)
      )
        throw error;
      await wait(options.delayMs ?? 10);
    }
  }
}

/**
 * Open an exclusive lock file with `"wx"`.
 *
 * On Windows, another process deleting the lock file can briefly make `open`
 * fail with `EPERM`, `EBUSY`, or `EACCES` instead of `EEXIST`. Retry those
 * codes briefly on `win32` while leaving real missing permissions to fail
 * quickly with the original error.
 */
export async function openLockFile(
  path: string,
  options: LockFileOptions = {},
): Promise<LockFileHandle> {
  const openFile = options.open ?? open;
  const platform = options.platform ?? process.platform;
  const wait = options.delay ?? delay;
  const mode = options.mode ?? 0o600;
  const maxAttempts = options.maxAttempts ?? 500;
  const maxTransientAttempts = options.maxTransientAttempts ?? 20;
  const delayMs = options.delayMs ?? 10;
  let existAttempts = 0;
  let transientAttempts = 0;

  for (;;) {
    try {
      return await openFile(path, "wx", mode);
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "EEXIST") {
        if (existAttempts >= maxAttempts) throw error;
        existAttempts += 1;
        if (options.onExist) await options.onExist();
      } else if (isWindowsTransientLockError(error, platform)) {
        if (transientAttempts >= maxTransientAttempts) throw error;
        transientAttempts += 1;
      } else {
        throw error;
      }
      await wait(delayMs);
    }
  }
}

const { open } = process.getBuiltinModule("node:fs/promises");
const { setTimeout: delay } = process.getBuiltinModule("node:timers/promises");

const WINDOWS_TRANSIENT_LOCK_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const MAX_TIMER_MS = 2_147_483_647;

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
  /** Retries on `EEXIST`. A non-negative safe integer, default `500` (~5s at 10ms). */
  maxAttempts?: number;
  /** Retries on Windows transient delete errors. A non-negative safe integer, default `20` (~200ms at 10ms). */
  maxTransientAttempts?: number;
  /** Whole milliseconds between retries, from 1 to 2,147,483,647. Defaults to `10`. */
  delayMs?: number;
  /** Optional hook run after `EEXIST` before waiting for the next attempt. */
  onExist?: () => Promise<void>;
}

type WindowsRetryOptions = Pick<
  LockFileOptions,
  "platform" | "delay" | "delayMs" | "maxTransientAttempts"
>;

function validateRetryCount(name: string, count: number): void {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
}

function windowsRetrySettings(options: WindowsRetryOptions) {
  const { maxTransientAttempts = 20, delayMs = 10 } = options;
  validateRetryCount("maxTransientAttempts", maxTransientAttempts);
  if (!Number.isInteger(delayMs) || delayMs < 1 || delayMs > MAX_TIMER_MS) {
    throw new RangeError(
      `delayMs must be an integer between 1 and ${MAX_TIMER_MS}`,
    );
  }
  return {
    maxTransientAttempts,
    delayMs,
    platform: options.platform ?? process.platform,
    wait: options.delay ?? delay,
  };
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
  options: WindowsRetryOptions = {},
): Promise<T> {
  const { maxTransientAttempts, delayMs, platform, wait } =
    windowsRetrySettings(options);
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (
        attempt >= maxTransientAttempts ||
        !isWindowsTransientLockError(error, platform)
      )
        throw error;
      await wait(delayMs);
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
  const { maxAttempts = 500 } = options;
  validateRetryCount("maxAttempts", maxAttempts);
  const { maxTransientAttempts, delayMs, platform, wait } =
    windowsRetrySettings(options);
  const openFile = options.open ?? open;
  const mode = options.mode ?? 0o600;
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

import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

export type LockedUpdateOptions = {
  /** A lock that is older than this was left by a program that stopped. */
  staleMs?: number;
  /** How long to wait for another program's save. */
  waitMs?: number;
};

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Windows refuses a rename for a moment while another program reads the file. */
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);
const HELD = new Set([...BUSY, "ENOTEMPTY", "EEXIST", "ENOTDIR"]);

const ignoring = async (work: Promise<unknown>, codes: readonly string[]) => {
  try {
    await work;
  } catch (error) {
    if (!codes.includes(codeOf(error))) throw error;
  }
};
const GONE = ["ENOENT"];
const NOT_EMPTY = ["ENOENT", "ENOTEMPTY", "EEXIST", ...BUSY];

/** Removes what stopped programs left in the lock, and nothing that is newer. */
async function clearStale(lock: string, staleMs: number): Promise<void> {
  const old = async (path: string) => {
    try {
      const info = await lstat(path);
      return Date.now() - info.mtimeMs > staleMs ? info : undefined;
    } catch (error) {
      if (codeOf(error) === "ENOENT") return undefined;
      throw error;
    }
  };
  let holders: string[];
  try {
    holders = await readdir(lock);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return;
    if (codeOf(error) !== "ENOTDIR") throw error;
    // Earlier versions used a plain file as the lock.
    if ((await old(lock))?.isFile()) await ignoring(unlink(lock), GONE);
    return;
  }
  // Each holder has a name of its own, so this can't hit a newer one.
  for (const holder of holders)
    if (await old(join(lock, holder)))
      await ignoring(unlink(join(lock, holder)), [...GONE, ...BUSY]);
  // This only works while nobody holds the lock.
  await ignoring(rmdir(lock), NOT_EMPTY);
}

/**
 * Reads a file, changes it and replaces it, while other programs do the same.
 *
 * The lock is a folder that holds one file, named after its holder. The new
 * content goes into that file, and moving it over the old one is the save. So a
 * holder that lost the lock, after the computer slept for example, has nothing
 * left to move: checking the lock and replacing the file are one step. It then
 * starts again from what is saved by now.
 */
export async function lockedUpdate(
  path: string,
  change: (text: string | undefined) => string | Promise<string>,
  { staleMs = 10_000, waitMs = 20_000 }: LockedUpdateOptions = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  const until = Date.now() + waitMs;
  for (;;) {
    const holder = randomUUID();
    const mine = join(lock, holder);
    const waiting = `${lock}.${holder}`;
    try {
      await mkdir(waiting, { mode: 0o700 });
      await writeFile(join(waiting, holder), "", { mode: 0o600, flag: "wx" });
      for (;;) {
        // The age counts from now, not from when the waiting began.
        await utimes(join(waiting, holder), new Date(), new Date());
        try {
          await rename(waiting, lock);
          break;
        } catch (error) {
          if (!HELD.has(codeOf(error))) throw error;
        }
        if (Date.now() > until)
          throw new Error(
            "Another program is still saving. Nothing was saved. Try again.",
          );
        await clearStale(lock, staleMs);
        await pause(10 + Math.random() * 20);
      }

      let text: string | undefined;
      try {
        text = await readFile(path, "utf8");
      } catch (error) {
        if (codeOf(error) !== "ENOENT") throw error;
      }
      const next = await change(text);
      try {
        // "r+" never creates the file, so a lost lock stays lost.
        await writeFile(mine, next, { flag: "r+" });
        for (;;) {
          try {
            await rename(mine, path);
            return;
          } catch (error) {
            if (!BUSY.has(codeOf(error)) || Date.now() > until) throw error;
            await pause(10);
          }
        }
      } catch (error) {
        if (codeOf(error) !== "ENOENT") throw error;
        if (Date.now() > until)
          throw new Error(
            "Saving took too long. Nothing was saved. Try again.",
          );
      }
    } finally {
      await rm(waiting, { recursive: true, force: true });
      await ignoring(unlink(mine), [...GONE, "ENOTDIR", ...BUSY]);
      await ignoring(rmdir(lock), [...NOT_EMPTY, "ENOTDIR"]);
    }
  }
}

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { retryWindowsFileOperation } from "../../core/src/lock-file.ts";

export type LoadedItem =
  | { kind: "skill"; name: string; shown: string }
  | { kind: "tool"; server: string; name: string; shown: string };
export type SessionState = {
  loads: Record<string, LoadedItem[]>;
  inContext: Record<
    string,
    { kind: "skill" | "tool"; name: string; tokens: number }
  >;
  contextParts?: Record<string, Record<string, number>>;
  contextPartsUnit?: "characters";
};
const emptyState = (): SessionState => ({ loads: {}, inContext: {} });
const record = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === "object" && !Array.isArray(x);
const tokens = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && x >= 0;
const kind = (x: unknown) => x === "skill" || x === "tool";
function validate(x: unknown): asserts x is SessionState {
  if (
    !record(x) ||
    !record(x.loads) ||
    !record(x.inContext) ||
    !Object.values(x.loads).every(
      (v) =>
        Array.isArray(v) &&
        v.every(
          (item) =>
            record(item) &&
            kind(item.kind) &&
            typeof item.name === "string" &&
            typeof item.shown === "string" &&
            (item.kind !== "tool" ||
              (typeof item.server === "string" &&
                /^[A-Za-z0-9_.-]+$/.test(item.server) &&
                /^[A-Za-z0-9_.-]+$/.test(item.name))),
        ),
    ) ||
    !Object.values(x.inContext).every(
      (v) =>
        record(v) &&
        kind(v.kind) &&
        typeof v.name === "string" &&
        tokens(v.tokens),
    ) ||
    (x.contextPartsUnit !== undefined && x.contextPartsUnit !== "characters") ||
    (x.contextParts !== undefined &&
      (!record(x.contextParts) ||
        !Object.values(x.contextParts).every(
          (v) => record(v) && Object.values(v).every(tokens),
        )))
  )
    throw new Error("invalid session state");

  const state = x as SessionState;
  for (const [key, entry] of Object.entries(state.inContext)) {
    if (
      (entry.kind === "skill" && key !== `skill:${entry.name}`) ||
      (entry.kind === "tool" &&
        (key !== `tool:${entry.name}` ||
          !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(entry.name)))
    )
      throw new Error("invalid session state");
  }

  if (state.contextParts !== undefined) {
    for (const [key, parts] of Object.entries(state.contextParts)) {
      const entry = state.inContext[key];
      if (
        !entry ||
        entry.kind !== "skill" ||
        key !== `skill:${entry.name}` ||
        !Object.keys(parts).length
      )
        throw new Error("invalid session state");
    }
  }
}
export async function openSession(
  root: string,
  sessionId: string,
): Promise<{ state: SessionState; save(): Promise<void> }> {
  const id = createHash("sha256").update(sessionId).digest("hex");
  const path = join(root, `${id}.json`);
  let state = emptyState();
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    validate(parsed);
    state = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return {
    state,
    async save() {
      await mkdir(root, { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(state), { flag: "wx" });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    },
  };
}

type LockOwner = { pid: number; startedAt: string; heartbeatAt: number };

export async function writeLockOwner(
  lock: string,
  owner: LockOwner,
  renameFile: typeof rename = rename,
): Promise<void> {
  const temporary = join(lock, `owner.${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(owner), { flag: "wx" });
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await renameFile(temporary, join(lock, "owner.json"));
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if ((code !== "EPERM" && code !== "EACCES") || attempt >= 4)
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readLockOwner(
  lock: string,
  readOwner: (path: string) => Promise<string> = (path) =>
    readFile(path, "utf8"),
): Promise<LockOwner | undefined> {
  const path = join(lock, "owner.json");
  for (let attempt = 0; ; attempt += 1) {
    try {
      const value: unknown = JSON.parse(await readOwner(path));
      if (
        !record(value) ||
        !Number.isSafeInteger(value.pid) ||
        (value.pid as number) <= 0 ||
        typeof value.startedAt !== "string" ||
        typeof value.heartbeatAt !== "number" ||
        !Number.isFinite(value.heartbeatAt)
      )
        throw new Error(`invalid owner record in session lock ${lock}`);
      return {
        pid: value.pid as number,
        startedAt: value.startedAt,
        heartbeatAt: value.heartbeatAt,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return undefined;
      if ((code !== "EPERM" && code !== "EACCES") || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    throw error;
  }
}

export type SessionLockOptions = {
  mkdir?: typeof mkdir;
  rm?: typeof rm;
  stat?: typeof stat;
  rename?: typeof rename;
  readFile?: (path: string) => Promise<string>;
  platform?: NodeJS.Platform;
  delay?: (ms: number) => Promise<void>;
  delayMs?: number;
  maxTransientAttempts?: number;
};

export async function withSession<T>(
  root: string,
  sessionId: string,
  fn: (session: Awaited<ReturnType<typeof openSession>>) => Promise<T>,
  options: SessionLockOptions = {},
): Promise<T> {
  await mkdir(root, { recursive: true });
  const mkdirDir = options.mkdir ?? mkdir;
  const removeDir = options.rm ?? rm;
  const statPath = options.stat ?? stat;
  const renameFile = options.rename ?? rename;
  const readOwner =
    options.readFile ?? ((path: string) => readFile(path, "utf8"));
  const delayMs = options.delayMs ?? 10;
  const wait =
    options.delay ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const retryOptions = {
    platform: options.platform,
    delay: wait,
    delayMs,
    maxTransientAttempts: options.maxTransientAttempts,
  };
  const retry = <R>(operation: () => Promise<R>) =>
    retryWindowsFileOperation(operation, retryOptions);
  const id = createHash("sha256").update(sessionId).digest("hex");
  const lock = join(root, `${id}.lock`);
  const owner: LockOwner = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    heartbeatAt: Date.now(),
  };
  let ownerlessSince: number | undefined;
  for (;;) {
    try {
      await retry(() => mkdirDir(lock));
      break;
    } catch (error) {
      if (!(await isSessionLockContention(error, lock, statPath))) throw error;
      const current = await readLockOwner(lock, readOwner);
      if (current && !processExists(current.pid)) {
        throw new Error(
          `stale session lock ${lock} owned by pid ${current.pid} since ${current.startedAt}`,
        );
      }
      if (current && Date.now() - current.heartbeatAt > 30_000) {
        throw new Error(
          `stale session lock ${lock} owned by pid ${current.pid} since ${current.startedAt}; heartbeat expired`,
        );
      }
      if (!current) {
        ownerlessSince ??= Date.now();
        if (Date.now() - ownerlessSince >= 1000)
          throw new Error(`session lock ${lock} has no readable owner record`);
      } else {
        ownerlessSince = undefined;
      }
      await wait(delayMs);
    }
  }
  try {
    await writeLockOwner(lock, owner, renameFile);
  } catch (error) {
    await retry(() => removeDir(lock, { recursive: true, force: true }));
    throw error;
  }
  let heartbeat = Promise.resolve();
  const heartbeatTimer = setInterval(() => {
    heartbeat = heartbeat
      .then(() =>
        writeLockOwner(lock, { ...owner, heartbeatAt: Date.now() }, renameFile),
      )
      .catch(() => undefined);
  }, 5000);
  try {
    return await fn(await openSession(root, sessionId));
  } finally {
    clearInterval(heartbeatTimer);
    await heartbeat;
    try {
      await retry(() => removeDir(lock, { recursive: true, force: true }));
    } catch (error) {
      throw new Error(`could not release session lock ${lock}`, {
        cause: error,
      });
    }
  }
}

export async function isSessionLockContention(
  error: unknown,
  lock: string,
  statPath: typeof stat = stat,
): Promise<boolean> {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "EEXIST") return true;
  if (code !== "EPERM") return false;
  try {
    return (await statPath(lock)).isDirectory();
  } catch {
    return false;
  }
}

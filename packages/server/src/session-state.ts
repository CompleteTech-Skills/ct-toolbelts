import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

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

// Directory creation is atomic across processes, but a crash leaves the lock behind.
// The timeout also rejects a healthy holder that runs longer than ten seconds.
// Crash recovery needs a reliable cross-process ownership primitive.
export async function withSession<T>(
  root: string,
  sessionId: string,
  fn: (session: Awaited<ReturnType<typeof openSession>>) => Promise<T>,
): Promise<T> {
  await mkdir(root, { recursive: true });
  const id = createHash("sha256").update(sessionId).digest("hex");
  const lock = join(root, `${id}.lock`);
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline) throw new Error("session lock timeout");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  try {
    return await fn(await openSession(root, sessionId));
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

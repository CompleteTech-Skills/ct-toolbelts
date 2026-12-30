import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type LoadedItem = {
  kind: "skill" | "tool";
  name: string;
  shown: string;
};
export type SessionState = {
  loads: Record<string, LoadedItem[]>;
  inContext: Record<
    string,
    { kind: "skill" | "tool"; name: string; tokens: number }
  >;
};

const emptyState = (): SessionState => ({ loads: {}, inContext: {} });

export async function openSession(
  root: string,
  sessionId: string,
): Promise<{ state: SessionState; save(): Promise<void> }> {
  const id = createHash("sha256").update(sessionId).digest("hex");
  const path = join(root, `${id}.json`);
  let state = emptyState();
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("invalid session state");
    const value = parsed as Partial<SessionState>;
    if (
      !value.loads ||
      typeof value.loads !== "object" ||
      Array.isArray(value.loads) ||
      !value.inContext ||
      typeof value.inContext !== "object" ||
      Array.isArray(value.inContext)
    )
      throw new Error("invalid session state");
    state = value as SessionState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return {
    state,
    async save() {
      await mkdir(root, { recursive: true });
      const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temporary, JSON.stringify(state), { flag: "wx" });
      await rename(temporary, path);
    },
  };
}

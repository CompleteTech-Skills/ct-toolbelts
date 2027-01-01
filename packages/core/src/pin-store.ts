import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { nodeCacheFile, type CacheFile } from "./search-cache.ts";

export type PinAgent = "claude-code" | "codex" | "antigravity" | "pi";

export type SavedPin = {
  belt: string;
  agent: PinAgent;
  project: string | null;
};

export type PinStore = {
  pin(o: {
    belt: string;
    project: string | null;
    madeIn: PinAgent;
    alsoIn?: readonly PinAgent[];
  }): Promise<SavedPin[]>;
  unpin(pin: SavedPin): Promise<boolean>;
  list(): Promise<SavedPin[]>;
  forSession(agent: PinAgent, project: string | null): Promise<string[]>;
};

type PinFileState = {
  format: 1;
  pins: SavedPin[];
};

const VALID_AGENTS = new Set<string>([
  "claude-code",
  "codex",
  "antigravity",
  "pi",
]);

const INVALID_BELT_CHARS = /[\s\u0000-\u001f\u007f-\u009f]/;

function assertAgent(value: unknown): asserts value is PinAgent {
  if (typeof value !== "string" || !VALID_AGENTS.has(value)) {
    throw new TypeError(`Unknown agent: ${String(value)}`);
  }
}

function assertBelt(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 200 ||
    INVALID_BELT_CHARS.test(value)
  ) {
    throw new TypeError(
      "belt must be 1 to 200 characters with no spaces or control characters",
    );
  }
}

function normalizeProject(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.includes("\0") || !isAbsolute(value)) {
    throw new TypeError("project must be null or an absolute path");
  }
  return resolve(value);
}

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  if (process.platform === "win32") {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function samePin(a: SavedPin, b: SavedPin): boolean {
  return (
    a.belt === b.belt &&
    a.agent === b.agent &&
    sameProject(a.project, b.project)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseState(text: string | undefined): PinFileState {
  if (text === undefined) return { format: 1, pins: [] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TypeError("Pin settings file is damaged");
  }
  if (
    !isPlainObject(value) ||
    value.format !== 1 ||
    !Array.isArray(value.pins)
  ) {
    throw new TypeError("Pin settings file has an unknown format");
  }
  const pins: SavedPin[] = [];
  for (const entry of value.pins) {
    if (!isPlainObject(entry)) {
      throw new TypeError("Pin settings file is damaged");
    }
    const { belt, agent, project } = entry;
    try {
      assertBelt(belt);
      assertAgent(agent);
      const normalized = normalizeProject(project);
      pins.push({ belt, agent, project: normalized });
    } catch {
      throw new TypeError("Pin settings file is damaged");
    }
  }
  return { format: 1, pins };
}

function hasAgentsSegment(resolvedPath: string): boolean {
  const segments = resolvedPath.split(sep);
  return segments.some((segment) =>
    process.platform === "win32"
      ? segment.toLowerCase() === ".agents"
      : segment === ".agents",
  );
}

function isInsideOrSame(target: string, root: string): boolean {
  const rel = relative(root, target);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  );
}

export function nodePinFile(
  settingsRoot: string,
  projectRoot: string | null,
): CacheFile {
  if (
    typeof settingsRoot !== "string" ||
    settingsRoot.includes("\0") ||
    !isAbsolute(settingsRoot)
  ) {
    throw new TypeError("settingsRoot must be an absolute path");
  }
  const resolvedSettings = resolve(settingsRoot);
  if (hasAgentsSegment(resolvedSettings)) {
    throw new TypeError("settingsRoot must not contain a .agents path segment");
  }
  if (projectRoot !== null) {
    if (
      typeof projectRoot !== "string" ||
      projectRoot.includes("\0") ||
      !isAbsolute(projectRoot)
    ) {
      throw new TypeError("projectRoot must be null or an absolute path");
    }
    const resolvedProject = resolve(projectRoot);
    if (isInsideOrSame(resolvedSettings, resolvedProject)) {
      throw new TypeError("settingsRoot must not lie inside projectRoot");
    }
  }
  return nodeCacheFile(join(resolvedSettings, "pins.json"));
}

export function openPinStore(file: CacheFile): PinStore {
  let queue: Promise<void> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = queue.then(() =>
      file.withLock ? file.withLock(operation) : operation(),
    );
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function readState(): Promise<PinFileState> {
    const pendingEdits = queue;
    await pendingEdits;
    return parseState(await file.read());
  }

  return {
    async pin(o) {
      if (!isPlainObject(o)) {
        throw new TypeError("pin options must be an object");
      }
      assertBelt(o.belt);
      const project = normalizeProject(o.project);
      assertAgent(o.madeIn);
      const agents: PinAgent[] = [o.madeIn];
      if (o.alsoIn !== undefined) {
        if (!Array.isArray(o.alsoIn)) {
          throw new TypeError("alsoIn must be an array of agents");
        }
        for (const extra of o.alsoIn) {
          assertAgent(extra);
          if (!agents.includes(extra)) {
            agents.push(extra);
          }
        }
      }
      const requested: SavedPin[] = agents.map((agent) => ({
        belt: o.belt,
        agent,
        project,
      }));
      return enqueue(async () => {
        const state = parseState(await file.read());
        let changed = false;
        for (const item of requested) {
          if (!state.pins.some((existing) => samePin(existing, item))) {
            state.pins.push({ ...item });
            changed = true;
          }
        }
        if (changed) {
          await file.replace(JSON.stringify(state));
        }
        return requested.map((item) => ({ ...item }));
      });
    },

    async unpin(pin) {
      if (!isPlainObject(pin)) {
        throw new TypeError("pin must be an object");
      }
      assertBelt(pin.belt);
      assertAgent(pin.agent);
      const target: SavedPin = {
        belt: pin.belt,
        agent: pin.agent,
        project: normalizeProject(pin.project),
      };
      return enqueue(async () => {
        const state = parseState(await file.read());
        const next = state.pins.filter(
          (existing) => !samePin(existing, target),
        );
        if (next.length === state.pins.length) return false;
        await file.replace(JSON.stringify({ format: 1, pins: next }));
        return true;
      });
    },

    async list() {
      const state = await readState();
      return state.pins.map((item) => ({ ...item }));
    },

    async forSession(agent, project) {
      assertAgent(agent);
      const normalizedProject = normalizeProject(project);
      const state = await readState();
      const seen = new Set<string>();
      const result: string[] = [];
      for (const item of state.pins) {
        if (item.agent !== agent) continue;
        if (
          item.project !== null &&
          !sameProject(item.project, normalizedProject)
        ) {
          continue;
        }
        if (!seen.has(item.belt)) {
          seen.add(item.belt);
          result.push(item.belt);
        }
      }
      return result;
    },
  };
}

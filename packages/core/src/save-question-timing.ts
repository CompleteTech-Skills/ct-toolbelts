import { createHash } from "node:crypto";
import type { CacheFile } from "./search-cache.ts";
import type { ItemRef, SessionEvent } from "./session-events.ts";

export type SaveReason =
  | "ask"
  | "too-early"
  | "too-few"
  | "already-asked"
  | "opted-out"
  | "memory-unreadable";

export type SaveDecision = {
  ask: boolean;
  items: ItemRef[];
  reason: SaveReason;
};

export type SaveClaimResult =
  | { claimed: true }
  | {
      claimed: false;
      reason: Extract<
        SaveReason,
        "already-asked" | "opted-out" | "memory-unreadable"
      >;
    };

export type SaveMemory = {
  shouldAsk(o: {
    project: string;
    events: readonly SessionEvent[];
    beltItems: readonly ItemRef[];
    afterRounds?: number;
  }): Promise<SaveDecision>;
  markAsked(project: string, items: readonly ItemRef[]): Promise<void>;
  claimAsk?(
    project: string,
    items: readonly ItemRef[],
  ): Promise<SaveClaimResult>;
  optOut(project: string): Promise<void>;
};

type ProjectMemory = {
  optedOut: boolean;
  asked: string[];
};

type MemoryState = {
  format: 1;
  projects: Record<string, ProjectMemory>;
};

const sha256Pattern = /^[0-9a-f]{64}$/;
const fileQueues = new WeakMap<CacheFile, Promise<void>>();

function runWithFileQueue<T>(
  file: CacheFile,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = fileQueues.get(file) ?? Promise.resolve();
  const task = previous.then(() =>
    file.withLock ? file.withLock(operation) : operation(),
  );
  const tail = task.then(
    () => undefined,
    () => undefined,
  );
  fileQueues.set(file, tail);
  void tail.then(() => {
    if (fileQueues.get(file) === tail) {
      fileQueues.delete(file);
    }
  });
  return task;
}

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

export function compareItems(a: ItemRef, b: ItemRef): number {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function projectKey(project: string): string {
  return sha256(project);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyMemory(): MemoryState {
  return { format: 1, projects: Object.create(null) };
}

function parseMemory(text: string | undefined): MemoryState | null {
  if (text === undefined) return emptyMemory();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const topKeys = Object.keys(parsed);
  if (
    topKeys.length !== 2 ||
    parsed.format !== 1 ||
    !isPlainObject(parsed.projects)
  ) {
    return null;
  }

  const projects: Record<string, ProjectMemory> = Object.create(null);
  for (const [hash, rawEntry] of Object.entries(parsed.projects)) {
    if (!sha256Pattern.test(hash) || !isPlainObject(rawEntry)) return null;
    const entryKeys = Object.keys(rawEntry);
    if (
      entryKeys.length !== 2 ||
      typeof rawEntry.optedOut !== "boolean" ||
      !Array.isArray(rawEntry.asked)
    ) {
      return null;
    }
    const asked: string[] = [];
    const seen = new Set<string>();
    for (const key of rawEntry.asked) {
      if (typeof key !== "string" || !sha256Pattern.test(key)) return null;
      if (!seen.has(key)) {
        seen.add(key);
        asked.push(key);
      }
    }
    projects[hash] = { optedOut: rawEntry.optedOut, asked };
  }
  return { format: 1, projects };
}

/** Replay session events and return user-added skills/tools not in beltItems, sorted by kind then id. */
export function addedItems(
  events: readonly SessionEvent[],
  beltItems: readonly ItemRef[],
): ItemRef[] {
  const excluded = new Set<string>(beltItems.map(itemKey));
  const added = new Map<string, ItemRef>();
  for (const event of events) {
    if (event.type === "load") {
      if (event.cause !== "user") continue;
      if (event.item.kind !== "skill" && event.item.kind !== "tool") continue;
      const key = itemKey(event.item);
      if (excluded.has(key)) continue;
      if (!added.has(key)) {
        added.set(key, { kind: event.item.kind, id: event.item.id });
      }
    } else if (event.type === "unload") {
      added.delete(itemKey(event.item));
    }
  }
  return [...added.values()].sort(compareItems);
}

/** Return events through the most recent completed round boundary. */
export function completedRoundPrefix(
  events: readonly SessionEvent[],
): readonly SessionEvent[] {
  let boundary = -1;
  for (let index = 0; index < events.length; index++) {
    if (events[index].type === "round-end") boundary = index;
  }
  return boundary < 0 ? [] : events.slice(0, boundary + 1);
}

/** Return the order-independent SHA-256 key for a set of items. */
export function setKey(items: readonly ItemRef[]): string {
  const unique = new Map<string, ItemRef>();
  for (const item of items) {
    const key = itemKey(item);
    if (!unique.has(key)) {
      unique.set(key, { kind: item.kind, id: item.id });
    }
  }
  const sorted = [...unique.values()].sort(compareItems);
  return sha256(JSON.stringify(sorted.map((item) => [item.kind, item.id])));
}

/** Open the per-project save question memory backed by a CacheFile. */
export function openSaveMemory(file: CacheFile): SaveMemory {
  async function readMemory(): Promise<MemoryState | null> {
    let raw: string | undefined;
    try {
      raw = await file.read();
    } catch {
      return null;
    }
    return parseMemory(raw);
  }

  function runLocked<T>(operation: () => Promise<T>): Promise<T> {
    return runWithFileQueue(file, operation);
  }

  function runWrite(update: (state: MemoryState) => void): Promise<void> {
    return runLocked(async () => {
      const state = await readMemory();
      if (state === null) {
        throw new Error("Save question memory is unreadable");
      }
      update(state);
      await file.replace(JSON.stringify(state));
    });
  }

  return {
    async shouldAsk(o): Promise<SaveDecision> {
      const afterRounds = o.afterRounds ?? 2;
      if (!Number.isSafeInteger(afterRounds) || afterRounds < 1) {
        throw new RangeError("afterRounds must be a positive integer");
      }
      const pKey = projectKey(o.project);
      const items = addedItems(o.events, o.beltItems);
      let completedRounds = 0;
      for (const event of o.events) {
        if (event.type === "round-end") completedRounds++;
      }
      const state = await readMemory();
      if (state === null) {
        return { ask: false, items, reason: "memory-unreadable" };
      }
      const entry = Object.hasOwn(state.projects, pKey)
        ? state.projects[pKey]
        : undefined;
      if (entry?.optedOut) {
        return { ask: false, items, reason: "opted-out" };
      }
      if (completedRounds < afterRounds) {
        return { ask: false, items, reason: "too-early" };
      }
      if (items.length < 2) {
        return { ask: false, items, reason: "too-few" };
      }
      const key = setKey(items);
      if (entry?.asked.includes(key)) {
        return { ask: false, items, reason: "already-asked" };
      }
      return { ask: true, items, reason: "ask" };
    },
    markAsked(project, items) {
      const pKey = projectKey(project);
      const sKey = setKey(items);
      return runWrite((state) => {
        const entry = Object.hasOwn(state.projects, pKey)
          ? state.projects[pKey]
          : { optedOut: false, asked: [] };
        if (!entry.asked.includes(sKey)) {
          entry.asked.push(sKey);
        }
        state.projects[pKey] = entry;
      });
    },
    claimAsk(project, items): Promise<SaveClaimResult> {
      const pKey = projectKey(project);
      const sKey = setKey(items);
      return runLocked(async () => {
        const state = await readMemory();
        if (state === null) {
          return { claimed: false, reason: "memory-unreadable" };
        }
        const entry = Object.hasOwn(state.projects, pKey)
          ? state.projects[pKey]
          : { optedOut: false, asked: [] };
        if (entry.optedOut) {
          return { claimed: false, reason: "opted-out" };
        }
        if (entry.asked.includes(sKey)) {
          return { claimed: false, reason: "already-asked" };
        }
        entry.asked.push(sKey);
        state.projects[pKey] = entry;
        await file.replace(JSON.stringify(state));
        return { claimed: true };
      });
    },
    optOut(project) {
      const pKey = projectKey(project);
      return runWrite((state) => {
        const entry = Object.hasOwn(state.projects, pKey)
          ? state.projects[pKey]
          : { optedOut: false, asked: [] };
        entry.optedOut = true;
        state.projects[pKey] = entry;
      });
    },
  };
}

import type { LoadedItem, SessionState } from "./session-state.ts";

export type UnloadPlan = {
  loads: Record<string, LoadedItem[]>;
  removed: LoadedItem[];
  stillLoaded: string[];
  sharedKept: string[];
  staysInContext: { name: string; kind: "skill" | "tool"; tokens: number }[];
  earlierInContext: { name: string; kind: "skill" | "tool"; tokens: number }[];
  message: string;
};

const displayName = (item: LoadedItem): string =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

export function itemKey(item: LoadedItem): string {
  return item.kind === "tool"
    ? `tool:${item.server}/${item.name}`
    : `skill:${item.name}`;
}

const comparePlain = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const uniqueSorted = (names: Iterable<string>): string[] =>
  [...new Set(names)].sort(comparePlain);

// Preserve extra enumerable fields and capture the required fields even
// when they are inherited or non-enumerable. Read each getter only once.
export function cloneItem(item: LoadedItem): LoadedItem {
  const { kind, name, shown, ...rest } = item;
  return kind === "tool"
    ? {
        ...rest,
        kind,
        name,
        shown,
        server: "server" in rest ? rest.server : item.server,
      }
    : { ...rest, kind, name, shown };
}

// Preserve the distinction between enumerating a map and looking up an own
// key. Cache on first access so unrelated non-enumerable getters stay unread.
function snapshotRows<T>(
  rows: Record<string, T>,
  copy: (row: T) => T,
): Record<string, T> {
  const snapshot: Record<string, T> = {};
  for (const key of Object.getOwnPropertyNames(rows)) {
    let value: T | undefined;
    Object.defineProperty(snapshot, key, {
      enumerable: Object.prototype.propertyIsEnumerable.call(rows, key),
      get: () => (value ??= copy(rows[key]!)),
    });
  }
  return snapshot;
}

export function copyOnce<T extends object>(
  copy: (source: T) => T,
): (source: T) => T {
  const copies = new WeakMap<T, T>();
  return (source) => {
    const existing = copies.get(source);
    if (existing) return existing;
    const result = copy(source);
    copies.set(source, result);
    return result;
  };
}

// One object can serve as a loaded item, a context entry and a measured
// resident. Reuse enumerable extras captured by cloneItem in later roles.
type CapturedRow = {
  kind: LoadedItem["kind"];
  name: string;
  tokens?: number;
  key?: string;
};

export function planUnloadWithSnapshot(
  { loads, inContext }: SessionState,
  name?: string,
) {
  const captured = new WeakMap<object, CapturedRow>();
  const copyItem = copyOnce((source: LoadedItem) => {
    const item = cloneItem(source);
    captured.set(source, item);
    return item;
  });
  // A load can also supply capacity-only residents. Keep the original rows
  // so both roles see the same slots, including fields omitted by cloneItem.
  const snapshotArray = copyOnce(<T>(items: readonly T[]): readonly T[] =>
    Array.from(items),
  );
  const copyLoad = copyOnce((items: LoadedItem[]) =>
    snapshotArray(items).map(copyItem),
  );
  const copyEntry = copyOnce((source: SessionState["inContext"][string]) => {
    const item = captured.get(source);
    const { kind, name } = item ?? source;
    const tokens =
      item && Object.hasOwn(item, "tokens") ? item.tokens! : source.tokens;
    const entry = { kind, name, tokens };
    if (!item) captured.set(source, entry);
    return entry;
  });

  // Planning visits the selected and enumerable loads before looking up
  // context rows. Unrelated non-enumerable rows remain lazy.
  const state = {
    loads: snapshotRows(loads, copyLoad),
    inContext: snapshotRows(inContext, copyEntry),
  };
  const plan = buildPlan(state, name);
  return {
    state,
    plan,
    snapshotArray,
    capturedRow: (source: object) => captured.get(source),
  };
}

const copyLoadEntries = (
  entries: [string, LoadedItem[]][],
): Record<string, LoadedItem[]> => Object.fromEntries(entries);

function resolveTargetItem(
  uniqueItems: Map<string, LoadedItem>,
  loadNames: string[],
  name: string,
): LoadedItem {
  const byKey = uniqueItems.get(name);
  if (byKey) return byKey;

  const items = [...uniqueItems.values()];

  const exactTools = items.filter(
    (item) => item.kind === "tool" && displayName(item) === name,
  );
  if (exactTools.length === 1) return exactTools[0]!;

  const skillMatches = items.filter(
    (item) => item.kind === "skill" && item.name === name,
  );
  const toolPlainMatches = items.filter(
    (item) => item.kind === "tool" && item.name === name,
  );
  const plainMatches = [...skillMatches, ...toolPlainMatches];

  if (plainMatches.length === 1) return plainMatches[0]!;
  if (plainMatches.length > 1) {
    const candidates = plainMatches.map(itemKey).sort(comparePlain);
    throw new Error(
      `${name} is ambiguous; matches: ${candidates.join(", ")}. Use an exact name.`,
    );
  }

  const loaded = uniqueSorted([...loadNames, ...items.map(displayName)]);
  throw new Error(
    `${name} is not loaded; currently loaded: ${loaded.join(", ") || "none"}`,
  );
}

export function planUnload(state: SessionState, name?: string): UnloadPlan {
  return planUnloadWithSnapshot(state, name).plan;
}

function buildPlan(state: SessionState, name?: string): UnloadPlan {
  const loadEntries = Object.entries(state.loads);
  const allUnique = new Map<string, LoadedItem>();
  for (const [, items] of loadEntries) {
    for (const item of items) {
      const key = itemKey(item);
      if (!allUnique.has(key)) allUnique.set(key, item);
    }
  }

  let nextLoads: Record<string, LoadedItem[]>;
  let candidateItems: LoadedItem[];
  let unloadedLabel: string;
  let targetItem: LoadedItem | undefined;
  let unloadedWholeLoad = false;

  if (name === undefined) {
    nextLoads = {};
    candidateItems = [...allUnique.values()];
    unloadedLabel =
      candidateItems.length > 0
        ? `all loads (${uniqueSorted(candidateItems.map(displayName)).join(", ")})`
        : "all loads";
  } else if (Object.hasOwn(state.loads, name)) {
    nextLoads = copyLoadEntries(
      loadEntries
        .filter(([loadKey]) => loadKey !== name)
        .map(([loadKey, items]) => [loadKey, items.map(cloneItem)]),
    );
    candidateItems = state.loads[name]!;
    unloadedLabel = name;
    unloadedWholeLoad = true;
  } else {
    const target = resolveTargetItem(
      allUnique,
      loadEntries.map(([loadKey]) => loadKey),
      name,
    );
    const targetKey = itemKey(target);
    nextLoads = copyLoadEntries(
      loadEntries
        .map(([loadKey, items]): [string, LoadedItem[]] => [
          loadKey,
          items.filter((item) => itemKey(item) !== targetKey).map(cloneItem),
        ])
        .filter(([, items]) => items.length > 0),
    );
    candidateItems = [target];
    targetItem = target;
    unloadedLabel = Object.hasOwn(state.loads, target.name)
      ? `item ${targetKey}`
      : displayName(target);
  }

  const remainingKeys = new Set<string>();
  const remainingDisplayNames: string[] = [];
  const shadowedSelectors: string[] = [];
  for (const items of Object.values(nextLoads)) {
    for (const item of items) {
      const key = itemKey(item);
      remainingKeys.add(key);
      remainingDisplayNames.push(displayName(item));
      if (unloadedWholeLoad && item.name === name) {
        shadowedSelectors.push(key);
      }
    }
  }
  const sortedShadowedSelectors = uniqueSorted(shadowedSelectors);
  if (unloadedWholeLoad && sortedShadowedSelectors.length > 0) {
    unloadedLabel = `load ${name}`;
  }

  const seenCandidates = new Set<string>();
  const removed: LoadedItem[] = [];
  const sharedNames: string[] = [];
  for (const item of candidateItems) {
    const key = itemKey(item);
    if (seenCandidates.has(key)) continue;
    seenCandidates.add(key);
    if (remainingKeys.has(key)) {
      sharedNames.push(displayName(item));
    } else {
      removed.push(cloneItem(item));
    }
  }

  const sharedKept = uniqueSorted(sharedNames);
  const stillLoaded = uniqueSorted(remainingDisplayNames);

  const staysInContext: {
    name: string;
    kind: "skill" | "tool";
    tokens: number;
  }[] = [];
  for (const item of removed) {
    const key = itemKey(item);
    if (Object.hasOwn(state.inContext, key)) {
      const entry = state.inContext[key]!;
      staysInContext.push({
        name: entry.name,
        kind: entry.kind,
        tokens: entry.tokens,
      });
    }
  }
  const earlierInContext = Object.entries(state.inContext)
    .filter(([key]) => !allUnique.has(key) && !seenCandidates.has(key))
    .map(([, entry]) => ({
      name: entry.name,
      kind: entry.kind,
      tokens: entry.tokens,
    }));

  const parts: string[] = [];
  if (name === undefined && loadEntries.length === 0) {
    parts.push("Nothing was loaded.");
  } else {
    parts.push(`Unloaded ${unloadedLabel}.`);
  }
  if (targetItem && Object.hasOwn(nextLoads, targetItem.name)) {
    parts.push(`Load ${targetItem.name} is still loaded.`);
  }
  if (sharedKept.length > 0) {
    parts.push(
      `Kept shared items still used by another load: ${sharedKept.join(", ")}.`,
    );
  }
  if (stillLoaded.length > 0) {
    parts.push(`Still loaded: ${stillLoaded.join(", ")}.`);
  }
  if (sortedShadowedSelectors.length === 1) {
    const selector = sortedShadowedSelectors[0]!;
    parts.push(
      `Same-named item still loaded: ${selector}. Use ${selector} to unload just that item.`,
    );
  } else if (sortedShadowedSelectors.length > 1) {
    parts.push(
      `Same-named items still loaded: ${sortedShadowedSelectors.join(", ")}. Use an explicit selector to unload just that item.`,
    );
  }
  if (staysInContext.length > 0) {
    const list = staysInContext
      .map(
        (entry) =>
          `${entry.name} (${entry.tokens} ${entry.tokens === 1 ? "token" : "tokens"})`,
      )
      .join(", ");
    parts.push(
      `Stays in the conversation and keeps counting in the load score until a new session: ${list}. Start a new session to clear it.`,
    );
  }
  if (earlierInContext.length > 0) {
    const list = earlierInContext
      .map(
        (entry) =>
          `${entry.name} (${entry.tokens} ${entry.tokens === 1 ? "token" : "tokens"})`,
      )
      .join(", ");
    parts.push(`Earlier items still in the conversation: ${list}.`);
    if (staysInContext.length === 0) {
      parts.push(
        "They keep counting in the load score until a new session. Start a new session to clear it.",
      );
    }
  }

  return {
    loads: nextLoads,
    removed,
    stillLoaded,
    sharedKept,
    staysInContext,
    earlierInContext,
    message: parts.join(" "),
  };
}

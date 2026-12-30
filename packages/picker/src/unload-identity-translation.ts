import {
  usageItemId,
  type UsageContextState,
} from "../../core/src/usage-context-bridge.ts";
import type {
  LoadedItem,
  SessionState,
} from "../../server/src/session-state.ts";
import { itemKey } from "../../server/src/unload-plan.ts";
import type { LoadedSnapshot, UnloadDeps } from "./loaded-items.ts";
import {
  buildLoadedSnapshot,
  type UsageUnloadSnapshotOptions,
} from "./usage-unload-snapshot.ts";

export type ParsedUsageItemId =
  | { readonly kind: "skill"; readonly name: string }
  | { readonly kind: "tool"; readonly serverId: string; readonly name: string };

export type UnloadTranslationRefusalReason =
  | "invalid-id"
  | "stale-observation"
  | "not-loaded-observation"
  | "not-loaded-server"
  | "ambiguous-target"
  | "load-name-collision";

export type UnloadTranslationSuccess = {
  readonly ok: true;
  readonly id: string;
  readonly target: string;
  readonly item: LoadedItem;
  readonly loadNames: readonly string[];
};

export type UnloadTranslationFailure = {
  readonly ok: false;
  readonly reason: UnloadTranslationRefusalReason;
  readonly message: string;
};

export type UnloadTranslationResult =
  UnloadTranslationSuccess | UnloadTranslationFailure;

export type UnloadIdentityTranslationSource = {
  readState(): UsageContextState | Promise<UsageContextState>;
  readLoads(): SessionState["loads"] | Promise<SessionState["loads"]>;
  unload(
    target: string,
    resolved: UnloadTranslationSuccess,
  ): Promise<{ ok: true } | { ok: false; message: string }>;
  personPresent?: boolean;
  multiplier?: number;
};

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function memberUsageItemId(member: unknown): string | null {
  if (member === null || typeof member !== "object") return null;
  const candidate = member as Record<string, unknown>;
  if (candidate.kind === "skill" && isNonEmptyString(candidate.name)) {
    return usageItemId({ kind: "skill", name: candidate.name });
  }
  if (
    candidate.kind === "tool" &&
    isNonEmptyString(candidate.server) &&
    isNonEmptyString(candidate.name)
  ) {
    return usageItemId({
      kind: "tool",
      serverId: candidate.server,
      name: candidate.name,
    });
  }
  return null;
}

export function parseUsageItemId(id: string): ParsedUsageItemId | null {
  if (!isNonEmptyString(id)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(id);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  let candidate: ParsedUsageItemId | null = null;
  if (
    parsed.length === 2 &&
    parsed[0] === "skill" &&
    isNonEmptyString(parsed[1])
  ) {
    candidate = { kind: "skill", name: parsed[1] };
  } else if (
    parsed.length === 3 &&
    parsed[0] === "tool" &&
    isNonEmptyString(parsed[1]) &&
    isNonEmptyString(parsed[2])
  ) {
    candidate = { kind: "tool", serverId: parsed[1], name: parsed[2] };
  }
  if (candidate === null) return null;

  return usageItemId(candidate) === id ? candidate : null;
}

export function translateUnloadItemId(
  id: string,
  observed: UsageContextState,
  loads: SessionState["loads"],
): UnloadTranslationResult {
  const parsed = parseUsageItemId(id);
  if (parsed === null) {
    return {
      ok: false,
      reason: "invalid-id",
      message: "The selected item id is not a valid usage item identity.",
    };
  }

  let matchedRow = undefined;
  let matchedRowCount = 0;
  for (const row of observed.items) {
    let expectedId: string;
    try {
      expectedId = usageItemId(row);
    } catch {
      return {
        ok: false,
        reason: "stale-observation",
        message: "The current observations contain an invalid item identity.",
      };
    }
    if (row.id !== expectedId) {
      return {
        ok: false,
        reason: "stale-observation",
        message: `Observation id ${row.id} does not match stable identity ${expectedId}.`,
      };
    }
    if (row.id === id) {
      matchedRowCount += 1;
      matchedRow = row;
    }
  }

  if (matchedRowCount > 1) {
    return {
      ok: false,
      reason: "ambiguous-target",
      message: "The selected item appears more than once in observations.",
    };
  }
  if (matchedRow === undefined) {
    return {
      ok: false,
      reason: "stale-observation",
      message: "The selected item is no longer in the current observations.",
    };
  }
  if (!matchedRow.loaded) {
    return {
      ok: false,
      reason: "not-loaded-observation",
      message: "The selected item is not currently loaded.",
    };
  }

  const matchingMembers: LoadedItem[] = [];
  const matchingLoadNames = new Set<string>();
  const matchingKeys = new Set<string>();
  const keyToIds = new Map<string, Set<string>>();

  for (const [loadName, members] of Object.entries(loads)) {
    if (!Array.isArray(members)) continue;
    for (const member of members) {
      const memberId = memberUsageItemId(member);
      if (memberId === null) continue;
      const key = itemKey(member);
      let idsForKey = keyToIds.get(key);
      if (idsForKey === undefined) {
        idsForKey = new Set<string>();
        keyToIds.set(key, idsForKey);
      }
      idsForKey.add(memberId);

      if (memberId === id) {
        matchingMembers.push({ ...member });
        matchingLoadNames.add(loadName);
        matchingKeys.add(key);
      }
    }
  }

  if (matchingMembers.length === 0) {
    return {
      ok: false,
      reason: "not-loaded-server",
      message: "The selected item is no longer loaded on the server.",
    };
  }
  if (matchingKeys.size !== 1) {
    return {
      ok: false,
      reason: "ambiguous-target",
      message: "The selected item maps to more than one server target.",
    };
  }

  const target = [...matchingKeys][0]!;
  const idsForTarget = keyToIds.get(target);
  if (idsForTarget !== undefined && idsForTarget.size > 1) {
    return {
      ok: false,
      reason: "ambiguous-target",
      message: `Server target ${target} matches more than one loaded item.`,
    };
  }

  if (Object.hasOwn(loads, target)) {
    return {
      ok: false,
      reason: "load-name-collision",
      message: `Cannot unload ${target} safely because a loaded belt has the same name.`,
    };
  }

  return {
    ok: true,
    id,
    target,
    item: matchingMembers[0]!,
    loadNames: [...matchingLoadNames].sort(compareCodeUnits),
  };
}

export function createTranslatedUnloadDeps(
  source: UnloadIdentityTranslationSource,
): UnloadDeps {
  const options: UsageUnloadSnapshotOptions = {
    ...(source.personPresent === undefined
      ? {}
      : { personPresent: source.personPresent }),
    ...(source.multiplier === undefined
      ? {}
      : { multiplier: source.multiplier }),
  };

  return {
    async read(): Promise<LoadedSnapshot> {
      const state = await source.readState();
      return buildLoadedSnapshot(state, options);
    },
    async unload(
      id: string,
    ): Promise<{ ok: true } | { ok: false; message: string }> {
      const [observed, loads] = await Promise.all([
        source.readState(),
        source.readLoads(),
      ]);
      const resolved = translateUnloadItemId(id, observed, loads);
      if (!resolved.ok) {
        return { ok: false, message: resolved.message };
      }
      return await source.unload(resolved.target, resolved);
    },
  };
}

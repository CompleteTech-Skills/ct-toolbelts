import { estimateItemSize } from "../../core/src/item-size.ts";
import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import type { LoadedItem, SessionState } from "./session-state.ts";
import { itemKey } from "./unload-plan.ts";

export type SessionScoreContext = {
  /** Initial total context window, used when freeContext is not supplied. */
  totalContext?: number | null;
  /** Free space measured before this load. Takes precedence over totalContext. */
  freeContext?: number | null;
  /**
   * Tokens per itemKey that were already resident when freeContext was measured.
   * Ignored when scoring against totalContext.
   */
  residentTokens?: Readonly<Record<string, number>>;
  /** Keys of loaded tools whose definitions have not entered context. */
  definitionAbsentKeys?: readonly string[];
  /** Measured residents whose cleared entries may be absent from SessionState. */
  capacityOnlyResidentKeys?: readonly string[];
  /**
   * When true, loaded tools absent from state.inContext are treated as
   * code-mode tools whose definitions have not entered context yet.
   */
  codeMode?: boolean;
  /** Optional score multiplier passed through to calculateLoadScore. */
  multiplier?: number;
};

function nonNegativeFinite(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

function readResidentTokens(
  residentByKey: Readonly<Record<string, number>> | undefined,
  key: string,
): number | undefined {
  if (!residentByKey || !Object.hasOwn(residentByKey, key)) return undefined;
  return nonNegativeFinite(`residentTokens[${key}]`, residentByKey[key]!);
}

/**
 * Convert persisted SessionState into a read-only LoadScoreInput for the
 * supplied context measurement without mutating state or context.
 */
export function toSessionScoreInput(
  state: SessionState,
  context: SessionScoreContext = {},
): LoadScoreInput {
  const codeMode = context.codeMode === true;
  const definitionAbsentKeys = new Set(context.definitionAbsentKeys ?? []);
  const hasFreeContext =
    context.freeContext !== undefined && context.freeContext !== null;
  const hasTotalContext =
    context.totalContext !== undefined && context.totalContext !== null;

  const freeContext = hasFreeContext
    ? nonNegativeFinite("freeContext", context.freeContext!)
    : undefined;
  const totalContext =
    !hasFreeContext && hasTotalContext
      ? nonNegativeFinite("totalContext", context.totalContext!)
      : undefined;
  const multiplier =
    context.multiplier === undefined
      ? undefined
      : nonNegativeFinite("multiplier", context.multiplier);

  const loadedByKey = new Map<string, { item: LoadedItem; tokens: number }>();
  for (const items of Object.values(state.loads)) {
    for (const item of items) {
      const key = itemKey(item);
      const size = estimateItemSize(item.shown);
      const existing = loadedByKey.get(key);
      if (existing) {
        if (size > existing.tokens) existing.tokens = size;
      } else {
        loadedByKey.set(key, { item, tokens: size });
      }
    }
  }

  const scoreItems: LoadItem[] = [];
  const seenKeys = new Set<string>();

  for (const [key, loaded] of loadedByKey) {
    seenKeys.add(key);
    const inContextEntry = Object.hasOwn(state.inContext, key)
      ? state.inContext[key]
      : undefined;

    if (inContextEntry && inContextEntry.kind !== loaded.item.kind) {
      throw new Error(
        `Session item ${key} has kind "${loaded.item.kind}" in loads but "${inContextEntry.kind}" in inContext`,
      );
    }

    const tokens = inContextEntry
      ? nonNegativeFinite(`inContext[${key}].tokens`, inContextEntry.tokens)
      : loaded.tokens;

    const definitionAbsent =
      loaded.item.kind === "tool" &&
      (definitionAbsentKeys.has(key) ||
        (codeMode && inContextEntry === undefined));

    const scoreItem: LoadItem = {
      kind: loaded.item.kind,
      tokens,
      loaded: true,
      ...(inContextEntry !== undefined ? { inContext: true } : {}),
      ...(loaded.item.kind === "tool"
        ? { definitionInContext: !definitionAbsent }
        : {}),
    };

    if (hasFreeContext && !definitionAbsent) {
      const resident = readResidentTokens(context.residentTokens, key);
      if (resident !== undefined) {
        scoreItem.resident = true;
        scoreItem.residentTokens = resident;
      }
    }

    scoreItems.push(scoreItem);
  }

  for (const [key, entry] of Object.entries(state.inContext)) {
    if (seenKeys.has(key)) continue;
    const tokens = nonNegativeFinite(`inContext[${key}].tokens`, entry.tokens);
    const scoreItem: LoadItem = {
      kind: entry.kind,
      tokens,
      loaded: false,
      inContext: true,
      ...(entry.kind === "tool" ? { definitionInContext: true } : {}),
    };

    if (hasFreeContext) {
      const resident = readResidentTokens(context.residentTokens, key);
      if (resident !== undefined) {
        scoreItem.resident = true;
        scoreItem.residentTokens = resident;
      }
    }

    scoreItems.push(scoreItem);
  }

  // Measured residents can outlive their session entries after an unload.
  // Keep those items in capacity without counting their cleared text as use.
  const knownKeys = new Set([
    ...loadedByKey.keys(),
    ...Object.keys(state.inContext),
  ]);
  let unlistedResidentTokens = 0;
  let unlistedResidentCount = 0;
  if (hasFreeContext && context.residentTokens) {
    const capacityOnlyKeys = new Set(context.capacityOnlyResidentKeys ?? []);
    for (const [key, tokens] of Object.entries(context.residentTokens)) {
      if (knownKeys.has(key) || !capacityOnlyKeys.has(key)) continue;
      unlistedResidentTokens += readResidentTokens(
        context.residentTokens,
        key,
      )!;
      unlistedResidentCount += 1;
    }
  }

  return {
    items: scoreItems,
    ...(unlistedResidentCount > 0
      ? {
          residentTokens: unlistedResidentTokens,
          residentCount: unlistedResidentCount,
        }
      : {}),
    ...(freeContext !== undefined
      ? { freeContext }
      : totalContext !== undefined
        ? { totalContext }
        : {}),
    ...(multiplier !== undefined ? { multiplier } : {}),
  };
}

/**
 * Calculate a read-only load score from persisted SessionState at the supplied
 * context measurement.
 */
export function scoreSession(
  state: SessionState,
  context: SessionScoreContext = {},
): LoadScore {
  return calculateLoadScore(toSessionScoreInput(state, context));
}

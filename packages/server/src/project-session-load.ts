import { estimateItemSize } from "../../core/src/item-size.ts";
import type { LoadScore } from "../../core/src/load-score.ts";
import {
  scoreSession,
  type SessionScoreContext,
} from "./session-score-input.ts";
import type { LoadedItem, SessionState } from "./session-state.ts";
import { itemKey } from "./unload-plan.ts";

export type ProjectedLoadDelta = {
  itemCount: number;
  tokensUsed: number;
  percentUsed: number | null;
  rawScore: number | null;
};

export type ProjectedSessionLoad = {
  before: LoadScore;
  after: LoadScore;
  delta: ProjectedLoadDelta;
};

function mergeLoadedItem(
  target: Map<string, { item: LoadedItem; tokens: number }>,
  item: LoadedItem,
): void {
  const key = itemKey(item);
  const tokens = estimateItemSize(item.shown);
  const existing = target.get(key);
  if (existing) {
    if (
      tokens > existing.tokens ||
      (tokens === existing.tokens &&
        charCount(item.shown) > charCount(existing.item.shown))
    ) {
      target.set(key, { item: { ...item }, tokens });
    }
  } else {
    target.set(key, { item: { ...item }, tokens });
  }
}

function buildAfterContext(
  context: SessionScoreContext,
  preExistingKeys: ReadonlySet<string>,
): SessionScoreContext {
  const hasFreeContext =
    context.freeContext !== undefined && context.freeContext !== null;
  if (!hasFreeContext || !context.residentTokens) return context;

  const capacityOnly = new Set(
    (context.capacityOnlyResidents ?? []).map((resident) => resident.key),
  );
  const residentEntries = Object.entries(context.residentTokens).filter(
    ([key]) => preExistingKeys.has(key) || capacityOnly.has(key),
  );
  return { ...context, residentTokens: Object.fromEntries(residentEntries) };
}

const charCount = (text: string): number => [...text].length;

const partTotal = (parts: Record<string, number>): number =>
  Math.ceil(Object.values(parts).reduce((a, b) => a + b, 0) / 4);

function cloneContextParts(
  state: SessionState,
): Record<string, Record<string, number>> | undefined {
  if (!state.contextParts) return undefined;
  const scale = state.contextPartsUnit === "characters" ? 1 : 4;
  return Object.fromEntries(
    Object.entries(state.contextParts).map(([key, parts]) => [
      key,
      Object.fromEntries(
        Object.entries(parts).map(([part, value]) => [part, value * scale]),
      ),
    ]),
  );
}

function recordProjectedItem(
  state: SessionState,
  item: LoadedItem,
  includeToolDefinitions: boolean,
): void {
  const key = itemKey(item);
  const existing = Object.hasOwn(state.inContext, key)
    ? state.inContext[key]
    : undefined;

  if (item.kind === "skill") {
    const hasParts =
      state.contextParts !== undefined &&
      Object.hasOwn(state.contextParts, key);
    if (!hasParts && existing) {
      const size = estimateItemSize(item.shown);
      if (size > existing.tokens) {
        state.inContext[key] = {
          kind: "skill",
          name: item.name,
          tokens: size,
        };
      }
      return;
    }

    state.contextParts ??= {};
    state.contextPartsUnit = "characters";
    const parts = Object.hasOwn(state.contextParts, key)
      ? state.contextParts[key]!
      : (state.contextParts[key] = {});
    parts.shown = Math.max(parts.shown ?? 0, charCount(item.shown));
    const total = partTotal(parts);
    state.inContext[key] = {
      kind: "skill",
      name: item.name,
      tokens: Math.max(existing?.tokens ?? 0, total),
    };
    return;
  }

  if (includeToolDefinitions) {
    const size = estimateItemSize(item.shown);
    state.inContext[key] = {
      kind: "tool",
      name: `${item.server}/${item.name}`,
      tokens: Math.max(existing?.tokens ?? 0, size),
    };
  }
}

/**
 * Score a proposed load against the current session snapshot without mutating
 * the session, the proposed items, or the context measurement.
 *
 * Overlapping items are merged by itemKey while keeping the largest shown text.
 * Measured residents contribute to capacity on both sides, including residents
 * whose session text was cleared after unload.
 * Context accounting mirrors server load recording on a private snapshot so
 * expanded definitions and skill parts are reflected without shrinking prior
 * entries or exposing unseen tool definitions in code mode.
 * Existing residents and cleared capacity-only residents remain represented
 * in freeContext, keeping contextCapacity identical on both sides.
 */
export function projectSessionLoad(
  state: SessionState,
  proposed: readonly LoadedItem[],
  context: SessionScoreContext = {},
): ProjectedSessionLoad {
  const before = scoreSession(state, context);

  const preExistingKeys = new Set<string>();
  const merged = new Map<string, { item: LoadedItem; tokens: number }>();

  for (const items of Object.values(state.loads)) {
    for (const item of items) {
      preExistingKeys.add(itemKey(item));
      mergeLoadedItem(merged, item);
    }
  }
  for (const key of Object.keys(state.inContext)) preExistingKeys.add(key);
  for (const item of proposed) {
    mergeLoadedItem(merged, item);
  }

  const contextParts = cloneContextParts(state);
  const afterState: SessionState = {
    loads: Object.fromEntries([
      ["projected", [...merged.values()].map((entry) => entry.item)],
    ]),
    inContext: Object.fromEntries(
      Object.entries(state.inContext).map(([key, entry]) => [
        key,
        { ...entry },
      ]),
    ),
    ...(contextParts !== undefined
      ? { contextParts, contextPartsUnit: "characters" as const }
      : {}),
  };

  const includeToolDefinitions = context.codeMode !== true;
  for (const item of proposed) {
    const mergedItem = merged.get(itemKey(item))?.item ?? item;
    recordProjectedItem(afterState, mergedItem, includeToolDefinitions);
  }

  const afterContext = buildAfterContext(context, preExistingKeys);
  const after = scoreSession(afterState, afterContext);

  const delta: ProjectedLoadDelta = {
    itemCount: after.itemCount - before.itemCount,
    tokensUsed: after.tokensUsed - before.tokensUsed,
    percentUsed:
      before.percentUsed !== null && after.percentUsed !== null
        ? after.percentUsed - before.percentUsed
        : null,
    rawScore:
      before.rawScore !== null && after.rawScore !== null
        ? after.rawScore - before.rawScore
        : null,
  };

  return { before, after, delta };
}

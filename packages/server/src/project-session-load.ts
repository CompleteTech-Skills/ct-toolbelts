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
    if (tokens > existing.tokens) {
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

/**
 * Score a proposed load against the current session snapshot without mutating
 * the session, the proposed items, or the context measurement.
 *
 * Overlapping items are merged by itemKey while keeping the largest shown text.
 * Measured residents contribute to capacity on both sides, including residents
 * whose session text was cleared after unload.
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
  };

  const after = scoreSession(
    afterState,
    buildAfterContext(context, preExistingKeys),
  );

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

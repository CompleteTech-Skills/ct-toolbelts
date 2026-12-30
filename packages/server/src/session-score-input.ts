import { estimateItemSize } from "../../core/src/item-size.ts";
import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import {
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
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
  /** Keys of tools whose definitions are absent from current context. */
  definitionAbsentKeys?: readonly string[];
  /** Measured residents with no current text that may be missing from SessionState. */
  capacityOnlyResidents?: readonly {
    key: string;
    kind: LoadItem["kind"];
  }[];
  /**
   * When true, loaded tools absent from state.inContext are treated as
   * code-mode tools whose definitions have not entered context yet.
   */
  codeMode?: boolean;
  /** Optional score multiplier passed through to calculateLoadScore. */
  multiplier?: number;
  /** Complete validated score preferences, including their multiplier. */
  settings?: ScoreSettings;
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
 *
 * With freeContext, each measured resident adds its original token count to
 * capacity once. A hidden tool definition contributes no current items or
 * tokens, even when its measured tokens contribute to capacity.
 */
export function toSessionScoreInput(
  state: SessionState,
  context: SessionScoreContext = {},
): LoadScoreInput {
  if (context.settings !== undefined && context.multiplier !== undefined) {
    throw new RangeError("Provide either settings or multiplier, not both.");
  }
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
    context.settings !== undefined || context.multiplier === undefined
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

    if (hasFreeContext) {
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
    seenKeys.add(key);
    const tokens = nonNegativeFinite(`inContext[${key}].tokens`, entry.tokens);
    const scoreItem: LoadItem = {
      kind: entry.kind,
      tokens,
      loaded: false,
      inContext: true,
      ...(entry.kind === "tool"
        ? { definitionInContext: !definitionAbsentKeys.has(key) }
        : {}),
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

  // Restore capacity for measured residents missing from the session.
  if (hasFreeContext && context.residentTokens) {
    for (const resident of context.capacityOnlyResidents ?? []) {
      if (seenKeys.has(resident.key)) continue;
      seenKeys.add(resident.key);
      const tokens = readResidentTokens(context.residentTokens, resident.key);
      if (tokens === undefined) continue;
      scoreItems.push({
        kind: resident.kind,
        tokens,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: tokens,
      });
    }
  }

  return {
    items: scoreItems,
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
  const input = toSessionScoreInput(state, context);
  if (context.settings === undefined) return calculateLoadScore(input);

  const { multiplier: _multiplier, ...settingsInput } = input;
  return scoreWithSettings(settingsInput, context.settings);
}

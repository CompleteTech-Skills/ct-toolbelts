import {
  exactLoadScoreRaw,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import { checkScoreSettings } from "../../core/src/score-settings.ts";
import {
  scoreSession,
  toSessionScoreInput,
  type SessionScoreContext,
} from "./session-score-input.ts";
import type { LoadedItem, SessionState } from "./session-state.ts";
import { itemKey, planUnload, type UnloadPlan } from "./unload-plan.ts";

export type PreviewMember = {
  key: string;
  kind: "skill" | "tool";
  name: string;
};

export type PreviewSharedMember = PreviewMember & {
  remainingOwners: string[];
  inContext: boolean;
  tokens: number;
};

export type PreviewRetainedMember = PreviewMember & {
  tokens: number;
};

export type UnloadScoreDelta = {
  itemCount: number;
  tokensUsed: number;
  percentUsed: number | null;
  rawScore: number | null;
};

export type UnloadReleasePreview = {
  target: string | null;
  unloadAll: boolean;
  readOnly: true;
  plan: UnloadPlan;
  leavesCompletely: PreviewMember[];
  sharedWithRemainingLoads: PreviewSharedMember[];
  retainedInContext: PreviewRetainedMember[];
  previouslyRetained: PreviewRetainedMember[];
  before: LoadScore;
  after: LoadScore;
  delta: UnloadScoreDelta;
  message: string;
};

const comparePlain = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const displayName = (item: LoadedItem): string =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

const formatTokens = (tokens: number): string =>
  `${tokens} ${tokens === 1 ? "token" : "tokens"}`;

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

// Planning, classification and scoring must see the same text. Distinct
// copies of one key can have different sizes, so cache by object identity.
function snapshotSession({ loads, inContext }: SessionState): SessionState {
  const copies = new Map<LoadedItem, LoadedItem>();
  function copyItem(item: LoadedItem): LoadedItem {
    const existing = copies.get(item);
    if (existing) return existing;
    const { kind, name, shown, ...rest } = item;
    const copy: LoadedItem =
      kind === "tool"
        ? {
            ...rest,
            kind,
            name,
            shown,
            server: "server" in rest ? rest.server : item.server,
          }
        : { ...rest, kind, name, shown };
    copies.set(item, copy);
    return copy;
  }

  return {
    loads: snapshotRows(loads, (items) => items.map(copyItem)),
    inContext: snapshotRows(inContext, ({ kind, name, tokens }) => ({
      kind,
      name,
      tokens,
    })),
  };
}

function snapshotMeasurement(
  measurement: SessionScoreContext,
  loadedKeys: ReadonlySet<string>,
  inContext: SessionState["inContext"],
): SessionScoreContext {
  const { totalContext, freeContext, codeMode, multiplier, settings } =
    measurement;
  const context: SessionScoreContext = {
    totalContext,
    freeContext,
    codeMode,
    multiplier,
    definitionAbsentKeys: [...(measurement.definitionAbsentKeys ?? [])],
  };
  if (settings !== undefined) {
    if (multiplier !== undefined) {
      throw new RangeError("Provide either settings or multiplier, not both.");
    }
    const checked = checkScoreSettings(settings);
    if (!checked.ok) throw new RangeError(checked.problems.join(" "));
    context.settings = checked.settings;
  }

  // Match the scorer's own-key lookups, including non-enumerable counts.
  // Unloading can move a key to capacity-only, but cannot add a new key.
  if (freeContext === undefined || freeContext === null) return context;
  const residents = measurement.residentTokens;
  if (!residents) return context;
  context.capacityOnlyResidents = Array.from(
    measurement.capacityOnlyResidents ?? [],
    ({ key, kind }) => ({ key, kind }),
  );
  const keys = new Set([...loadedKeys, ...Object.keys(inContext)]);
  for (const { key } of context.capacityOnlyResidents) keys.add(key);
  context.residentTokens = Object.fromEntries(
    [...keys]
      .filter((key) => Object.hasOwn(residents, key))
      .map((key) => [key, residents[key]]),
  );
  return context;
}

function buildAfterContext(
  state: SessionState,
  removed: readonly LoadedItem[],
  context: SessionScoreContext,
): SessionScoreContext {
  const hasFreeContext =
    context.freeContext !== undefined && context.freeContext !== null;
  if (!hasFreeContext || !context.residentTokens) return context;

  const existing = context.capacityOnlyResidents ?? [];
  const seen = new Set(existing.map((entry) => entry.key));
  const extra: { key: string; kind: "skill" | "tool" }[] = [];

  for (const item of removed) {
    const key = itemKey(item);
    if (seen.has(key)) continue;
    if (Object.hasOwn(state.inContext, key)) continue;
    if (!Object.hasOwn(context.residentTokens, key)) continue;
    seen.add(key);
    extra.push({ key, kind: item.kind });
  }

  if (extra.length === 0) return context;
  return {
    ...context,
    capacityOnlyResidents: [...existing, ...extra],
  };
}

// Context entries keep their tokens across unload. Only the integer estimates
// for loaded keys without an entry can change. The session scorer has already
// selected the largest shown size per key among the owners on each side.
function countedShownTokens(input: LoadScoreInput): bigint {
  let tokens = 0n;
  for (const item of input.items) {
    if (item.loaded && !item.inContext && item.definitionInContext !== false) {
      tokens += BigInt(item.tokens);
    }
  }
  return tokens;
}

// Round the signed difference once, even if its numerator and denominator
// would each overflow a Number. Match the core scorer's binary64 rounding.
function fractionToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  if (numerator < 0n) return -fractionToNumber(-numerator, denominator);

  let exponent = numerator.toString(2).length - denominator.toString(2).length;
  if (
    exponent >= 0
      ? numerator < denominator << BigInt(exponent)
      : numerator << BigInt(-exponent) < denominator
  ) {
    exponent--;
  }
  if (exponent > 1023) return Infinity;

  // Keep 53 significant bits, down to the smallest subnormal step.
  const shift = Math.max(exponent - 52, -1074);
  const dividend = shift < 0 ? numerator << BigInt(-shift) : numerator;
  const divisor = shift > 0 ? denominator << BigInt(shift) : denominator;
  let mantissa = dividend / divisor;
  const twiceRemainder = 2n * (dividend % divisor);
  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && mantissa % 2n === 1n)
  ) {
    mantissa++;
  }
  return Number(mantissa) * 2 ** shift;
}

function formatMessage(preview: {
  target: string | null;
  unloadAll: boolean;
  leavesCompletely: readonly PreviewMember[];
  sharedWithRemainingLoads: readonly PreviewSharedMember[];
  retainedInContext: readonly PreviewRetainedMember[];
  previouslyRetained: readonly PreviewRetainedMember[];
  before: LoadScore;
  after: LoadScore;
}): string {
  const label = preview.unloadAll ? "all loads" : (preview.target ?? "target");
  const parts: string[] = [`Read-only preview of unloading ${label}.`];

  if (preview.leavesCompletely.length > 0) {
    parts.push(
      `Would leave completely: ${preview.leavesCompletely.map((m) => m.name).join(", ")}.`,
    );
  }
  if (preview.sharedWithRemainingLoads.length > 0) {
    const list = preview.sharedWithRemainingLoads
      .map((m) => `${m.name} (${m.remainingOwners.join(", ")})`)
      .join(", ");
    parts.push(`Would stay loaded via remaining loads: ${list}.`);
  }
  if (preview.retainedInContext.length > 0) {
    const list = preview.retainedInContext
      .map((m) => `${m.name} (${formatTokens(m.tokens)})`)
      .join(", ");
    parts.push(
      `Text would stay in the conversation and keep counting in the load score until a new session: ${list}. Start a new session to clear it.`,
    );
  }
  if (preview.previouslyRetained.length > 0) {
    const list = preview.previouslyRetained
      .map((m) => `${m.name} (${formatTokens(m.tokens)})`)
      .join(", ");
    parts.push(`Previously retained in the conversation: ${list}.`);
    if (preview.retainedInContext.length === 0) {
      parts.push(
        "It keeps counting in the load score until a new session. Start a new session to clear it.",
      );
    }
  }
  parts.push(
    `Load score: ${preview.before.display} -> ${preview.after.display}.`,
  );
  return parts.join(" ");
}

/**
 * Produce a read-only preview of what unloading a belt, an item, or all loads
 * would change in the session without mutating state or invoking cleanup.
 */
export function previewUnloadRelease(
  session: SessionState,
  target?: string,
  measurement: SessionScoreContext = {},
): UnloadReleasePreview {
  const state = snapshotSession(session);
  const plan = planUnload(state, target);
  const unloadAll = target === undefined;

  const beforeLoadedKeys = new Set<string>();
  for (const items of Object.values(state.loads)) {
    for (const item of items) {
      beforeLoadedKeys.add(itemKey(item));
    }
  }

  const context = snapshotMeasurement(
    measurement,
    beforeLoadedKeys,
    state.inContext,
  );

  const remainingOwnersByKey = new Map<string, string[]>();
  for (const [loadName, items] of Object.entries(plan.loads)) {
    for (const item of items) {
      const key = itemKey(item);
      let owners = remainingOwnersByKey.get(key);
      if (!owners) {
        owners = [];
        remainingOwnersByKey.set(key, owners);
      }
      if (!owners.includes(loadName)) {
        owners.push(loadName);
      }
    }
  }
  for (const owners of remainingOwnersByKey.values()) {
    owners.sort(comparePlain);
  }

  const candidateByKey = new Map<string, LoadedItem>();
  if (unloadAll) {
    for (const items of Object.values(state.loads)) {
      for (const item of items) {
        const key = itemKey(item);
        if (!candidateByKey.has(key)) candidateByKey.set(key, item);
      }
    }
  } else if (Object.hasOwn(state.loads, target)) {
    for (const item of state.loads[target]!) {
      const key = itemKey(item);
      if (!candidateByKey.has(key)) candidateByKey.set(key, item);
    }
  } else {
    for (const item of plan.removed) {
      const key = itemKey(item);
      if (!candidateByKey.has(key)) candidateByKey.set(key, item);
    }
  }

  // Keep the original rows for planning and measured capacity, even when
  // a tool definition no longer counts as current text.
  const definitionAbsentKeys = new Set(context.definitionAbsentKeys);
  function currentEntry(key: string) {
    if (!Object.hasOwn(state.inContext, key)) return;
    const entry = state.inContext[key]!;
    if (entry.kind === "tool" && definitionAbsentKeys.has(key)) return;
    return entry;
  }

  const leavesCompletely: PreviewMember[] = [];
  const sharedWithRemainingLoads: PreviewSharedMember[] = [];
  const retainedInContext: PreviewRetainedMember[] = [];

  for (const key of [...candidateByKey.keys()].sort(comparePlain)) {
    const item = candidateByKey.get(key)!;
    const name = displayName(item);
    const remainingOwners = remainingOwnersByKey.get(key) ?? [];
    const entry = currentEntry(key);

    if (remainingOwners.length > 0) {
      sharedWithRemainingLoads.push({
        key,
        kind: item.kind,
        name,
        remainingOwners: [...remainingOwners],
        inContext: entry !== undefined,
        tokens: entry?.tokens ?? 0,
      });
    } else if (entry) {
      retainedInContext.push({
        key,
        kind: item.kind,
        name,
        tokens: entry.tokens,
      });
    } else {
      leavesCompletely.push({
        key,
        kind: item.kind,
        name,
      });
    }
  }

  // A directly named non-enumerable load can supply candidates that were
  // absent from the scorer's enumeration of loaded keys.
  const previouslyRetained: PreviewRetainedMember[] = Object.entries(
    state.inContext,
  )
    .filter(
      ([key]) =>
        !beforeLoadedKeys.has(key) &&
        !candidateByKey.has(key) &&
        currentEntry(key),
    )
    .sort(([a], [b]) => comparePlain(a, b))
    .map(([key, entry]) => ({
      key,
      kind: entry.kind,
      name: entry.name,
      tokens: entry.tokens,
    }));

  const before = scoreSession(state, context);

  // Once a key loses its last owner, the scorer finds its retained text
  // only by enumeration. Carry forward every row it counted by direct lookup.
  const inContext = { ...state.inContext };
  for (const key of beforeLoadedKeys) {
    if (Object.hasOwn(state.inContext, key)) {
      inContext[key] = state.inContext[key]!;
    }
  }
  const afterState = { loads: plan.loads, inContext };
  const afterContext = buildAfterContext(state, plan.removed, context);
  const after = scoreSession(afterState, afterContext);

  // Even finite totals can round to the same number before subtraction.
  const beforeInput = toSessionScoreInput(state, context);
  const afterInput = toSessionScoreInput(afterState, afterContext);

  function scoreDelta(field: "percentUsed" | "rawScore"): number | null {
    if (before[field] === null || after[field] === null) return null;

    // With multiplier 1, percentUsed = 2 * rawScore - itemCount.
    // This also works when the session's actual multiplier is zero.
    const multiplier =
      field === "percentUsed"
        ? 1
        : (context.settings?.multiplier ?? context.multiplier);
    const start = exactLoadScoreRaw({ ...beforeInput, multiplier });
    const end = exactLoadScoreRaw({ ...afterInput, multiplier });
    if (start === null || end === null) return null;

    const denominator = start.denominator * end.denominator;
    let numerator =
      end.numerator * start.denominator - start.numerator * end.denominator;
    if (field === "percentUsed") {
      numerator =
        2n * numerator -
        BigInt(after.itemCount - before.itemCount) * denominator;
    }
    return fractionToNumber(numerator, denominator);
  }

  const delta: UnloadScoreDelta = {
    itemCount: after.itemCount - before.itemCount,
    tokensUsed: Number(
      countedShownTokens(afterInput) - countedShownTokens(beforeInput),
    ),
    percentUsed: scoreDelta("percentUsed"),
    rawScore: scoreDelta("rawScore"),
  };

  const message = formatMessage({
    target: unloadAll ? null : target,
    unloadAll,
    leavesCompletely,
    sharedWithRemainingLoads,
    retainedInContext,
    previouslyRetained,
    before,
    after,
  });

  return {
    target: unloadAll ? null : target,
    unloadAll,
    readOnly: true,
    plan,
    leavesCompletely,
    sharedWithRemainingLoads,
    retainedInContext,
    previouslyRetained,
    before,
    after,
    delta,
    message,
  };
}

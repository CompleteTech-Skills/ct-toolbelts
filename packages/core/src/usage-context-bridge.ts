import {
  changeContext,
  startContext,
  toLoadScoreInput,
  type AvailableContext,
  type ContextChange,
  type ContextItem,
  type ContextState,
  type Measured,
} from "./available-context.ts";
import {
  contextUsage,
  type SeenEvent,
  type Usage,
  type UsageItem,
} from "./estimated-usage.ts";
import type { LoadScoreInput } from "./load-score.ts";

export type UsageInput =
  | Usage
  | {
      reported?: readonly UsageItem[];
      events: readonly SeenEvent[];
    };

export type BridgedItem = {
  readonly id: string;
  readonly kind: UsageItem["kind"];
  readonly serverId?: string;
  readonly skillId?: string;
  readonly name: string;
  readonly tokens: number;
  readonly loaded: boolean;
  readonly inContext: boolean;
  readonly definitionInContext?: boolean;
  readonly resident: boolean;
  readonly residentTokens?: number;
  readonly estimated: boolean;
};

export type UsageContextState = {
  readonly context: ContextState;
  readonly items: readonly BridgedItem[];
  readonly usageBasis: Usage["basis"];
  readonly contextBasis: AvailableContext["basis"];
  readonly usageEstimate: boolean;
  readonly estimate: boolean;
  readonly contextEstimate: boolean;
  readonly scoreInput: LoadScoreInput;
};

export type ScoreInputReport = {
  readonly input: LoadScoreInput;
  readonly usageBasis: Usage["basis"];
  readonly contextBasis: AvailableContext["basis"];
  readonly usageEstimate: boolean;
  readonly estimate: boolean;
  readonly contextEstimate: boolean;
};

function nonNegativeFinite(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

function validateUsageItem(item: UsageItem): void {
  if (item === null || typeof item !== "object") {
    throw new TypeError("Usage item must be an object");
  }
  if (item.kind !== "skill" && item.kind !== "tool") {
    throw new TypeError("Unknown usage item kind");
  }
  if (typeof item.name !== "string" || item.name.length === 0) {
    throw new TypeError("Usage item name must be a non-empty string");
  }
  if (item.kind === "tool") {
    if (typeof item.serverId !== "string" || item.serverId.length === 0) {
      throw new TypeError("Tool usage item must include a non-empty serverId");
    }
    if (item.skillId !== undefined) {
      throw new TypeError("Tool usage item must not include skillId");
    }
  } else if (
    item.skillId !== undefined &&
    (typeof item.skillId !== "string" || item.skillId.length === 0)
  ) {
    throw new TypeError("Skill usage item skillId must be a non-empty string");
  }
  nonNegativeFinite("item tokens", item.tokens);
  if (item.residentTokens !== undefined) {
    nonNegativeFinite("residentTokens", item.residentTokens);
  }
}

export function usageItemId(
  item: Pick<UsageItem, "kind" | "name"> & {
    serverId?: string;
    skillId?: string;
  },
): string {
  if (item.kind === "tool") {
    if (typeof item.serverId !== "string" || item.serverId.length === 0) {
      throw new TypeError("Tool usage item must include a non-empty serverId");
    }
    if (item.skillId !== undefined) {
      throw new TypeError("Tool usage item must not include skillId");
    }
    if (typeof item.name !== "string" || item.name.length === 0) {
      throw new TypeError("Usage item name must be a non-empty string");
    }
    return JSON.stringify(["tool", item.serverId, item.name]);
  }
  if (item.kind === "skill") {
    if (typeof item.name !== "string" || item.name.length === 0) {
      throw new TypeError("Usage item name must be a non-empty string");
    }
    if (item.skillId !== undefined) {
      if (typeof item.skillId !== "string" || item.skillId.length === 0) {
        throw new TypeError(
          "Skill usage item skillId must be a non-empty string",
        );
      }
      return JSON.stringify(["skill", "id", item.skillId]);
    }
    return JSON.stringify(["skill", item.name]);
  }
  throw new TypeError("Unknown usage item kind");
}

function resolveUsage(usageInput: UsageInput): Usage {
  if (usageInput === null || typeof usageInput !== "object") {
    throw new TypeError("Usage input must be an object");
  }
  if ("events" in usageInput) {
    return contextUsage(usageInput);
  }
  if (usageInput.basis !== "reported" && usageInput.basis !== "estimated") {
    throw new TypeError("Usage basis must be reported or estimated");
  }
  if (!Array.isArray(usageInput.items)) {
    throw new TypeError("Usage items must be an array");
  }
  return usageInput;
}

function isItemInContext(item: UsageItem): boolean {
  if (item.kind === "tool" && item.definitionInContext === false) {
    return false;
  }
  if (item.inContext === false) {
    return false;
  }
  return item.loaded || item.resident || item.inContext === true;
}

function toContextItem(
  id: string,
  item: UsageItem,
  tokens: number = item.tokens,
): ContextItem {
  if (item.kind === "tool") {
    return {
      id,
      kind: "tool",
      tokens,
      definitionInContext: item.definitionInContext ?? true,
    };
  }
  return {
    id,
    kind: "skill",
    tokens,
  };
}

function toBridgedItem(
  id: string,
  item: UsageItem,
  estimated: boolean,
): BridgedItem {
  const inContext = isItemInContext(item);
  return Object.freeze({
    id,
    kind: item.kind,
    ...(item.kind === "tool" ? { serverId: item.serverId } : {}),
    ...(item.kind === "skill" && item.skillId !== undefined
      ? { skillId: item.skillId }
      : {}),
    name: item.name,
    tokens: item.tokens,
    loaded: item.loaded,
    inContext,
    ...(item.kind === "tool" && item.definitionInContext !== undefined
      ? { definitionInContext: item.definitionInContext }
      : {}),
    resident: item.resident,
    estimated,
    ...(item.residentTokens !== undefined
      ? { residentTokens: item.residentTokens }
      : {}),
  });
}

function buildState(
  context: ContextState,
  items: readonly BridgedItem[],
  usageBasis: Usage["basis"],
): UsageContextState {
  const contextBasis = context.available.basis;
  const contextEstimate = context.available.estimate;
  const usageEstimate =
    usageBasis === "estimated" ||
    items.some((item) => item.estimated && (item.inContext || item.resident));
  const estimate = contextEstimate || usageEstimate;
  return Object.freeze({
    context,
    items: Object.freeze(items.slice()),
    usageBasis,
    contextBasis,
    usageEstimate,
    estimate,
    contextEstimate,
    scoreInput: toLoadScoreInput(context),
  });
}

function fallbackMeasured(context: ContextState): Measured {
  return {
    phase:
      context.measurement ||
      (context.available.basis === "total-window" && context.available.estimate)
        ? "mid-session"
        : "start",
    report: {
      totalWindow:
        context.available.basis === "total-window"
          ? context.available.tokens
          : null,
      freeSpace: context.measurement?.freeSpace ?? null,
    },
    userSetting:
      context.available.basis === "user-setting"
        ? context.available.tokens
        : null,
  };
}

function sameBridgedItem(a: BridgedItem, b: BridgedItem): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.serverId === b.serverId &&
    a.skillId === b.skillId &&
    a.name === b.name &&
    a.tokens === b.tokens &&
    a.loaded === b.loaded &&
    a.inContext === b.inContext &&
    a.definitionInContext === b.definitionInContext &&
    a.resident === b.resident &&
    a.residentTokens === b.residentTokens &&
    a.estimated === b.estimated
  );
}

export function startUsageContext(
  measured: Omit<Measured, "phase">,
): UsageContextState {
  const context = startContext(measured);
  return buildState(context, [], "reported");
}

export function applyUsageContext(
  state: UsageContextState,
  usageInput: UsageInput,
  measured?: Measured,
): UsageContextState {
  const usage = resolveUsage(usageInput);
  const seenIds = new Set<string>();
  const validated: { id: string; item: UsageItem }[] = [];

  for (const item of usage.items) {
    validateUsageItem(item);
    const id = usageItemId(item);
    if (seenIds.has(id)) {
      throw new Error(`Duplicate usage item id: ${id}`);
    }
    seenIds.add(id);
    validated.push({ id, item });
  }

  const prevContextById = new Map(
    state.context.items.map((item) => [item.id, item]),
  );
  const prevItemById = new Map(state.items.map((item) => [item.id, item]));

  const residentSeeds: ContextItem[] = [];
  const toLoad: ContextItem[] = [];
  const toExpand: ContextItem[] = [];
  const toReplace: ContextItem[] = [];
  const toUnloadIds: string[] = [];
  const toRemoveIds: string[] = [];

  let hasContextDelta = false;
  let hasItemDelta = false;

  const nextItems: BridgedItem[] = [];
  const nextItemById = new Map<string, BridgedItem>();

  for (const { id, item } of validated) {
    const prevContext = prevContextById.get(id);
    const prevItem = prevItemById.get(id);
    const inCtx = isItemInContext(item);
    const bridged = toBridgedItem(id, item, usage.basis === "estimated");

    if (!prevItem || !sameBridgedItem(prevItem, bridged)) {
      hasItemDelta = true;
    }
    nextItems.push(bridged);
    nextItemById.set(id, bridged);

    if (!prevContext) {
      if (inCtx) {
        if (item.resident && !prevItem) {
          const seedTokens = item.residentTokens ?? item.tokens;
          const seed = toContextItem(id, item, seedTokens);
          residentSeeds.push(
            seed.kind === "tool"
              ? { ...seed, definitionInContext: true }
              : seed,
          );
          if (item.tokens > seedTokens) {
            toExpand.push(toContextItem(id, item, item.tokens));
          } else if (item.tokens < seedTokens) {
            toReplace.push(toContextItem(id, item));
          }
        } else {
          toLoad.push(toContextItem(id, item));
        }
        hasContextDelta = true;
      } else if (
        item.resident &&
        item.residentTokens !== undefined &&
        !prevItem
      ) {
        // Seed a cleared snapshot that was already measured as resident so
        // capacity retains its resident tokens while context excludes it.
        const seed = toContextItem(id, item, item.residentTokens);
        residentSeeds.push(
          seed.kind === "tool" ? { ...seed, definitionInContext: true } : seed,
        );
        toUnloadIds.push(id);
        toRemoveIds.push(id);
        hasContextDelta = true;
      }
      continue;
    }

    if (!inCtx) {
      toUnloadIds.push(id);
      toRemoveIds.push(id);
      hasContextDelta = true;
      continue;
    }

    const definitionDisplayed =
      prevContext.kind === "tool" &&
      prevContext.definitionInContext === false &&
      item.definitionInContext !== false;
    const sizeExpanded = item.tokens > prevContext.tokens;
    const reloaded = prevItem !== undefined && !prevItem.loaded && item.loaded;
    if (item.tokens < prevContext.tokens) {
      toReplace.push(toContextItem(id, item));
      hasContextDelta = true;
    }
    if (definitionDisplayed || sizeExpanded || reloaded) {
      toExpand.push(toContextItem(id, item));
      hasContextDelta = true;
    }

    if ((prevItem?.loaded ?? true) && !item.loaded) {
      toUnloadIds.push(id);
      hasContextDelta = true;
    }
  }

  for (const prev of state.items) {
    if (!nextItemById.has(prev.id)) {
      nextItems.push(prev);
    }
  }

  const basisChanged = usage.basis !== state.usageBasis;
  if (!hasContextDelta) {
    if (!hasItemDelta && !basisChanged) {
      return state;
    }
    return buildState(state.context, nextItems, usage.basis);
  }

  if (measured === undefined && state.context.measurement !== undefined) {
    throw new Error(
      "A fresh measurement is required for a mid-session context change",
    );
  }
  const transitionMeasured = measured ?? fallbackMeasured(state.context);
  const seedMeasured: Measured = {
    phase: "start",
    report: {
      totalWindow:
        state.context.available.basis === "total-window"
          ? state.context.available.tokens
          : null,
      freeSpace: null,
    },
    userSetting:
      state.context.available.basis === "user-setting"
        ? state.context.available.tokens
        : null,
  };

  let baseContext = state.context;
  if (residentSeeds.length > 0) {
    const priorMeasurement = baseContext.measurement;
    baseContext = changeContext(
      baseContext,
      { type: "load", items: residentSeeds },
      seedMeasured,
    );
    if (priorMeasurement) {
      baseContext = {
        ...baseContext,
        measurement: {
          freeSpace: priorMeasurement.freeSpace,
          residentItems: [
            ...priorMeasurement.residentItems,
            ...residentSeeds.map(({ id, kind, tokens }) => ({
              id,
              kind,
              tokens,
            })),
          ],
        },
      };
    }
  }

  const changes: ContextChange[] = [];
  if (toLoad.length > 0) {
    changes.push({ type: "load", items: toLoad });
  }
  if (toExpand.length > 0) {
    changes.push({ type: "expand", items: toExpand });
  }
  if (toUnloadIds.length > 0) {
    changes.push({
      type: "unload",
      ids: toUnloadIds,
      ...(toRemoveIds.length > 0 ? { removedIds: toRemoveIds } : {}),
    });
  }

  // A fresh free-space reading already accounts for every item currently in
  // context, including items loaded since the previous measurement. Preserve
  // their pre-observation token totals and add newly discovered resident seeds.
  const residentSnapshot = [
    ...state.context.items.map(({ id, kind, tokens, definitionInContext }) => ({
      id,
      kind,
      tokens,
      ...(definitionInContext === undefined ? {} : { definitionInContext }),
    })),
    ...residentSeeds,
  ];

  let nextContext = baseContext;
  if (changes.length > 0) {
    // Capture available and measurement from the pre-observation items so
    // newly loaded non-resident items in the same observation are not treated
    // as resident during subsequent expand/unload steps.
    let firstAvailable: AvailableContext | undefined;
    let firstMeasurement: ContextState["measurement"] | undefined;
    for (let i = 0; i < changes.length; i++) {
      nextContext = changeContext(
        nextContext,
        changes[i],
        transitionMeasured,
        residentSnapshot,
      );
      if (i === 0) {
        firstAvailable = nextContext.available;
        firstMeasurement = nextContext.measurement;
      }
    }
    nextContext = {
      available: firstAvailable!,
      items: nextContext.items,
      ...(firstMeasurement ? { measurement: firstMeasurement } : {}),
    };
  } else {
    nextContext = changeContext(
      nextContext,
      { type: "load", items: [] },
      transitionMeasured,
      residentSnapshot,
    );
  }

  if (toReplace.length > 0) {
    const replacements = new Map(toReplace.map((item) => [item.id, item]));
    nextContext = {
      ...nextContext,
      items: nextContext.items.map((item) => replacements.get(item.id) ?? item),
    };
  }

  return buildState(nextContext, nextItems, usage.basis);
}

export function updateUsageContextSetting(
  state: UsageContextState,
  userSetting: number | null,
): UsageContextState {
  const context = changeContext(
    state.context,
    { type: "load", items: [] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      userSetting,
    },
    state.context.items,
  );
  return buildState(context, state.items, state.usageBasis);
}

export function getScoreInput(state: UsageContextState): ScoreInputReport {
  return {
    input: state.scoreInput,
    usageBasis: state.usageBasis,
    contextBasis: state.contextBasis,
    usageEstimate: state.usageEstimate,
    estimate: state.estimate,
    contextEstimate: state.contextEstimate,
  };
}

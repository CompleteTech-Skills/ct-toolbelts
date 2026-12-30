import { calculateLoadScore } from "../../core/src/load-score.ts";
import {
  getScoreInput,
  usageItemId,
  type BridgedItem,
  type UsageContextState,
} from "../../core/src/usage-context-bridge.ts";
import {
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
  type UnloadDeps,
} from "./loaded-items.ts";
import { findRetained, type ItemInSession } from "./retained-items.ts";
import { describeScore } from "./score-warning.ts";

export type UsageUnloadSnapshotOptions = {
  personPresent?: boolean;
  multiplier?: number;
};

export type UsageUnloadObservationSource = {
  readState(): UsageContextState | Promise<UsageContextState>;
  unload(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  personPresent?: boolean;
  multiplier?: number;
};

function displayName(item: BridgedItem): string {
  if (item.kind === "tool" && item.serverId !== undefined) {
    return `${item.serverId}/${item.name}`;
  }
  return item.name;
}

export function buildLoadedSnapshot(
  state: UsageContextState,
  options: UsageUnloadSnapshotOptions = {},
): LoadedSnapshot {
  const contextById = new Map(
    state.context.items.map((item) => [item.id, item]),
  );
  const seenIds = new Set<string>();
  const loadedRows: LoadedRow[] = [];
  const sessionItems: ItemInSession[] = [];

  for (const item of state.items) {
    const expectedId = usageItemId(item);
    if (item.id !== expectedId) {
      throw new Error(
        `Usage item id ${item.id} does not match stable identity ${expectedId}`,
      );
    }
    if (seenIds.has(item.id)) {
      throw new RangeError(`Repeated item id: ${item.id}`);
    }
    seenIds.add(item.id);

    const contextItem = contextById.get(item.id);
    const name = displayName(item);
    const tokens = contextItem?.tokens ?? item.tokens;
    const definitionInContext =
      item.kind === "tool"
        ? contextItem?.kind === "tool" &&
          contextItem.definitionInContext !== undefined
          ? contextItem.definitionInContext
          : item.definitionInContext
        : undefined;
    const inContext = contextItem !== undefined && item.inContext;

    if (item.loaded) {
      loadedRows.push({
        id: item.id,
        kind: item.kind,
        name,
        tokens,
      });
    } else {
      sessionItems.push({
        id: item.id,
        kind: item.kind,
        name,
        tokens,
        loaded: false,
        inContext,
        ...(definitionInContext === undefined ? {} : { definitionInContext }),
      });
    }
  }

  const report = getScoreInput(state);
  const scoreInput =
    options.multiplier === undefined
      ? report.input
      : { ...report.input, multiplier: options.multiplier };
  const score = calculateLoadScore(scoreInput);
  const warning = describeScore(score, {
    estimate: report.estimate,
    usageBasis: report.usageBasis,
    contextBasis: report.contextBasis,
    usageEstimate: report.usageEstimate,
    contextEstimate: report.contextEstimate,
    personPresent: options.personPresent ?? true,
  });

  return {
    loaded: sortBySize(loadedRows),
    staying: sortBySize(findRetained(sessionItems)),
    warning,
  };
}

export function createUsageUnloadDeps(
  source: UsageUnloadObservationSource,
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
    async unload(id: string) {
      return await source.unload(id);
    },
  };
}

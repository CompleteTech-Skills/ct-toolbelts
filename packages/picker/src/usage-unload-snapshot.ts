import { calculateLoadScore } from "../../core/src/load-score.ts";
import {
  checkScoreSettings,
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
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
  /** Full validated score settings; cannot be combined with multiplier. */
  settings?: ScoreSettings;
  /** Legacy multiplier override using default thresholds; cannot be combined with settings. */
  multiplier?: number;
};

export type UsageUnloadObservationSource = {
  readState(): UsageContextState | Promise<UsageContextState>;
  unload(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  personPresent?: boolean;
  /** Full validated score settings; cannot be combined with multiplier. */
  settings?: ScoreSettings;
  /** Legacy multiplier override using default thresholds; cannot be combined with settings. */
  multiplier?: number;
};

function resolveScoreSettings(
  options: Pick<UsageUnloadSnapshotOptions, "settings" | "multiplier">,
): ScoreSettings | undefined {
  if (options.settings !== undefined && options.multiplier !== undefined) {
    throw new RangeError("Provide either settings or multiplier, not both.");
  }
  if (options.settings !== undefined) {
    return options.settings;
  }
  return undefined;
}

function checkLegacyMultiplier(multiplier: number): number {
  if (!Number.isFinite(multiplier) || multiplier < 0) {
    throw new RangeError("multiplier must be a finite non-negative number");
  }
  return multiplier;
}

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
        ...(item.estimated === undefined ? {} : { estimated: item.estimated }),
      });
    } else {
      sessionItems.push({
        id: item.id,
        kind: item.kind,
        name,
        tokens,
        loaded: false,
        inContext,
        ...(item.estimated === undefined ? {} : { estimated: item.estimated }),
        ...(definitionInContext === undefined ? {} : { definitionInContext }),
      });
    }
  }

  const report = getScoreInput(state);
  const { multiplier: stateMultiplier, ...loadInput } = report.input;
  const settings = resolveScoreSettings(options);
  const multiplier = options.multiplier ?? stateMultiplier;
  const score =
    settings !== undefined && options.settings !== undefined
      ? scoreWithSettings(loadInput, settings)
      : multiplier === undefined
        ? scoreWithSettings(loadInput, DEFAULT_SCORE_SETTINGS)
        : calculateLoadScore({
            ...loadInput,
            multiplier: checkLegacyMultiplier(multiplier),
          });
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
  const configured =
    source.settings === undefined && source.multiplier === undefined
      ? undefined
      : resolveScoreSettings(source);
  let settings: ScoreSettings | undefined;
  let multiplier: number | undefined;
  if (source.settings !== undefined && configured !== undefined) {
    const checked = checkScoreSettings(configured);
    if (!checked.ok) {
      throw new RangeError(checked.problems.join(" "));
    }
    settings = checked.settings;
  } else if (source.multiplier !== undefined) {
    multiplier = checkLegacyMultiplier(source.multiplier);
  }
  const options: UsageUnloadSnapshotOptions = {
    ...(source.personPresent === undefined
      ? {}
      : { personPresent: source.personPresent }),
    ...(settings === undefined ? {} : { settings }),
    ...(multiplier === undefined ? {} : { multiplier }),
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

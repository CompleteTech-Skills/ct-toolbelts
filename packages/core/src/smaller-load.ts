import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "./score-settings.ts";

export type RequestedItem = {
  id: string;
  name: string;
  kind: "skill" | "tool";
  tokens: number;
};

export type LoadContext = Omit<LoadScoreInput, "items"> & {
  alreadyLoaded: readonly LoadItem[];
  /** Complete validated score preferences, including their multiplier. */
  settings?: ScoreSettings;
};

export type LeftOut = {
  id: string;
  name: string;
  tokens: number;
  reason: string;
  ambiguousName?: boolean;
  requiredByWarning?: boolean;
};

export type LoadPlan =
  | {
      status: "go-ahead";
      score: LoadScore;
      items: RequestedItem[];
      leftOut: LeftOut[];
    }
  | {
      status: "waiting";
      score: LoadScore;
      limit: number;
      bySize: RequestedItem[];
      agentMessage: string;
    }
  | { status: "refused"; reason: string };

const UNATTENDED_LOAD_LIMIT = DEFAULT_SCORE_SETTINGS.strongWarning;

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function stripUnsafe(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareBySize(a: RequestedItem, b: RequestedItem): number {
  if (b.tokens !== a.tokens) {
    return b.tokens - a.tokens;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sortBySize(items: readonly RequestedItem[]): RequestedItem[] {
  return items.map((item) => ({ ...item })).sort(compareBySize);
}

function displayNames(
  items: readonly Pick<RequestedItem, "id" | "name">[],
  allItems: readonly Pick<RequestedItem, "id" | "name">[] = items,
) {
  const names = items.map((item) => stripUnsafe(item.name));
  const counts = new Map<string, number>();
  for (const item of allItems) {
    const name = stripUnsafe(item.name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return items.map((item, index) => {
    const name = names[index];
    return counts.get(name) === 1 &&
      !("ambiguousName" in item && item.ambiguousName)
      ? name
      : `${name} [${stripUnsafe(item.id)}]`;
  });
}

function resolveSettings(context: LoadContext): ScoreSettings | undefined {
  if (context.settings !== undefined && context.multiplier !== undefined) {
    throw new RangeError("Provide either settings or multiplier, not both.");
  }
  if (context.settings === undefined) {
    return undefined;
  }
  const checked = checkScoreSettings(context.settings);
  if (!checked.ok) {
    throw new RangeError(checked.problems.join(" "));
  }
  return checked.settings;
}

function scoreItems(
  items: readonly RequestedItem[],
  context: LoadContext,
  settings: ScoreSettings | undefined,
): LoadScore {
  const {
    alreadyLoaded,
    settings: _settings,
    multiplier: _multiplier,
    ...scoreInput
  } = context;
  const loadedItems: LoadItem[] = [
    ...alreadyLoaded,
    ...items.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: true,
    })),
  ];
  if (settings !== undefined) {
    return scoreWithSettings({ ...scoreInput, items: loadedItems }, settings);
  }
  return calculateLoadScore({
    ...scoreInput,
    ...(context.multiplier !== undefined
      ? { multiplier: context.multiplier }
      : {}),
    items: loadedItems,
  });
}

function mustWait(score: LoadScore): boolean {
  return score.level === "strong-warning" || score.contextCapacity === 0;
}

function buildOmissionReason(
  fullScore: LoadScore,
  limit: number,
): {
  reason: string;
  requiredByWarning: boolean;
} {
  if (mustWait(fullScore)) {
    return {
      reason: `Left out because the full load scored ${fullScore.display} (limit ${limit}).`,
      requiredByWarning: true,
    };
  }
  if (fullScore.contextCapacity === null) {
    return {
      reason: `Left out of the selected subset; the full load score is ${fullScore.display} (limit ${limit}) and the warning did not require leaving it out.`,
      requiredByWarning: false,
    };
  }
  return {
    reason: `Left out of the selected subset; the full load scored ${fullScore.display} (limit ${limit}) and would already fit.`,
    requiredByWarning: false,
  };
}

function buildAgentMessage(
  score: LoadScore,
  bySize: readonly RequestedItem[],
  requested: readonly RequestedItem[],
  limit: number,
): string {
  const smallerChoiceMessage =
    score.contextCapacity === 0
      ? "The context size is unknown, so no smaller choice goes ahead."
      : `A smaller choice under ${limit} goes ahead.`;
  const names = displayNames(bySize, requested);
  const lines = [
    `Load score is ${score.display} (limit ${limit}).`,
    "The full load still waits for the user. Do not confirm it for the user.",
    smallerChoiceMessage,
    "Items by size:",
    ...bySize.map((item, index) => `- ${names[index]} (${item.tokens} tokens)`),
  ];
  return lines.join("\n");
}

/**
 * Plan a load when no user is present to confirm a strong warning.
 *
 * There is no confirmation parameter and this function never returns
 * `go-ahead` at `strong-warning` (or when `contextCapacity` is `0`).
 *
 * The caller keeps the original request waiting so the user can still
 * answer it later.
 */
export function planUnattendedLoad(
  requested: readonly RequestedItem[],
  context: LoadContext,
  chosenIds?: readonly string[],
): LoadPlan {
  const settings = resolveSettings(context);
  const limit = settings?.strongWarning ?? UNATTENDED_LOAD_LIMIT;

  if (requested.length === 0) {
    return { status: "refused", reason: "No items were requested." };
  }

  const byId = new Map<string, RequestedItem>();
  for (const item of requested) {
    if (byId.has(item.id)) {
      return {
        status: "refused",
        reason: `Duplicate requested item id: ${stripUnsafe(item.id)}`,
      };
    }
    byId.set(item.id, item);
  }

  let chosen: RequestedItem[];
  let chosenSet: Set<string> | null = null;
  if (chosenIds === undefined) {
    chosen = requested.map((item) => ({ ...item }));
  } else {
    if (chosenIds.length === 0) {
      return { status: "refused", reason: "No items were chosen." };
    }
    chosenSet = new Set<string>();
    chosen = [];
    for (const id of chosenIds) {
      if (chosenSet.has(id)) {
        return {
          status: "refused",
          reason: `Duplicate chosen item id: ${stripUnsafe(id)}`,
        };
      }
      const item = byId.get(id);
      if (item === undefined) {
        return {
          status: "refused",
          reason: `Chosen item id was not requested: ${stripUnsafe(id)}`,
        };
      }
      chosenSet.add(id);
      chosen.push({ ...item });
    }
  }

  const score = scoreItems(chosen, context, settings);
  if (mustWait(score)) {
    const bySize = sortBySize(chosen);
    return {
      status: "waiting",
      score,
      limit,
      bySize,
      agentMessage: buildAgentMessage(score, bySize, requested, limit),
    };
  }

  if (chosenSet === null || chosenSet.size === requested.length) {
    return { status: "go-ahead", score, items: chosen, leftOut: [] };
  }

  const fullScore = scoreItems(requested, context, settings);
  const { reason, requiredByWarning } = buildOmissionReason(fullScore, limit);
  const leftOutItems = sortBySize(
    requested.filter((item) => !chosenSet.has(item.id)),
  );
  const nameCounts = new Map<string, number>();
  for (const item of requested) {
    const name = stripUnsafe(item.name);
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  const leftOut: LeftOut[] = leftOutItems.map((item) => ({
    id: item.id,
    name: item.name,
    tokens: item.tokens,
    ambiguousName: (nameCounts.get(stripUnsafe(item.name)) ?? 0) > 1,
    requiredByWarning,
    reason,
  }));

  return { status: "go-ahead", score, items: chosen, leftOut };
}

/**
 * Format the returning-user summary of items left out of an unattended load.
 * Returns an empty string when nothing was left out.
 */
export function whatWasLeftOut(
  score: LoadScore,
  leftOut: readonly LeftOut[],
  limit: number = UNATTENDED_LOAD_LIMIT,
): string {
  if (leftOut.length === 0) {
    return "";
  }
  const names = displayNames(leftOut);
  const selectedSubsetOnly = leftOut.every(
    (item) => item.requiredByWarning === false,
  );
  const header = selectedSubsetOnly
    ? `Items left out of the selected subset (score ${score.display}, limit ${limit}):`
    : `Items left out so the load could go ahead (score ${score.display}, limit ${limit}):`;
  const lines = [
    header,
    ...leftOut.map(
      (item, index) =>
        `- ${names[index]} (${item.tokens} tokens): ${stripUnsafe(item.reason)}`,
    ),
    "You can still load them.",
  ];
  return lines.join("\n");
}

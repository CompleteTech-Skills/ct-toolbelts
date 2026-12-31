import { calculateLoadScore } from "./load-score.ts";
import type { LoadItem, LoadScore, LoadScoreInput } from "./load-score.ts";
import { scoreWithSettings } from "./score-settings.ts";
import type { ScoreSettings } from "./score-settings.ts";
import type { CacheFile } from "./search-cache.ts";

export type CodeModeGain = "gain" | "no-gain" | "not-measured";
export type CodeModeComparison = {
  normal: LoadScore;
  codeMode: LoadScore;
  normalTokens: number;
  codeModeTokens: number;
  lowersLevel: boolean;
};

type ChoiceState = {
  format: 1;
  all: boolean | null;
  belts: Record<string, { on?: boolean; asked?: true }>;
};

const levels = ["good", "warning", "slow-down", "strong-warning"] as const;
const queues = new WeakMap<CacheFile, Promise<void>>();

export function compareCodeMode(o: {
  items: readonly LoadItem[];
  context: Omit<LoadScoreInput, "items">;
  listingTokens: number;
  settings?: ScoreSettings;
}): CodeModeComparison {
  if (!Number.isFinite(o.listingTokens) || o.listingTokens < 0) {
    throw new RangeError("listingTokens must be finite and non-negative");
  }
  const score = (items: readonly LoadItem[]): LoadScore =>
    o.settings
      ? scoreWithSettings({ ...o.context, items }, o.settings)
      : calculateLoadScore({ ...o.context, items });
  const normal = score(o.items);
  const codeItems = o.items.map((item) => ({
    ...item,
    ...(item.kind === "tool" &&
    !item.resident &&
    !item.inContext &&
    !item.definitionInContext
      ? { definitionInContext: false }
      : {}),
  }));
  // Fold listing text into an item already present in context, so it adds tokens
  // without changing the loaded item count.
  const listingItem = codeItems.find(
    (item) =>
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false),
  );
  if (listingItem) {
    if (listingItem.resident && listingItem.residentTokens === undefined) {
      listingItem.residentTokens = listingItem.tokens;
    }
    listingItem.tokens += o.listingTokens;
  }
  const calculatedItems = listingItem
    ? codeItems
    : [
        ...codeItems,
        {
          kind: "skill" as const,
          tokens: o.listingTokens,
          loaded: false,
          inContext: true,
        },
      ];
  const calculated = o.settings
    ? listingItem
      ? score(calculatedItems)
      : (() => {
          const raw = calculateLoadScore(
            {
              ...o.context,
              items: calculatedItems,
              multiplier: o.settings!.multiplier,
            },
            -1,
          );
          const shown = Number(raw.display);
          const level: LoadScore["level"] =
            raw.level === null
              ? null
              : shown >= o.settings!.strongWarning
                ? "strong-warning"
                : shown >= o.settings!.slowDown
                  ? "slow-down"
                  : shown >= o.settings!.warning
                    ? "warning"
                    : "good";
          return { ...raw, level };
        })()
    : calculateLoadScore(
        { ...o.context, items: calculatedItems },
        listingItem ? 0 : -1,
      );
  const codeMode = calculated;
  const rank = (level: LoadScore["level"]): number =>
    level === null ? -1 : levels.indexOf(level);
  return {
    normal,
    codeMode,
    normalTokens: normal.tokensUsed,
    codeModeTokens: codeMode.tokensUsed,
    lowersLevel:
      rank(codeMode.level) >= 0 && rank(normal.level) > rank(codeMode.level),
  };
}

function validBelt(belt: string): void {
  if (typeof belt !== "string" || belt.length < 1 || belt.length > 200) {
    throw new TypeError("belt must be a library id from 1 to 200 characters");
  }
}

function readState(text: string | undefined): ChoiceState {
  if (text === undefined)
    return { format: 1, all: null, belts: Object.create(null) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError("Code mode choices file is malformed");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("Code mode choices file is malformed");
  }
  const value = parsed as Record<string, unknown>;
  if (
    value.format !== 1 ||
    !(value.all === null || typeof value.all === "boolean") ||
    !value.belts ||
    typeof value.belts !== "object" ||
    Array.isArray(value.belts)
  ) {
    throw new TypeError("Code mode choices file is malformed");
  }
  const belts = Object.create(null) as ChoiceState["belts"];
  for (const [id, entry] of Object.entries(value.belts)) {
    if (
      id.length < 1 ||
      id.length > 200 ||
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry)
    ) {
      throw new TypeError("Code mode choices file is malformed");
    }
    const choice = entry as Record<string, unknown>;
    if (
      Object.keys(choice).some((key) => key !== "on" && key !== "asked") ||
      ("on" in choice && typeof choice.on !== "boolean") ||
      ("asked" in choice && choice.asked !== true)
    ) {
      throw new TypeError("Code mode choices file is malformed");
    }
    belts[id] = {
      ...(typeof choice.on === "boolean" ? { on: choice.on } : {}),
      ...(choice.asked ? { asked: true } : {}),
    };
  }
  return { format: 1, all: value.all, belts };
}

export function openCodeModeChoices(file: CacheFile) {
  async function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const previous = queues.get(file) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    queues.set(
      file,
      previous.then(() => current),
    );
    await previous;
    try {
      return file.withLock ? await file.withLock(operation) : await operation();
    } finally {
      release();
    }
  }
  async function update(change: (state: ChoiceState) => void): Promise<void> {
    await serialized(async () => {
      const state = readState(await file.read());
      change(state);
      await file.replace(JSON.stringify(state));
    });
  }
  return {
    async isOn(belt: string): Promise<boolean> {
      validBelt(belt);
      try {
        const state = readState(await file.read());
        return Object.hasOwn(state.belts, belt) &&
          state.belts[belt]?.on !== undefined
          ? state.belts[belt]!.on!
          : (state.all ?? false);
      } catch {
        return false;
      }
    },
    async setBelt(belt: string, on: boolean): Promise<void> {
      validBelt(belt);
      if (typeof on !== "boolean") throw new TypeError("on must be a boolean");
      await update((state) => {
        state.belts[belt] = { ...state.belts[belt], on };
      });
    },
    async setAll(on: boolean): Promise<void> {
      if (typeof on !== "boolean") throw new TypeError("on must be a boolean");
      await update((state) => {
        state.all = on;
        state.belts = Object.create(null) as ChoiceState["belts"];
      });
    },
    async suggest(o: {
      belt: string;
      gain: CodeModeGain;
      comparison: CodeModeComparison;
    }): Promise<{ text: string } | null> {
      try {
        validBelt(o.belt);
      } catch {
        return null;
      }
      if (!o.comparison.lowersLevel || o.gain === "no-gain") return null;
      try {
        let suggested = false;
        await update((state) => {
          if (state.all !== null || Object.hasOwn(state.belts, o.belt)) return;
          state.belts[o.belt] = { asked: true };
          suggested = true;
        });
        if (!suggested) return null;
        const { normal, codeMode, normalTokens, codeModeTokens } = o.comparison;
        const gainText =
          o.gain === "not-measured"
            ? "The saving has not been measured in this agent. "
            : "";
        return {
          text: `${gainText}Code mode may lower this belt's load level. Normal: ${normal.display} (${normal.level ?? "unknown"}), about ${normalTokens} tokens. Code mode: ${codeMode.display} (${codeMode.level ?? "unknown"}), about ${codeModeTokens} tokens. Both scores and token counts are estimates.`,
        };
      } catch {
        return null;
      }
    },
  };
}

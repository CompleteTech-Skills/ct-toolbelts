import {
  addDecimalNumbers,
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import {
  checkScoreSettings,
  scoreWithSettings,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import { el, type PickerView } from "./picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
  type ItemInSession,
  type NewSessionSupport,
} from "./retained-items.ts";
import { describeScore } from "./score-warning.ts";

export type RetainedScoreSnapshot = Omit<LoadScoreInput, "items"> & {
  readonly items: readonly (ItemInSession & LoadItem)[];
};

export type RetainedSessionScorePreview = PickerView & {
  readonly retainedTokens: number;
  readonly currentScore: LoadScore;
  readonly withoutRetained: LoadScore;
};

function displayed(score: LoadScore): string {
  const { label } = describeScore(score, {
    estimate: true,
    personPresent: true,
  });
  return `${score.display} (${label})`;
}

function tokens(count: number): string {
  return `${count} ${count === 1 ? "token" : "tokens"}`;
}

function comparison(current: LoadScore, without: LoadScore): string {
  if (current.contextCapacity === null) {
    return "Context capacity is unknown, so neither score is available.";
  }
  if (current.contextCapacity === 0) {
    return "No context space remains, so neither score is available.";
  }
  return `The current load score is ${displayed(current)}. For illustration, the score without these items at the current capacity of ${tokens(current.contextCapacity)} would be ${displayed(without)}. A new session may have different capacity and pins.`;
}

/** Use the same identified items for the retained list and both scores. */
export function buildRetainedSessionScorePreview({
  snapshot,
  newSession,
  settings,
}: {
  readonly snapshot: RetainedScoreSnapshot;
  readonly newSession: NewSessionSupport;
  readonly settings?: ScoreSettings;
}): RetainedSessionScorePreview {
  // Read each observation once. Session fields can be backed by getters.
  const items = snapshot.items.map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    tokens: item.tokens,
    loaded: item.loaded,
    inContext: item.inContext,
    definitionInContext: item.definitionInContext,
    resident: item.resident,
    residentTokens: item.residentTokens,
  }));
  const context = {
    totalContext: snapshot.totalContext,
    freeContext: snapshot.freeContext,
    residentCount: snapshot.residentCount,
    residentTokens: snapshot.residentTokens,
    multiplier: snapshot.multiplier,
  };
  if (settings !== undefined && context.multiplier !== undefined) {
    throw new RangeError("Provide either settings or multiplier, not both.");
  }
  const checked =
    settings === undefined ? undefined : checkScoreSettings(settings);
  if (checked && !checked.ok) {
    throw new RangeError(checked.problems.join(" "));
  }
  const score = (rows: readonly LoadItem[]) =>
    checked === undefined
      ? calculateLoadScore({ ...context, items: rows })
      : scoreWithSettings({ ...context, items: rows }, checked.settings);

  const title = "How unloaded items affect the load score";
  const retained = findRetained(items);
  const currentScore = score(items);
  const section = retainedSection(retained, newSession);
  if (!section) {
    return {
      title,
      retainedTokens: 0,
      currentScore,
      withoutRetained: currentScore,
      body: [],
      announcement: null,
    };
  }

  const ids = new Set(retained.map((item) => item.id));
  const withoutRetained = score(
    items.map((item) => {
      if (!ids.has(item.id)) return item;
      // Keep the measurement that contributes to capacity even when the
      // item's current text is excluded from the illustration.
      return {
        ...item,
        inContext: false,
        residentTokens: item.resident
          ? (item.residentTokens ?? item.tokens)
          : undefined,
      };
    }),
  );
  const retainedTokens = retained.reduce(
    (sum, item) => addDecimalNumbers(sum, item.tokens),
    0,
  );
  const summary = `Text from ${retained.length} unloaded ${retained.length === 1 ? "item" : "items"} still uses an estimated ${tokens(retainedTokens)}. Another unload cannot clear this text.`;
  const explanation = comparison(currentScore, withoutRetained);
  const preview = el(
    "section",
    {},
    el("h2", {}, "Score with and without retained text"),
    el("p", {}, summary),
    el("p", {}, explanation),
  );

  return {
    title,
    retainedTokens,
    currentScore,
    withoutRetained,
    body: [preview, section],
    announcement: [summary, explanation, retainedAnnouncement(retained)].join(
      " ",
    ),
  };
}

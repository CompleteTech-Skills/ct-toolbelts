import {
  changeContext,
  startContext,
  toLoadScoreInput,
  type ContextReport,
  type ContextState,
  type Measured,
} from "../../core/src/available-context.ts";
import {
  chooseContextSize,
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
} from "../../core/src/context-size-setting.ts";
import {
  calculateLoadScore,
  type LoadScoreLevel,
} from "../../core/src/load-score.ts";
import { readContextSize } from "./context-size-view.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

const MINIMUM_TOKENS = 1_000;
const MAXIMUM_TOKENS = 100_000_000;

const LEVEL_LABELS: Readonly<Record<LoadScoreLevel, string>> = {
  good: "Good",
  warning: "Warning",
  "slow-down": "Slow down",
  "strong-warning": "Strong warning",
};

export type ContextAnswerRoundingPreviewInput = {
  readonly key: ContextKey;
  readonly report: ContextReport;
  readonly saved: ContextSizeAnswer;
  readonly exactTokens: number;
  readonly alternativeValues: ActionValues;
  readonly phase?: Measured["phase"];
  readonly context?: ContextState;
  /** Set false only when replaying the context's original free-space reading. */
  readonly freshMeasurement?: boolean;
};

export type ContextAnswerRoundingEstimate = {
  readonly candidateTokens: number;
  readonly windowTokens: number | null;
  readonly windowLabel: string;
  readonly freeSpaceTokens: number | null;
  readonly freeSpaceIsEstimate: boolean;
  readonly freeSpaceLabel: string;
  readonly exceedsOccupancy: boolean;
  readonly scoreDisplay: string;
  readonly level: LoadScoreLevel | null;
  readonly levelLabel: string;
};

export type ContextAnswerRoundingPreview = {
  readonly key: Readonly<ContextKey>;
  readonly saved: ContextSizeAnswer;
  readonly exactTokens: number;
  readonly alternativeStatus: "absent" | "valid" | "invalid";
  readonly alternativeTokens: number | null;
  readonly alternativeProblem: string | null;
  readonly differenceTokens: number | null;
  readonly reportTakesPriority: boolean;
  readonly priorityReason: string | null;
  readonly exact: ContextAnswerRoundingEstimate;
  readonly alternative: ContextAnswerRoundingEstimate | null;
  readonly levelChanged: boolean;
  readonly levelChangeSummary: string | null;
  readonly announcement: string | null;
};

function validateKey(key: ContextKey): void {
  if (
    typeof key?.agent !== "string" ||
    key.agent.trim() === "" ||
    typeof key?.model !== "string" ||
    key.model.trim() === ""
  ) {
    throw new TypeError("agent and model must not be blank");
  }
}

function validateExactTokens(tokens: number): void {
  if (
    !Number.isSafeInteger(tokens) ||
    tokens < MINIMUM_TOKENS ||
    tokens > MAXIMUM_TOKENS
  ) {
    throw new RangeError(
      `exact context size must be a whole number from ${MINIMUM_TOKENS} to ${MAXIMUM_TOKENS}`,
    );
  }
}

// Like load-score, use each input's decimal representation. Keep the
// resident delta exact even when it is tiny compared with the resident total.
function remainingSpace(context: ContextState) {
  const { measurement, available } = context;
  const limit = measurement?.freeSpace ?? available.tokens;
  if (limit === null) {
    return {
      freeSpaceTokens: null,
      freeSpaceIsEstimate: true,
      exceedsOccupancy: false,
    };
  }

  let units = 0n;
  let scale = 0;
  function addTokens(tokens: number): void {
    const [mantissa, exponent = "0"] = tokens.toString().split("e");
    const [whole, fraction = ""] = mantissa.split(".");
    const places = fraction.length - Number(exponent);
    if (places > scale) {
      units *= 10n ** BigInt(places - scale);
      scale = places;
    }
    units += BigInt(whole + fraction) * 10n ** BigInt(scale - places);
  }

  // Equal token totals can hide a different load. Cancel only exact matches.
  const unmatched = new Map(
    measurement?.residentItems.map((item) => [item.id, item]),
  );
  let residentsChanged = false;
  for (const item of context.items) {
    if (item.kind === "tool" && item.definitionInContext === false) continue;
    const measured = unmatched.get(item.id);
    if (measured?.kind === item.kind && measured.tokens === item.tokens) {
      unmatched.delete(item.id);
    } else {
      residentsChanged = true;
      addTokens(-item.tokens);
    }
  }
  for (const item of unmatched.values()) addTokens(item.tokens);
  const freeSpaceIsEstimate =
    measurement === undefined || residentsChanged || unmatched.size > 0;
  addTokens(limit);
  return {
    freeSpaceTokens: units < 0n ? null : Number(`${units}e-${scale}`),
    freeSpaceIsEstimate,
    exceedsOccupancy: units < 0n,
  };
}

function usesReportedFreeSpace(
  input: ContextAnswerRoundingPreviewInput,
): boolean {
  return input.phase !== "start" && input.report.freeSpace !== null;
}

function priorityReason(
  input: ContextAnswerRoundingPreviewInput,
): string | null {
  if (usesReportedFreeSpace(input)) {
    return input.report.totalWindow === null
      ? "The agent's reported free space takes precedence over the exact and alternative values."
      : "The agent's reported free space and full context window take precedence over the exact and alternative values.";
  }
  if (input.report.totalWindow !== null) {
    return "The agent's reported full context window takes precedence over the exact and alternative values.";
  }
  return null;
}

function evaluateCandidate(
  input: ContextAnswerRoundingPreviewInput,
  candidateTokens: number,
): ContextAnswerRoundingEstimate {
  const { report, phase = "mid-session" } = input;
  const previous = input.context?.measurement;
  const reuse =
    usesReportedFreeSpace(input) &&
    input.freshMeasurement === false &&
    previous?.freeSpace === report.freeSpace;
  const context = changeContext(
    input.context ?? startContext({ report, userSetting: candidateTokens }),
    { type: "load", items: [] },
    { phase, report, userSetting: candidateTokens },
    reuse ? previous.residentItems : undefined,
  );

  const selected = chooseContextSize(report.totalWindow, {
    state: "set",
    tokens: candidateTokens,
  });
  const windowTokens = selected?.tokens ?? null;
  const windowLabel =
    selected === null
      ? "Full context window: not set"
      : !selected.estimate
        ? `Full context window (agent reported): ${windowTokens} tokens`
        : context.available.basis === "free-space"
          ? `Full context window setting: ${windowTokens} tokens (estimate; agent reports free space)`
          : `Full context window setting: ${windowTokens} tokens (estimate)`;

  const score = calculateLoadScore(toLoadScoreInput(context));
  const { freeSpaceTokens, freeSpaceIsEstimate, exceedsOccupancy } =
    remainingSpace(context);
  const levelLabel =
    score.level === null ? "Unknown" : LEVEL_LABELS[score.level];

  return Object.freeze({
    candidateTokens,
    windowTokens,
    windowLabel,
    freeSpaceTokens,
    freeSpaceIsEstimate,
    freeSpaceLabel: freeSpaceText(freeSpaceTokens, freeSpaceIsEstimate),
    exceedsOccupancy,
    scoreDisplay: score.display,
    level: score.level,
    levelLabel,
  });
}

function summarizeLevelChange(
  exact: ContextAnswerRoundingEstimate,
  alternative: ContextAnswerRoundingEstimate,
): string {
  if (exact.level === alternative.level) {
    return `Displayed level stays ${exact.levelLabel}.`;
  }
  return `Displayed level changes from ${exact.levelLabel} to ${alternative.levelLabel}.`;
}

/**
 * Compares an exact context window token value against a caller-entered
 * alternative for the same agent and model using the current load snapshot.
 * Never silently rounds either value or alters the saved answer.
 */
export function previewContextAnswerRounding(
  input: ContextAnswerRoundingPreviewInput,
): ContextAnswerRoundingPreview {
  validateKey(input.key);
  validateExactTokens(input.exactTokens);

  const hasAlternative = Object.hasOwn(input.alternativeValues, "tokens");
  const checked = hasAlternative
    ? readContextSize(input.alternativeValues)
    : null;
  const alternativeStatus =
    checked === null ? "absent" : checked.ok ? "valid" : "invalid";
  const alternativeTokens =
    checked !== null && checked.ok ? checked.tokens : null;
  const alternativeProblem =
    checked !== null && !checked.ok ? checked.message : null;

  const reason = priorityReason(input);
  const exact = evaluateCandidate(input, input.exactTokens);
  const alternative =
    alternativeTokens === null
      ? null
      : evaluateCandidate(input, alternativeTokens);

  const differenceTokens =
    alternativeTokens === null ? null : alternativeTokens - input.exactTokens;
  const levelChanged =
    alternative !== null && exact.level !== alternative.level;
  const levelChangeSummary =
    alternative === null ? null : summarizeLevelChange(exact, alternative);

  const announcement =
    alternativeProblem ??
    (alternative === null
      ? null
      : reason !== null
        ? `Comparing ${input.exactTokens} tokens with ${alternativeTokens} tokens. ${reason} ${levelChangeSummary}`
        : `Comparing ${input.exactTokens} tokens with ${alternativeTokens} tokens. Exact estimated ${exact.freeSpaceLabel}; alternative estimated ${alternative.freeSpaceLabel}. ${levelChangeSummary}`);

  return Object.freeze({
    key: Object.freeze({ agent: input.key.agent, model: input.key.model }),
    saved: Object.freeze({ ...input.saved }),
    exactTokens: input.exactTokens,
    alternativeStatus,
    alternativeTokens,
    alternativeProblem,
    differenceTokens,
    reportTakesPriority: reason !== null,
    priorityReason: reason,
    exact,
    alternative,
    levelChanged,
    levelChangeSummary,
    announcement,
  });
}

function savedAnswerLabel(saved: ContextSizeAnswer): string {
  if (saved.state === "set") {
    return `Saved answer: ${saved.tokens} tokens (estimate; unchanged)`;
  }
  return `Saved answer: ${saved.state} (unchanged)`;
}

function formatDifference(diff: number): string {
  if (diff === 0) return "Difference: 0 tokens (same value)";
  return diff > 0
    ? `Difference: +${diff} tokens`
    : `Difference: ${diff} tokens`;
}

export function contextAnswerRoundingPreview(
  input: ContextAnswerRoundingPreviewInput,
): PickerView {
  const preview = previewContextAnswerRounding(input);

  return {
    title: "Context size rounding preview",
    body: [
      el(
        "p",
        {},
        `Comparison for ${preview.key.agent} and ${preview.key.model}.`,
      ),
      el("p", {}, savedAnswerLabel(preview.saved)),
      el("p", {}, `Exact value: ${preview.exactTokens} tokens (not rounded).`),
      el("p", {}, `Exact ${preview.exact.windowLabel}`),
      el("p", {}, `Exact ${preview.exact.freeSpaceLabel}`),
      el(
        "p",
        {},
        `Exact displayed level: ${preview.exact.levelLabel} (score ${preview.exact.scoreDisplay})`,
      ),
      ...(preview.exact.exceedsOccupancy
        ? [
            el(
              "p",
              { class: "error" },
              usesReportedFreeSpace(input)
                ? "Additional occupancy exceeds the measured free space."
                : preview.reportTakesPriority
                  ? "Current occupancy exceeds the reported full context window."
                  : "Current occupancy exceeds the exact context window estimate.",
            ),
          ]
        : []),
      ...(preview.priorityReason === null
        ? []
        : [el("p", {}, preview.priorityReason)]),
      ...(preview.alternativeProblem === null
        ? []
        : [
            el(
              "p",
              { class: "error", role: "alert" },
              preview.alternativeProblem,
            ),
          ]),
      ...(preview.alternative === null
        ? []
        : [
            el(
              "p",
              {},
              `Alternative value: ${preview.alternativeTokens} tokens (caller-entered; not saved).`,
            ),
            el("p", {}, formatDifference(preview.differenceTokens ?? 0)),
            el("p", {}, `Alternative ${preview.alternative.windowLabel}`),
            el("p", {}, `Alternative ${preview.alternative.freeSpaceLabel}`),
            el(
              "p",
              {},
              `Alternative displayed level: ${preview.alternative.levelLabel} (score ${preview.alternative.scoreDisplay})`,
            ),
            ...(!preview.reportTakesPriority &&
            preview.alternative.exceedsOccupancy
              ? [
                  el(
                    "p",
                    { class: "error" },
                    "Current occupancy exceeds the alternative context window estimate.",
                  ),
                ]
              : []),
            ...(preview.levelChangeSummary === null
              ? []
              : [el("p", {}, preview.levelChangeSummary)]),
          ]),
      el(
        "p",
        {},
        "Neither value is automatically rounded, and the saved answer is unchanged.",
      ),
    ],
    announcement: preview.announcement,
  };
}

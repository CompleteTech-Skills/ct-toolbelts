import type { ScoreSettings } from "../../core/src/score-settings.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  scoreSettingsConfirmationImpact,
  scoreSettingsConfirmationImpactSection,
  type ScoreSettingsConfirmationImpact,
  type ScoreSettingsConfirmationImpactRow,
} from "./score-settings-confirmation-impact.ts";
import {
  reviewScoreSettingsEditRebase,
  type ScoreSettingsEditRebaseInput,
  type ScoreSettingsEditRebaseReview,
} from "./score-settings-edit-rebase.ts";
import { plainDecimal } from "./score-settings-view.ts";

export type SuppressedForecastReason =
  "conflict" | "invalid-submitted" | "invalid-combined";

export type RebasedConfirmationForecast = {
  readonly baseline: Readonly<ScoreSettings>;
  readonly proposed: Readonly<ScoreSettings>;
  readonly impact: Extract<ScoreSettingsConfirmationImpact, { valid: true }>;
  readonly starts: readonly ScoreSettingsConfirmationImpactRow[];
  readonly stops: readonly ScoreSettingsConfirmationImpactRow[];
  readonly unchanged: readonly ScoreSettingsConfirmationImpactRow[];
  readonly unknown: readonly ScoreSettingsConfirmationImpactRow[];
  readonly startsExamples: readonly string[];
  readonly stopsExamples: readonly string[];
  readonly summary: string;
};

export type SettingsRebasedConfirmationPreview =
  | {
      readonly status: "available";
      readonly rebase: ScoreSettingsEditRebaseReview;
      readonly suppressedReason: null;
      readonly forecast: RebasedConfirmationForecast;
      readonly problems: readonly [];
      readonly readOnly: true;
      readonly saved: false;
      readonly view: PickerView;
    }
  | {
      readonly status: "suppressed";
      readonly rebase: ScoreSettingsEditRebaseReview;
      readonly suppressedReason: SuppressedForecastReason;
      readonly forecast: null;
      readonly problems: readonly string[];
      readonly readOnly: true;
      readonly saved: false;
      readonly view: PickerView;
    };

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function settingsToActionValues(settings: ScoreSettings): ActionValues {
  return {
    warning: [plainDecimal(settings.warning)],
    slowDown: [plainDecimal(settings.slowDown)],
    strongWarning: [plainDecimal(settings.strongWarning)],
    multiplier: [plainDecimal(settings.multiplier)],
  };
}

function buildForecastSummary(
  startsExamples: readonly string[],
  stopsExamples: readonly string[],
): string {
  const parts: string[] = [];
  if (startsExamples.length > 0) {
    parts.push(`Newly requires confirmation: ${startsExamples.join("; ")}.`);
  }
  if (stopsExamples.length > 0) {
    parts.push(`Stops requiring confirmation: ${stopsExamples.join("; ")}.`);
  }
  if (parts.length === 0) {
    return "No example load changes whether confirmation is required compared with the latest saved settings.";
  }
  return parts.join(" ");
}

function suppressedExplanation(reason: SuppressedForecastReason): string {
  switch (reason) {
    case "conflict":
      return "Combined confirmation forecast suppressed because both sides changed at least one setting to different values.";
    case "invalid-submitted":
      return "Combined confirmation forecast suppressed because at least one submitted setting is invalid.";
    case "invalid-combined":
      return "Combined confirmation forecast suppressed because the combined settings fail validation.";
  }
}

function buildExampleListSection(
  heading: string,
  examples: readonly string[],
): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, heading),
    el("ul", {}, ...examples.map((example) => el("li", {}, example))),
  );
}

export function previewSettingsRebasedConfirmation(
  input: ScoreSettingsEditRebaseInput,
): SettingsRebasedConfirmationPreview {
  const rebase = reviewScoreSettingsEditRebase(input);

  const hasInvalidSubmitted = rebase.fields.some(
    (field) => !field.submitted.valid,
  );
  if (
    rebase.hasConflicts ||
    hasInvalidSubmitted ||
    rebase.combinedProposal === null ||
    rebase.combinedCheck === null ||
    !rebase.combinedCheck.ok
  ) {
    const suppressedReason: SuppressedForecastReason = rebase.hasConflicts
      ? "conflict"
      : hasInvalidSubmitted ||
          rebase.combinedProposal === null ||
          rebase.combinedCheck === null
        ? "invalid-submitted"
        : "invalid-combined";

    const explanation = suppressedExplanation(suppressedReason);
    const body: ViewNode[] = [
      el(
        "p",
        {},
        "Read-only confirmation preview for combining your draft with the latest saved score settings. Nothing has been saved.",
      ),
      el("p", {}, explanation),
    ];

    if (rebase.problems.length > 0) {
      body.push(
        el(
          "ul",
          { class: "error", role: "alert" },
          ...rebase.problems.map((problem) => el("li", {}, problem)),
        ),
      );
    }

    if (rebase.conflicts.length > 0) {
      body.push(
        el(
          "section",
          {},
          el("h2", {}, "Conflicting fields"),
          el(
            "ul",
            {},
            ...rebase.conflicts.map((field) =>
              el(
                "li",
                {},
                `${field.label}: you submitted ${field.submitted.raw ?? "(missing)"}, latest saved is ${field.latestText}.`,
              ),
            ),
          ),
        ),
      );
    }

    const announcement =
      rebase.problems.length > 0
        ? `${explanation} ${rebase.problems.join(" ")}`
        : explanation;

    return Object.freeze({
      status: "suppressed" as const,
      rebase,
      suppressedReason,
      forecast: null,
      problems: rebase.problems,
      readOnly: true as const,
      saved: false as const,
      view: deepFreeze({
        title: "Rebased score settings confirmation preview",
        body,
        announcement,
      }),
    });
  }

  const proposalValues = settingsToActionValues(rebase.combinedProposal);
  const impact = scoreSettingsConfirmationImpact(rebase.latest, proposalValues);
  if (!impact.valid) {
    const explanation = suppressedExplanation("invalid-combined");
    const problems = Object.freeze([...impact.problems]);
    return Object.freeze({
      status: "suppressed" as const,
      rebase,
      suppressedReason: "invalid-combined" as const,
      forecast: null,
      problems,
      readOnly: true as const,
      saved: false as const,
      view: deepFreeze({
        title: "Rebased score settings confirmation preview",
        body: [
          el(
            "p",
            {},
            "Read-only confirmation preview for combining your draft with the latest saved score settings. Nothing has been saved.",
          ),
          el("p", {}, explanation),
          el(
            "ul",
            { class: "error", role: "alert" },
            ...problems.map((problem) => el("li", {}, problem)),
          ),
        ],
        announcement: `${explanation} ${problems.join(" ")}`,
      }),
    });
  }

  const starts = impact.rows.filter((row) => row.impact === "starts");
  const stops = impact.rows.filter((row) => row.impact === "stops");
  const unchanged = impact.rows.filter((row) => row.impact === "unchanged");
  const unknown = impact.rows.filter((row) => row.impact === "unknown");
  const startsExamples = starts.map((row) => row.example);
  const stopsExamples = stops.map((row) => row.example);
  const summary = buildForecastSummary(startsExamples, stopsExamples);

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only confirmation preview comparing the combined proposal against the latest saved score settings. Nothing has been saved.",
    ),
    el("p", {}, summary),
  ];

  if (rebase.otherEditorReset) {
    body.push(
      el(
        "p",
        {},
        "The latest saved values match the default values, which indicates another editor reset the settings while this form was open.",
      ),
    );
  }

  if (startsExamples.length > 0) {
    body.push(
      buildExampleListSection(
        "Example loads that newly require confirmation",
        startsExamples,
      ),
    );
  }

  if (stopsExamples.length > 0) {
    body.push(
      buildExampleListSection(
        "Example loads that stop requiring confirmation",
        stopsExamples,
      ),
    );
  }

  body.push(
    scoreSettingsConfirmationImpactSection(rebase.latest, proposalValues),
  );

  return Object.freeze({
    status: "available" as const,
    rebase,
    suppressedReason: null,
    forecast: deepFreeze({
      baseline: { ...rebase.latest },
      proposed: { ...rebase.combinedProposal },
      impact,
      starts,
      stops,
      unchanged,
      unknown,
      startsExamples,
      stopsExamples,
      summary,
    }),
    problems: Object.freeze([] as const),
    readOnly: true as const,
    saved: false as const,
    view: deepFreeze({
      title: "Rebased score settings confirmation preview",
      body,
      announcement: summary,
    }),
  });
}

import {
  changeContext,
  startContext,
  type AvailableContext,
  type ContextItem,
  type ContextReport,
  type Measured,
} from "../../core/src/available-context.ts";
import {
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
} from "../../core/src/context-size-setting.ts";
import { readContextSize } from "./context-size-view.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type ContextAnswerActiveStatus =
  "active" | "superseded" | "insufficient";

export type ContextFreeSpaceState =
  "reported" | "reported-zero" | "estimated" | "unknown";

export type ContextReportKind =
  "total-and-free" | "total-only" | "free-only" | "none";

export type ContextReportObservation = {
  readonly key: ContextKey;
  readonly phase: Measured["phase"];
  readonly report: ContextReport;
  readonly label?: string;
  readonly timestamp?: string;
  readonly items?: readonly ContextItem[];
};

export type ContextDraftInput =
  ContextSizeAnswer | number | ActionValues | null | undefined;

export type ResolvedProposedAnswer =
  | {
      readonly status: "none";
      readonly answer: null;
      readonly message: null;
    }
  | {
      readonly status: "valid";
      readonly answer: ContextSizeAnswer;
      readonly message: null;
    }
  | {
      readonly status: "invalid";
      readonly answer: null;
      readonly message: string;
    };

export type ObservationContextOutcome = {
  readonly status: ContextAnswerActiveStatus;
  readonly basis: AvailableContext["basis"];
  readonly estimate: boolean;
  readonly availableTokens: number | null;
  readonly freeSpaceTokens: number | null;
  readonly freeSpaceState: ContextFreeSpaceState;
  readonly freeSpaceLabel: string;
  readonly isUnknown: boolean;
  readonly isReportedZero: boolean;
  readonly explanation: string;
};

export type ContextObservationAnalysis = {
  readonly index: number;
  readonly order: number;
  readonly key: Readonly<ContextKey>;
  readonly phase: Measured["phase"];
  readonly label: string;
  readonly timestamp: string | null;
  readonly report: Readonly<ContextReport>;
  readonly reportKind: ContextReportKind;
  readonly saved: ObservationContextOutcome;
  readonly proposed: ObservationContextOutcome | null;
  readonly wouldChangeFreeSpace: boolean;
};

export type ContextAnswerActiveSourceInput = {
  readonly key: ContextKey;
  readonly saved: ContextSizeAnswer;
  readonly proposed?: ContextDraftInput;
  readonly observations: readonly ContextReportObservation[];
};

export type ContextAnswerActiveSourceSummary = {
  readonly totalMatching: number;
  readonly ignoredOtherKeys: number;
  readonly activeCount: number;
  readonly supersededCount: number;
  readonly insufficientCount: number;
  readonly affectedCount: number;
  readonly reportedZeroCount: number;
  readonly unknownCount: number;
  readonly triggersPrompt: false;
  readonly writesSettings: false;
};

export type ContextAnswerActiveSourceReport = {
  readonly key: Readonly<ContextKey>;
  readonly saved: ContextSizeAnswer;
  readonly proposed: ResolvedProposedAnswer;
  readonly observations: readonly ContextObservationAnalysis[];
  readonly ignoredObservations: number;
  readonly summary: ContextAnswerActiveSourceSummary;
  readonly headline: string;
  readonly notes: readonly string[];
  readonly nodes: readonly ViewNode[];
};

function validateKey(key: ContextKey): Readonly<ContextKey> {
  if (
    typeof key?.agent !== "string" ||
    key.agent.trim() === "" ||
    typeof key?.model !== "string" ||
    key.model.trim() === ""
  ) {
    throw new TypeError("agent and model must not be blank");
  }
  return Object.freeze({ agent: key.agent, model: key.model });
}

function sameKey(a: ContextKey, b: ContextKey): boolean {
  return a.agent === b.agent && a.model === b.model;
}

function copyAnswer(answer: ContextSizeAnswer): ContextSizeAnswer {
  if (answer.state === "set") {
    return Object.freeze({ state: "set", tokens: answer.tokens });
  }
  return Object.freeze({ state: answer.state });
}

function isActionValues(value: unknown): value is ActionValues {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !("state" in value)
  );
}

/**
 * Resolves a proposed draft value without mutating saved settings.
 * Blank or missing drafts resolve to `"none"` so clearing a draft resets the
 * comparison cleanly.
 */
export function resolveProposedContextAnswer(
  proposed: ContextDraftInput,
): ResolvedProposedAnswer {
  if (proposed === undefined || proposed === null) {
    return Object.freeze({ status: "none", answer: null, message: null });
  }

  if (typeof proposed === "number") {
    const checked = readContextSize({ tokens: [String(proposed)] });
    if (!checked.ok) {
      return Object.freeze({
        status: "invalid",
        answer: null,
        message: checked.message,
      });
    }
    return Object.freeze({
      status: "valid",
      answer: Object.freeze({ state: "set", tokens: checked.tokens }),
      message: null,
    });
  }

  if (isActionValues(proposed)) {
    const entries = proposed.tokens;
    if (entries === undefined || entries.length === 0) {
      return Object.freeze({ status: "none", answer: null, message: null });
    }
    if (entries.length === 1 && (entries[0] ?? "").trim() === "") {
      return Object.freeze({ status: "none", answer: null, message: null });
    }
    const checked = readContextSize(proposed);
    if (!checked.ok) {
      return Object.freeze({
        status: "invalid",
        answer: null,
        message: checked.message,
      });
    }
    return Object.freeze({
      status: "valid",
      answer: Object.freeze({ state: "set", tokens: checked.tokens }),
      message: null,
    });
  }

  if (proposed.state === "unasked" || proposed.state === "skipped") {
    return Object.freeze({
      status: "valid",
      answer: Object.freeze({ state: proposed.state }),
      message: null,
    });
  }

  const checked = readContextSize({ tokens: [String(proposed.tokens)] });
  if (!checked.ok) {
    return Object.freeze({
      status: "invalid",
      answer: null,
      message: checked.message,
    });
  }
  return Object.freeze({
    status: "valid",
    answer: Object.freeze({ state: "set", tokens: checked.tokens }),
    message: null,
  });
}

function classifyReport(report: ContextReport): ContextReportKind {
  if (report.totalWindow !== null && report.freeSpace !== null) {
    return "total-and-free";
  }
  if (report.totalWindow !== null) {
    return "total-only";
  }
  if (report.freeSpace !== null) {
    return "free-only";
  }
  return "none";
}

function describeAnswer(answer: ContextSizeAnswer): string {
  if (answer.state === "set") {
    return `saved ${answer.tokens} tokens`;
  }
  if (answer.state === "skipped") {
    return "skipped";
  }
  return "unasked";
}

function describeReport(report: ContextReport): string {
  const parts: string[] = [];
  if (report.totalWindow !== null) {
    parts.push(`total ${report.totalWindow} tokens`);
  }
  if (report.freeSpace !== null) {
    parts.push(`free ${report.freeSpace} tokens`);
  }
  return parts.length === 0 ? "no size reported" : parts.join(", ");
}

function describeStatus(
  status: ContextAnswerActiveStatus,
  basis: AvailableContext["basis"],
  freeSpaceState: ContextFreeSpaceState,
  answer: ContextSizeAnswer,
): string {
  if (status === "active") {
    return "Active: saved answer supplies the estimated free space.";
  }
  if (status === "superseded") {
    const source =
      basis === "free-space" ? "reported free space" : "reported total window";
    if (freeSpaceState === "reported-zero") {
      return `Superseded by ${source} (reported zero free space, 0 tokens, not unknown).`;
    }
    return `Superseded by ${source}.`;
  }
  if (answer.state === "skipped") {
    return "Insufficient: answer was skipped and no usable report was provided (free space unknown).";
  }
  return "Insufficient: no saved answer and no usable report (free space unknown).";
}

function evaluateObservation(
  observation: ContextReportObservation,
  answer: ContextSizeAnswer,
): ObservationContextOutcome {
  const userSetting = answer.state === "set" ? answer.tokens : null;
  const items = observation.items ?? [];
  const state =
    observation.phase === "mid-session"
      ? changeContext(
          startContext({
            report: { totalWindow: null, freeSpace: null },
            userSetting: null,
          }),
          { type: "load", items },
          {
            phase: "mid-session",
            report: observation.report,
            userSetting,
          },
          items,
        )
      : startContext({
          report: observation.report,
          userSetting,
        });

  const { basis, estimate, tokens: availableTokens } = state.available;
  let freeSpaceTokens = state.measurement?.freeSpace ?? state.available.tokens;
  if (
    state.measurement === undefined &&
    estimate &&
    observation.phase === "mid-session" &&
    freeSpaceTokens !== null
  ) {
    const countedTokens = state.items.reduce(
      (sum, item) =>
        sum +
        (item.kind !== "tool" || item.definitionInContext !== false
          ? item.tokens
          : 0),
      0,
    );
    const remaining = freeSpaceTokens - countedTokens;
    freeSpaceTokens =
      Number.isFinite(remaining) && remaining >= 0 ? remaining : null;
  }

  const isUnknown = freeSpaceTokens === null;
  const isReportedZero = !estimate && freeSpaceTokens === 0;
  const freeSpaceState: ContextFreeSpaceState = isUnknown
    ? "unknown"
    : estimate
      ? "estimated"
      : isReportedZero
        ? "reported-zero"
        : "reported";
  const status: ContextAnswerActiveStatus =
    basis === "user-setting"
      ? "active"
      : basis === "unknown"
        ? "insufficient"
        : "superseded";
  const freeSpaceLabel = freeSpaceText(freeSpaceTokens, estimate);

  return Object.freeze({
    status,
    basis,
    estimate,
    availableTokens,
    freeSpaceTokens,
    freeSpaceState,
    freeSpaceLabel,
    isUnknown,
    isReportedZero,
    explanation: describeStatus(status, basis, freeSpaceState, answer),
  });
}

function outcomeDisplay(outcome: ObservationContextOutcome): string {
  if (outcome.isReportedZero) {
    return `${outcome.freeSpaceLabel} (reported zero)`;
  }
  return outcome.freeSpaceLabel;
}

/**
 * Builds a read-only comparison showing, for a single agent and model, when
 * the saved context answer is active, superseded, or insufficient across a
 * chronological series of supplied session reports.
 *
 * Never triggers a prompt and never writes settings.
 */
export function analyzeContextAnswerActiveSource(
  input: ContextAnswerActiveSourceInput,
): ContextAnswerActiveSourceReport {
  const key = validateKey(input.key);
  const saved = copyAnswer(input.saved);
  const proposed = resolveProposedContextAnswer(input.proposed);

  const observations: ContextObservationAnalysis[] = [];
  let ignoredObservations = 0;
  let activeCount = 0;
  let supersededCount = 0;
  let insufficientCount = 0;
  let affectedCount = 0;
  let reportedZeroCount = 0;
  let unknownCount = 0;

  for (let index = 0; index < input.observations.length; index += 1) {
    const entry = input.observations[index];
    if (!sameKey(entry.key, key)) {
      ignoredObservations += 1;
      continue;
    }

    const order = observations.length;
    const savedOutcome = evaluateObservation(entry, saved);
    const proposedOutcome =
      proposed.status === "valid"
        ? evaluateObservation(entry, proposed.answer)
        : null;
    const wouldChangeFreeSpace =
      proposedOutcome !== null &&
      (savedOutcome.freeSpaceTokens !== proposedOutcome.freeSpaceTokens ||
        savedOutcome.estimate !== proposedOutcome.estimate);

    if (savedOutcome.status === "active") activeCount += 1;
    else if (savedOutcome.status === "superseded") supersededCount += 1;
    else insufficientCount += 1;
    if (wouldChangeFreeSpace) affectedCount += 1;
    if (savedOutcome.isReportedZero) reportedZeroCount += 1;
    if (savedOutcome.isUnknown) unknownCount += 1;

    observations.push(
      Object.freeze({
        index,
        order,
        key,
        phase: entry.phase,
        label: entry.label ?? `Report ${order + 1}`,
        timestamp: entry.timestamp ?? null,
        report: Object.freeze({
          totalWindow: entry.report.totalWindow,
          freeSpace: entry.report.freeSpace,
        }),
        reportKind: classifyReport(entry.report),
        saved: savedOutcome,
        proposed: proposedOutcome,
        wouldChangeFreeSpace,
      }),
    );
  }

  const summary: ContextAnswerActiveSourceSummary = Object.freeze({
    totalMatching: observations.length,
    ignoredOtherKeys: ignoredObservations,
    activeCount,
    supersededCount,
    insufficientCount,
    affectedCount,
    reportedZeroCount,
    unknownCount,
    triggersPrompt: false,
    writesSettings: false,
  });

  const headline =
    observations.length === 0
      ? `No session reports for ${key.agent} / ${key.model} (saved answer: ${describeAnswer(saved)}).`
      : `${key.agent} / ${key.model}: saved answer (${describeAnswer(saved)}) is active in ${activeCount}, superseded in ${supersededCount}, and insufficient in ${insufficientCount} of ${observations.length} report${observations.length === 1 ? "" : "s"}.`;

  const notes: string[] = [
    "Reading this history is read-only: it never triggers a second prompt and never writes settings.",
    "Reports are shown in chronological order as supplied.",
  ];
  if (proposed.status === "valid") {
    notes.push(
      affectedCount === 0
        ? `Proposed answer (${describeAnswer(proposed.answer)}) would not change free-space estimates for any of these ${observations.length} report${observations.length === 1 ? "" : "s"}.`
        : `Proposed answer (${describeAnswer(proposed.answer)}) would change free-space estimates for ${affectedCount} of ${observations.length} report${observations.length === 1 ? "" : "s"}.`,
    );
  } else if (proposed.status === "invalid") {
    notes.push(`Proposed draft ignored: ${proposed.message}`);
  } else {
    notes.push("No proposed draft is active for comparison.");
  }
  if (ignoredObservations > 0) {
    notes.push(
      `${ignoredObservations} report${ignoredObservations === 1 ? "" : "s"} for other agents or models were excluded.`,
    );
  }
  if (reportedZeroCount > 0) {
    notes.push(
      "Reported zero free space (0 tokens) is shown distinctly from unknown free space.",
    );
  }

  const bodyNodes: ViewNode[] = [
    el("p", {}, el("strong", {}, headline)),
    ...notes.map((line) => el("p", {}, line)),
  ];

  if (observations.length > 0) {
    bodyNodes.push(
      el(
        "table",
        {
          "aria-label": `Context answer active source history for ${key.agent} / ${key.model}`,
        },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Report"),
            el("th", {}, "Phase"),
            el("th", {}, "Reported"),
            el("th", {}, "Status"),
            el("th", {}, "Saved free space"),
            ...(proposed.status === "valid"
              ? [el("th", {}, "Proposed free space"), el("th", {}, "Changes?")]
              : []),
          ),
        ),
        el(
          "tbody",
          {},
          ...observations.map((entry) =>
            el(
              "tr",
              {
                "data-status": entry.saved.status,
                "data-report-kind": entry.reportKind,
                "data-free-space-state": entry.saved.freeSpaceState,
              },
              el(
                "td",
                {},
                entry.timestamp === null
                  ? entry.label
                  : `${entry.label} (${entry.timestamp})`,
              ),
              el("td", {}, entry.phase),
              el("td", {}, describeReport(entry.report)),
              el("td", {}, entry.saved.status),
              el("td", {}, outcomeDisplay(entry.saved)),
              ...(proposed.status === "valid" && entry.proposed !== null
                ? [
                    el("td", {}, outcomeDisplay(entry.proposed)),
                    el("td", {}, entry.wouldChangeFreeSpace ? "Yes" : "No"),
                  ]
                : []),
            ),
          ),
        ),
      ),
    );
  }

  const nodes = Object.freeze([
    el(
      "section",
      {
        "aria-label": "Context answer active source history",
        "data-agent": key.agent,
        "data-model": key.model,
        "data-proposed-status": proposed.status,
      },
      ...bodyNodes,
    ),
  ]);

  return Object.freeze({
    key,
    saved,
    proposed,
    observations: Object.freeze(observations),
    ignoredObservations,
    summary,
    headline,
    notes: Object.freeze(notes),
    nodes,
  });
}

/**
 * Renders the standalone read-only `PickerView` for a single agent and model's
 * active-source history across supplied session reports.
 */
export function contextAnswerActiveSourceView(
  input: ContextAnswerActiveSourceInput,
): PickerView {
  const report = analyzeContextAnswerActiveSource(input);
  return {
    title: "When your context answer is used",
    body: report.nodes,
    announcement: null,
  };
}

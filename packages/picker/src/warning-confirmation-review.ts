/** Standalone review step that presents describeScore output for a proposed load. */

import { createHash } from "node:crypto";
import type { LoadScore } from "../../core/src/load-score.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";
import {
  explainWarningCountVersusSpace,
  type WarningCountVersusSpace,
  type WarningCountVersusSpaceOptions,
} from "./warning-count-versus-space.ts";

export const CONFIRM_LOAD_WARNING_ACTION = "confirm-load-warning";
export const RETURN_TO_SELECTION_ACTION = "return-to-selection";

export type WarningReviewItem = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly name?: string;
  readonly version?: string;
};

export type WarningReviewProposal = {
  readonly proposalId: string;
  readonly items: readonly WarningReviewItem[];
};

export type WarningReviewInput = {
  readonly proposal: WarningReviewProposal;
  readonly score: LoadScore;
  readonly options: DescribeScoreOptions;
  readonly scoreExplanation?: WarningCountVersusSpaceOptions;
};

export type WarningReviewSnapshot = {
  readonly proposalId: string;
  readonly proposalToken: string;
  readonly items: readonly WarningReviewItem[];
  readonly warning: ScoreWarning;
  readonly personPresent: boolean;
  readonly scoreExplanation?: WarningCountVersusSpace;
  readonly view: PickerView;
};

export type WarningReviewResult =
  | {
      readonly status: "confirmed";
      readonly proposalId: string;
      readonly proposalToken: string;
      readonly warning: ScoreWarning;
      readonly view: PickerView;
    }
  | {
      readonly status: "return-to-selection";
      readonly proposalId: string;
      readonly proposalToken: string;
      readonly warning: ScoreWarning;
      readonly view: PickerView;
    }
  | {
      readonly status: "waiting";
      readonly proposalId: string;
      readonly proposalToken: string;
      readonly warning: ScoreWarning;
      readonly reason: "person-absent";
      readonly view: PickerView;
    }
  | {
      readonly status: "redisplay";
      readonly proposalId: string;
      readonly proposalToken: string;
      readonly warning: ScoreWarning;
      readonly reason:
        | "invalid-submission"
        | "unanswered"
        | "stale-proposal"
        | "confirmation-not-required";
      readonly message: string;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertNonBlank(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
}

function normalizeItems(
  items: readonly WarningReviewItem[],
): readonly WarningReviewItem[] {
  if (!Array.isArray(items)) {
    throw new TypeError("proposal.items must be an array");
  }
  return Object.freeze(
    items.map((item, index) => {
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        throw new TypeError(`proposal.items[${index}] must be an object`);
      }
      assertNonBlank(item.id, `proposal.items[${index}].id`);
      if (item.kind !== "skill" && item.kind !== "tool") {
        throw new TypeError(
          `proposal.items[${index}].kind must be "skill" or "tool"`,
        );
      }
      const entry: {
        id: string;
        kind: "skill" | "tool";
        name?: string;
        version?: string;
      } = {
        id: item.id,
        kind: item.kind,
      };
      if (item.name !== undefined) {
        if (typeof item.name !== "string") {
          throw new TypeError(`proposal.items[${index}].name must be a string`);
        }
        entry.name = item.name;
      }
      if (item.version !== undefined) {
        if (typeof item.version !== "string") {
          throw new TypeError(
            `proposal.items[${index}].version must be a string`,
          );
        }
        entry.version = item.version;
      }
      return Object.freeze(entry);
    }),
  );
}

function resolveScoreExplanation(
  score: LoadScore,
  warning: ScoreWarning,
  options: WarningCountVersusSpaceOptions | undefined,
): WarningCountVersusSpace | null {
  if (options === undefined) return null;
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("scoreExplanation must be an object");
  }
  const includeExplanation = options.includeExplanation ?? true;
  try {
    const explanation = explainWarningCountVersusSpace(score, warning, {
      ...options,
      includeExplanation,
    });
    if (
      explanation.score.itemCount !== score.itemCount ||
      explanation.score.tokensUsed !== score.tokensUsed ||
      explanation.score.contextCapacity !== score.contextCapacity ||
      explanation.score.display !== score.display ||
      explanation.score.level !== score.level
    ) {
      return null;
    }
    return Object.freeze(explanation);
  } catch (error) {
    if (error instanceof RangeError) {
      return null;
    }
    throw error;
  }
}

function validateInput(input: WarningReviewInput): {
  proposalId: string;
  items: readonly WarningReviewItem[];
  warning: ScoreWarning;
  personPresent: boolean;
  scoreExplanation: WarningCountVersusSpace | null;
} {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Review input must be an object");
  }
  if (
    input.proposal === null ||
    typeof input.proposal !== "object" ||
    Array.isArray(input.proposal)
  ) {
    throw new TypeError("proposal must be an object");
  }
  assertNonBlank(input.proposal.proposalId, "proposal.proposalId");
  const items = normalizeItems(input.proposal.items);
  if (
    input.score === null ||
    typeof input.score !== "object" ||
    Array.isArray(input.score)
  ) {
    throw new TypeError("score must be an object");
  }
  if (
    input.options === null ||
    typeof input.options !== "object" ||
    Array.isArray(input.options)
  ) {
    throw new TypeError("options must be an object");
  }
  const warning = Object.freeze({
    ...describeScore(input.score, input.options),
  });
  const scoreExplanation = resolveScoreExplanation(
    input.score,
    warning,
    input.scoreExplanation,
  );
  return {
    proposalId: input.proposal.proposalId,
    items,
    warning,
    personPresent: input.options.personPresent === true,
    scoreExplanation,
  };
}

function canonicalItemKey(item: WarningReviewItem): string {
  return JSON.stringify([
    item.kind,
    item.id,
    item.name ?? null,
    item.version ?? null,
  ]);
}

function computeProposalToken(
  proposalId: string,
  items: readonly WarningReviewItem[],
  warning: ScoreWarning,
  personPresent: boolean,
): string {
  const canonicalItems = items.map(canonicalItemKey).sort(compareCodeUnits);
  const payload = JSON.stringify({
    proposalId,
    items: canonicalItems,
    personPresent,
    score: warning.score,
    level: warning.level,
    confirm: warning.confirm,
    message: warning.message,
    note: warning.note,
  });
  return createHash("sha256").update(payload).digest("hex");
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string") return null;
  return value;
}

function nonBlankSingleValue(values: ActionValues, key: string): string | null {
  const value = singleValue(values, key);
  return value !== null && value.trim().length > 0 ? value : null;
}

function formatItemLabel(item: WarningReviewItem): string {
  const kindLabel = item.kind === "skill" ? "Skill" : "Tool";
  const name =
    item.name !== undefined && item.name.trim().length > 0
      ? cleanText(item.name)
      : cleanText(item.id);
  const version =
    item.version !== undefined && item.version.trim().length > 0
      ? ` ${cleanText(item.version)}`
      : "";
  const idSuffix =
    item.name !== undefined && item.name.trim().length > 0
      ? ` (${cleanText(item.id)})`
      : "";
  return `${kindLabel}: ${name}${version}${idSuffix}`;
}

function isElevatedLevel(level: ScoreWarning["level"]): boolean {
  return (
    level === "warning" || level === "slow-down" || level === "strong-warning"
  );
}

function buildView(
  proposalId: string,
  proposalToken: string,
  items: readonly WarningReviewItem[],
  warning: ScoreWarning,
  scoreExplanation: WarningCountVersusSpace | null,
  notice: string | null,
): PickerView {
  const body: ViewNode[] = [];

  if (notice !== null) {
    body.push(el("p", { class: "error" }, cleanText(notice)));
  }

  body.push(
    el("h2", {}, "Load score review"),
    el(
      "dl",
      {},
      el("dt", {}, "Score"),
      el("dd", {}, warning.score),
      el("dt", {}, "Level"),
      el("dd", {}, `${warning.symbol} ${warning.label}`),
    ),
  );

  if (warning.message !== null) {
    body.push(
      el(
        "p",
        isElevatedLevel(warning.level) ? { class: "error" } : {},
        el("strong", {}, warning.message),
      ),
    );
  }

  if (warning.note !== null) {
    body.push(el("p", {}, warning.note));
  }

  if (scoreExplanation !== null && scoreExplanation.includeExplanation) {
    body.push(
      el(
        "section",
        { "aria-label": "Score contribution explanation" },
        el("h3", {}, "Score breakdown"),
        ...scoreExplanation.explanationLines.map((line) => el("p", {}, line)),
      ),
    );
  }

  body.push(el("h3", {}, `Proposed items (${items.length})`));
  if (items.length === 0) {
    body.push(el("p", {}, "No items are in this proposed load."));
  } else {
    body.push(
      el("ul", {}, ...items.map((item) => el("li", {}, formatItemLabel(item)))),
    );
  }

  if (warning.confirm === "waiting") {
    body.push(
      el(
        "p",
        {},
        "Waiting for a person to be present. No confirmation is available while nobody is present.",
      ),
    );
  } else if (warning.confirm === "click") {
    body.push(
      el(
        "p",
        {},
        "Choose whether to confirm this proposed load or return to item selection.",
      ),
      actionForm(
        CONFIRM_LOAD_WARNING_ACTION,
        { proposalId, proposalToken },
        el("button", { type: "submit" }, "Confirm proposed load"),
      ),
      actionForm(
        RETURN_TO_SELECTION_ACTION,
        { proposalId, proposalToken },
        el("button", { type: "submit" }, "Return to item selection"),
      ),
    );
  } else {
    body.push(
      actionForm(
        RETURN_TO_SELECTION_ACTION,
        { proposalId, proposalToken },
        el("button", { type: "submit" }, "Return to item selection"),
      ),
    );
  }

  const statusPart =
    warning.confirm === "waiting"
      ? "Waiting for a person to be present."
      : warning.confirm === "click"
        ? "Confirmation required."
        : "No confirmation required.";
  const summaryParts = [
    notice === null ? null : cleanText(notice),
    `Score ${warning.score}, ${warning.symbol} ${warning.label}.`,
    warning.message,
    warning.note,
    statusPart,
  ].filter((part): part is string => part !== null);

  return {
    title: "Load score review",
    body,
    announcement: summaryParts.join(" "),
  };
}

/**
 * Create a standalone presentation snapshot from a proposed load and load score.
 * Returns presentation data only; grants no permission and performs no loading.
 */
export function createWarningConfirmationReview(
  input: WarningReviewInput,
  notice?: string | null,
): WarningReviewSnapshot {
  const { proposalId, items, warning, personPresent, scoreExplanation } =
    validateInput(input);
  const proposalToken = computeProposalToken(
    proposalId,
    items,
    warning,
    personPresent,
  );
  const cleanNotice =
    typeof notice === "string" && notice.trim().length > 0
      ? notice.trim()
      : null;

  const snapshot: {
    proposalId: string;
    proposalToken: string;
    items: readonly WarningReviewItem[];
    warning: ScoreWarning;
    personPresent: boolean;
    scoreExplanation?: WarningCountVersusSpace;
    view: PickerView;
  } = {
    proposalId,
    proposalToken,
    items,
    warning,
    personPresent,
    view: buildView(
      proposalId,
      proposalToken,
      items,
      warning,
      scoreExplanation,
      cleanNotice,
    ),
  };
  if (scoreExplanation !== null) {
    snapshot.scoreExplanation = scoreExplanation;
  }
  return Object.freeze(snapshot);
}

/**
 * Interpret a form submission against the currently displayed review input.
 * Returns presentation results only; grants no permission and performs no loading.
 */
export function readWarningConfirmationResponse(
  values: ActionValues,
  currentInput: WarningReviewInput,
): WarningReviewResult {
  const current = createWarningConfirmationReview(currentInput);

  if (current.warning.confirm === "waiting") {
    return Object.freeze({
      status: "waiting",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      reason: "person-absent",
      view: current.view,
    });
  }

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message =
      "The form response was invalid. The proposed load has been redisplayed.";
    return Object.freeze({
      status: "redisplay",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      reason: "invalid-submission",
      message,
      view: createWarningConfirmationReview(currentInput, message).view,
    });
  }

  const hasProposalId = Object.hasOwn(values, "proposalId");
  const hasProposalToken = Object.hasOwn(values, "proposalToken");
  const hasAction = Object.hasOwn(values, "action");

  if (!hasProposalId && !hasProposalToken && !hasAction) {
    const message = "No choice was submitted. Please review the proposed load.";
    return Object.freeze({
      status: "redisplay",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      reason: "unanswered",
      message,
      view: createWarningConfirmationReview(currentInput, message).view,
    });
  }

  const submittedProposalId = nonBlankSingleValue(values, "proposalId");
  const submittedToken = nonBlankSingleValue(values, "proposalToken");
  if (submittedProposalId === null || submittedToken === null) {
    const message =
      "The response did not identify the displayed proposal. It has been redisplayed.";
    return Object.freeze({
      status: "redisplay",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      reason: "unanswered",
      message,
      view: createWarningConfirmationReview(currentInput, message).view,
    });
  }

  if (
    submittedProposalId !== current.proposalId ||
    submittedToken !== current.proposalToken
  ) {
    const message =
      "The proposed load changed since this review was displayed. Please review the updated load.";
    return Object.freeze({
      status: "redisplay",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      reason: "stale-proposal",
      message,
      view: createWarningConfirmationReview(currentInput, message).view,
    });
  }

  const action = nonBlankSingleValue(values, "action");
  if (action === null) {
    const message =
      "No choice was selected. Please confirm or return to item selection.";
    return Object.freeze({
      status: "redisplay",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      reason: "unanswered",
      message,
      view: createWarningConfirmationReview(currentInput, message).view,
    });
  }

  if (action === RETURN_TO_SELECTION_ACTION) {
    return Object.freeze({
      status: "return-to-selection",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      view: createWarningConfirmationReview(
        currentInput,
        "Returned to item selection.",
      ).view,
    });
  }

  if (action === CONFIRM_LOAD_WARNING_ACTION) {
    if (current.warning.confirm !== "click") {
      const message =
        "This score level does not offer a warning confirmation. The proposed load has been redisplayed.";
      return Object.freeze({
        status: "redisplay",
        proposalId: current.proposalId,
        proposalToken: current.proposalToken,
        warning: current.warning,
        reason: "confirmation-not-required",
        message,
        view: createWarningConfirmationReview(currentInput, message).view,
      });
    }
    return Object.freeze({
      status: "confirmed",
      proposalId: current.proposalId,
      proposalToken: current.proposalToken,
      warning: current.warning,
      view: createWarningConfirmationReview(
        currentInput,
        "Confirmation recorded for this review step only. No items were loaded.",
      ).view,
    });
  }

  const message =
    "The selected action is not valid. The proposed load has been redisplayed.";
  return Object.freeze({
    status: "redisplay",
    proposalId: current.proposalId,
    proposalToken: current.proposalToken,
    warning: current.warning,
    reason: "invalid-submission",
    message,
    view: createWarningConfirmationReview(currentInput, message).view,
  });
}

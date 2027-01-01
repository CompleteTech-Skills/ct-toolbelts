/** In-memory warning review page with an optional capacity calculation view. */

import {
  calculateLoadScore,
  type LoadScoreInput,
} from "../../core/src/load-score.ts";
import {
  createWarningCapacityExplanation,
  type WarningCapacityExplanation,
} from "./warning-capacity-explanation.ts";
import {
  createWarningConfirmationReview,
  readWarningConfirmationResponse,
  type WarningReviewInput,
  type WarningReviewResult,
} from "./warning-confirmation-review.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export const INSPECT_WARNING_CAPACITY_ACTION = "inspect-warning-capacity";
export const RETURN_FROM_WARNING_CAPACITY_ACTION =
  "return-from-warning-capacity";

export type WarningReviewObservation = Omit<WarningReviewInput, "score"> & {
  readonly scoreInput: LoadScoreInput;
  readonly usageEstimate?: boolean;
  readonly contextEstimate?: boolean;
};

export type WarningReviewPageStep = {
  readonly page: "warning" | "capacity" | "outcome";
  readonly view: PickerView;
  readonly outcome?: WarningReviewResult;
};

export type WarningReviewPage = {
  open(): WarningReviewPageStep;
  inspect(): WarningReviewPageStep;
  returnFromInspection(
    observation: WarningReviewObservation,
  ): WarningReviewPageStep;
  submit(
    values: ActionValues,
    observation?: WarningReviewObservation,
  ): WarningReviewPageStep;
};

function reviewInput(
  observation: WarningReviewObservation,
): WarningReviewInput {
  return {
    proposal: observation.proposal,
    score: calculateLoadScore(observation.scoreInput),
    options: observation.options,
  };
}

function capacityView(
  observation: WarningReviewObservation,
): WarningCapacityExplanation {
  const input = reviewInput(observation);
  const review = createWarningConfirmationReview(input);
  return createWarningCapacityExplanation({
    warning: review.warning,
    score: input.score,
    input: observation.scoreInput,
    usageEstimate: observation.usageEstimate,
    contextEstimate: observation.contextEstimate,
    expanded: true,
  });
}

function action(values: ActionValues): string | null {
  const found = values?.action;
  return Array.isArray(found) && found.length === 1 ? (found[0] ?? null) : null;
}

function warningPageView(observation: WarningReviewObservation): PickerView {
  const review = createWarningConfirmationReview(reviewInput(observation));
  return {
    ...review.view,
    body: [
      ...review.view.body,
      actionForm(
        INSPECT_WARNING_CAPACITY_ACTION,
        {},
        el("button", { type: "submit" }, "Inspect context calculation"),
      ),
    ],
    announcement: `${review.view.announcement ?? ""} Inspect the context calculation for details.`,
  };
}

function capacityPageView(observation: WarningReviewObservation): PickerView {
  const explanation = capacityView(observation);
  return {
    ...explanation.view,
    body: [
      ...explanation.view.body,
      actionForm(
        RETURN_FROM_WARNING_CAPACITY_ACTION,
        {},
        el("button", { type: "submit" }, "Return to current warning"),
      ),
    ],
    announcement: `${explanation.view.announcement ?? ""} Return to the current warning when ready.`,
  };
}

/** Creates a presentation controller. It never loads items or grants permission. */
export function createWarningReviewPage(
  initial: WarningReviewObservation,
): WarningReviewPage {
  let current = initial;
  let page: "warning" | "capacity" = "warning";

  function open(): WarningReviewPageStep {
    return {
      page,
      view:
        page === "warning"
          ? warningPageView(current)
          : capacityPageView(current),
    };
  }

  function inspect(): WarningReviewPageStep {
    page = "capacity";
    return open();
  }

  function returnFromInspection(
    observation: WarningReviewObservation,
  ): WarningReviewPageStep {
    current = observation;
    page = "warning";
    return open();
  }

  function submit(
    values: ActionValues,
    observation?: WarningReviewObservation,
  ): WarningReviewPageStep {
    const submittedAction = action(values);
    if (
      page === "warning" &&
      submittedAction === INSPECT_WARNING_CAPACITY_ACTION
    ) {
      return inspect();
    }
    if (
      page === "capacity" &&
      submittedAction === RETURN_FROM_WARNING_CAPACITY_ACTION
    ) {
      if (observation !== undefined) current = observation;
      page = "warning";
      return open();
    }
    if (page === "warning") {
      const outcome = readWarningConfirmationResponse(
        values,
        reviewInput(observation ?? current),
      );
      current = observation ?? current;
      return { page: "outcome", view: outcome.view, outcome };
    }
    return open();
  }

  return { open, inspect, returnFromInspection, submit };
}

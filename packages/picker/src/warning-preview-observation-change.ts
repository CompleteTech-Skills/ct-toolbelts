import type { LoadScore } from "../../core/src/load-score.ts";
import {
  beltView,
  type BeltViewInput,
  type BeltViewItem,
} from "./belt-view.ts";
import type { PickerView } from "./picker-view.ts";
import {
  describeScore,
  type DescribeScoreOptions,
  type ScoreWarning,
} from "./score-warning.ts";

export type WarningPreviewObservation = {
  /** A new ID invalidates forms submitted from the earlier review. */
  readonly requestId: string;
  readonly score: LoadScore;
  readonly options: DescribeScoreOptions;
  /** Supply the latest reviewed selection when it changed with the score. */
  readonly items?: readonly BeltViewItem[];
};

export type WarningPreviewObservationChange = {
  readonly input: BeltViewInput;
  readonly warning: ScoreWarning;
  readonly view: PickerView;
};

/** Rebuild one belt review from a newer score observation. */
export function refreshWarningPreview(
  current: BeltViewInput,
  observation: WarningPreviewObservation,
): WarningPreviewObservationChange {
  if (
    typeof observation.requestId !== "string" ||
    observation.requestId.length === 0 ||
    observation.requestId === current.requestId
  ) {
    throw new TypeError("A refreshed score needs a new review request ID");
  }

  const warning = describeScore(observation.score, observation.options);
  const input: BeltViewInput = {
    ...current,
    requestId: observation.requestId,
    items: observation.items ?? current.items,
    warning,
  };
  return Object.freeze({
    input,
    warning,
    view: beltView(input),
  });
}

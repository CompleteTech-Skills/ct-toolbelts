import { limitOptions } from "../../core/src/decision-model.ts";
import { el } from "./picker-view.ts";
import type { PickerView } from "./picker-view.ts";
import {
  modelSettingsExampleRefresh,
  type ModelSettingsExampleCandidate,
  type ModelSettingsExampleSnapshot,
} from "./model-settings-example-refresh.ts";

export type BoundedModelSettingsExampleCandidate =
  ModelSettingsExampleCandidate & { id: string };

export type BoundedModelSettingsExampleSnapshot = Omit<
  ModelSettingsExampleSnapshot,
  "candidates"
> & { candidates: readonly BoundedModelSettingsExampleCandidate[] };

function countText(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Build a local, read-only preview of the privacy-filtered bounded shortlist. */
export function modelSettingsExampleWithLimits(
  snapshot: BoundedModelSettingsExampleSnapshot,
  includePrivate: boolean,
): PickerView {
  const permitted = snapshot.candidates.filter(
    (candidate) => includePrivate || candidate.visibility === "public",
  );
  const limitedIds = new Set(
    limitOptions(
      snapshot.job,
      permitted.map(({ id, kind, name, description }) => ({
        id,
        kind,
        name,
        ...(description === undefined ? {} : { description }),
      })),
    ).map((option) => option.id),
  );
  const shortlisted = permitted.filter((candidate) =>
    limitedIds.has(candidate.id),
  );
  const candidates = includePrivate
    ? shortlisted
    : [
        ...shortlisted,
        ...snapshot.candidates.filter(
          (candidate) => candidate.visibility === "private",
        ),
      ];
  const view = modelSettingsExampleRefresh(
    { ...snapshot, candidates },
    includePrivate,
  );
  const publicLeftOut = permitted.filter(
    (candidate) =>
      candidate.visibility === "public" && !limitedIds.has(candidate.id),
  ).length;
  const sizeText = `${countText(publicLeftOut, "public candidate")} left out for size.`;
  return {
    ...view,
    body: [...view.body, el("p", {}, sizeText)],
    announcement: `${view.announcement}; ${sizeText}`,
  };
}

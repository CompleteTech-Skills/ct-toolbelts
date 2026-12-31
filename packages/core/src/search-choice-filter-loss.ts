export type SearchChoiceSample = {
  id: string;
  acceptableResultIds: readonly string[];
  fittingBeltIds: readonly string[];
  singleAlternativeIds: readonly string[];
};

export type FilterLossStatus =
  | "already-missed"
  | "no-loss"
  | "all-acceptable-lost"
  | "fitting-belt-lost"
  | "single-options-lost"
  | "mixed-loss";

export type FilterLossResult = {
  sampleId: string;
  status: FilterLossStatus;
  lostIds: string[];
  gainedIds: string[];
  baselineMissingIds: string[];
};

export function analyzeFilterLoss({
  sample,
  unfilteredIds,
  filteredIds,
}: {
  sample: SearchChoiceSample;
  unfilteredIds: readonly string[];
  filteredIds: readonly string[];
}): FilterLossResult {
  if (sample === null || typeof sample !== "object") {
    throw new TypeError("sample must be an object");
  }
  if (
    !Array.isArray(sample.acceptableResultIds) ||
    !Array.isArray(sample.fittingBeltIds) ||
    !Array.isArray(sample.singleAlternativeIds)
  ) {
    throw new TypeError("sample choice IDs must be arrays");
  }
  if (!Array.isArray(unfilteredIds) || !Array.isArray(filteredIds)) {
    throw new TypeError("result IDs must be arrays");
  }

  const unfiltered = new Set(unfilteredIds);
  const filtered = new Set(filteredIds);
  const baselineMissingIds = sample.acceptableResultIds.filter(
    (id) => !unfiltered.has(id),
  );
  const lostIds = sample.acceptableResultIds.filter(
    (id) => unfiltered.has(id) && !filtered.has(id),
  );
  const gainedIds = filteredIds.filter((id) => !unfiltered.has(id));

  let status: FilterLossStatus;
  if (baselineMissingIds.length > 0) {
    status = "already-missed";
  } else if (lostIds.length === 0) {
    status = "no-loss";
  } else if (lostIds.length === sample.acceptableResultIds.length) {
    status = "all-acceptable-lost";
  } else {
    const lost = new Set(lostIds);
    const beltLost = sample.fittingBeltIds.some((id) => lost.has(id));
    const singleLost = sample.singleAlternativeIds.some((id) => lost.has(id));
    if (beltLost && !singleLost) status = "fitting-belt-lost";
    else if (singleLost && !beltLost) status = "single-options-lost";
    else status = "mixed-loss";
  }

  return {
    sampleId: sample.id,
    status,
    lostIds,
    gainedIds,
    baselineMissingIds,
  };
}

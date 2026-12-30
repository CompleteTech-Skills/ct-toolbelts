export type DraftSaveItemRef = {
  kind: string;
  id: string;
};

export type DraftSaveAddition = {
  ref: DraftSaveItemRef;
  status: "added" | "refused";
  needs: readonly string[];
};

export type PartialBeltNeedCoverage = {
  coveredNeeds: readonly string[];
  missingNeeds: readonly string[];
};

export type DraftSaveNeedCoverage = {
  coveredNeeds: string[];
  selectedCoveredNeeds: string[];
  remainingNeeds: string[];
};

function refKey(ref: DraftSaveItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** Recompute partial-belt coverage from the current checked save references. */
export function traceDraftSaveNeedCoverage(o: {
  partialBelt: PartialBeltNeedCoverage;
  additions: readonly DraftSaveAddition[];
  checkedRefs: readonly DraftSaveItemRef[];
}): DraftSaveNeedCoverage {
  const checked = new Set(o.checkedRefs.map(refKey));
  const associatedNeeds = new Set<string>();

  for (const addition of o.additions) {
    if (addition.status !== "added" || !checked.has(refKey(addition.ref))) {
      continue;
    }
    for (const need of addition.needs) associatedNeeds.add(need);
  }

  const missingNeeds = unique(o.partialBelt.missingNeeds);
  const selectedCoveredNeeds = missingNeeds.filter((need) =>
    associatedNeeds.has(need),
  );

  return {
    coveredNeeds: unique(o.partialBelt.coveredNeeds),
    selectedCoveredNeeds,
    remainingNeeds: missingNeeds.filter((need) => !associatedNeeds.has(need)),
  };
}

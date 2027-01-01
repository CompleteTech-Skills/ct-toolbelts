/** A Tool Belts item's estimated resident size in one context snapshot. */
export type ContextRemeasurementItem = {
  id: string;
  tokens: number;
  /** True when this size was estimated rather than measured by the adapter. */
  estimated?: boolean;
};

/** The previous free-space report and the Tool Belts items resident then. */
export type ContextRemeasurementSnapshot = {
  freeSpace: number;
  totalWindow: number | null;
  residentItems: readonly ContextRemeasurementItem[];
};

export type ContextRemeasurementReport = {
  freeSpace: number | null;
  totalWindow: number | null;
};

export type ContextRemeasurementDriftInput = {
  previous: ContextRemeasurementSnapshot | null;
  next: ContextRemeasurementReport;
  /** Current visible Tool Belts items, including retained unloaded text. */
  currentVisibleItems: readonly ContextRemeasurementItem[];
};

export type ContextRemeasurementDrift = {
  status: "measured" | "missing-prior-measurement" | "missing-next-measurement";
  observedFreeSpaceChange: number | null;
  expectedFreeSpaceChange: number | null;
  /** Observed change minus expected change; it is not assigned a cause. */
  unexplainedFreeSpaceChange: number | null;
  estimated: boolean;
  estimatedInputs: readonly string[];
};

function validateNumber(label: string, value: number | null): void {
  if (value !== null && (!Number.isFinite(value) || value < 0)) {
    throw new RangeError(
      `${label} must be a finite non-negative number or null`,
    );
  }
}

function validateItems(
  label: string,
  items: readonly ContextRemeasurementItem[],
): void {
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id))
      throw new Error(`duplicate ${label} item id: ${item.id}`);
    ids.add(item.id);
    validateNumber(`${label} item tokens`, item.tokens);
  }
}

function missing(
  status: "missing-prior-measurement" | "missing-next-measurement",
  estimatedInputs: readonly string[] = [],
): ContextRemeasurementDrift {
  return {
    status,
    observedFreeSpaceChange: null,
    expectedFreeSpaceChange: null,
    unexplainedFreeSpaceChange: null,
    estimated: estimatedInputs.length > 0,
    estimatedInputs,
  };
}

/** Compare two free-space reports using only Tool Belts item changes and window size. */
export function explainContextRemeasurementDrift(
  input: ContextRemeasurementDriftInput,
): ContextRemeasurementDrift {
  validateNumber("next freeSpace", input.next.freeSpace);
  validateNumber("next totalWindow", input.next.totalWindow);
  validateItems("current visible", input.currentVisibleItems);
  const estimatedInputs = new Set<string>();
  for (const item of input.currentVisibleItems) {
    if (item.estimated) estimatedInputs.add(item.id);
  }
  if (input.previous === null) {
    return missing("missing-prior-measurement", [...estimatedInputs].sort());
  }
  validateNumber("previous freeSpace", input.previous.freeSpace);
  validateNumber("previous totalWindow", input.previous.totalWindow);
  validateItems("previous resident", input.previous.residentItems);
  if (input.next.freeSpace === null) {
    return missing("missing-next-measurement", [...estimatedInputs].sort());
  }
  for (const item of input.previous.residentItems) {
    if (item.estimated) estimatedInputs.add(item.id);
  }

  const previousTokens = new Map(
    input.previous.residentItems.map((item) => [item.id, item.tokens]),
  );
  const currentTokens = new Map(
    input.currentVisibleItems.map((item) => [item.id, item.tokens]),
  );
  const ids = new Set([...previousTokens.keys(), ...currentTokens.keys()]);
  let itemOccupancyChange = 0;
  for (const id of ids) {
    itemOccupancyChange +=
      (currentTokens.get(id) ?? 0) - (previousTokens.get(id) ?? 0);
  }

  let totalWindowChange = 0;
  if (input.previous.totalWindow === null || input.next.totalWindow === null) {
    estimatedInputs.add("total-window-change");
  } else {
    totalWindowChange = input.next.totalWindow - input.previous.totalWindow;
  }

  const observedFreeSpaceChange =
    input.next.freeSpace - input.previous.freeSpace;
  const expectedFreeSpaceChange = totalWindowChange - itemOccupancyChange;
  return {
    status: "measured",
    observedFreeSpaceChange,
    expectedFreeSpaceChange,
    unexplainedFreeSpaceChange:
      observedFreeSpaceChange - expectedFreeSpaceChange,
    estimated: estimatedInputs.size > 0,
    estimatedInputs: [...estimatedInputs].sort(),
  };
}

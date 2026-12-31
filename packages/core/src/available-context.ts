import {
  addDecimalNumbers,
  calculateResidentTokenTotal,
  type LoadScoreInput,
} from "./load-score.ts";

export type ContextReport = {
  totalWindow: number | null;
  freeSpace: number | null;
};
export type AvailableContext = {
  tokens: number | null;
  basis: "total-window" | "free-space" | "user-setting" | "unknown";
  estimate: boolean;
};
export type ContextItem = {
  id: string;
  kind: "skill" | "tool";
  tokens: number;
  /** False when a code-mode tool's definition has not entered context. */
  definitionInContext?: boolean;
};
export type ContextState = {
  available: AvailableContext;
  items: readonly ContextItem[];
  measurement?: {
    freeSpace: number;
    residentItems: readonly {
      id: string;
      kind: ContextItem["kind"];
      tokens: number;
    }[];
  };
};
export type ContextChange =
  | { type: "load" | "expand"; items: readonly ContextItem[] }
  | {
      type: "unload";
      ids: readonly string[];
      /** Unloaded items whose text has also been removed; others remain counted. */
      removedIds?: readonly string[];
    };
export type Measured = {
  phase: "start" | "mid-session";
  report: ContextReport;
  userSetting: number | null;
};

function validNumber(name: string, value: number | null): void {
  if (value !== null && (!Number.isFinite(value) || value < 0)) {
    throw new RangeError(
      `${name} must be a finite non-negative number or null`,
    );
  }
}

function validateMeasurement(m: Omit<Measured, "phase"> | Measured): void {
  validNumber("totalWindow", m.report.totalWindow);
  validNumber("freeSpace", m.report.freeSpace);
  validNumber("userSetting", m.userSetting);
}

function isResident(item: ContextItem): boolean {
  return item.kind !== "tool" || item.definitionInContext !== false;
}

function validateItemTokens(tokens: number): void {
  if (!Number.isFinite(tokens) || tokens < 0)
    throw new RangeError("item tokens must be a finite non-negative number");
}

function validateSnapshot(items: readonly ContextItem[]): void {
  const ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) throw new Error("duplicate ids in resident snapshot");
    ids.add(item.id);
    validateItemTokens(item.tokens);
  }
}

function availableFor(
  phase: Measured["phase"],
  report: ContextReport,
  userSetting: number | null,
  existingItems: readonly ContextItem[],
): AvailableContext {
  if (phase === "start" && report.totalWindow !== null) {
    return {
      tokens: report.totalWindow,
      basis: "total-window",
      estimate: false,
    };
  }
  if (phase === "mid-session" && report.freeSpace !== null) {
    const residentTokens = calculateResidentTokenTotal({
      items: existingItems.filter(isResident).map(({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: false,
        resident: true,
      })),
    });
    validNumber("resident context", residentTokens);
    const tokens = addDecimalNumbers(report.freeSpace, residentTokens);
    validNumber("available context", tokens);
    return { tokens, basis: "free-space", estimate: false };
  }
  if (phase === "mid-session" && report.totalWindow !== null) {
    return {
      tokens: report.totalWindow,
      basis: "total-window",
      estimate: true,
    };
  }
  if (userSetting !== null) {
    return { tokens: userSetting, basis: "user-setting", estimate: true };
  }
  return { tokens: null, basis: "unknown", estimate: true };
}

export function startContext(m: Omit<Measured, "phase">): ContextState {
  validateMeasurement(m);
  return {
    available: availableFor("start", m.report, m.userSetting, []),
    items: [],
  };
}

export function changeContext(
  s: ContextState,
  c: ContextChange,
  m: Measured,
  residentSnapshot?: readonly ContextItem[],
): ContextState {
  validateMeasurement(m);
  if (residentSnapshot !== undefined) {
    validateSnapshot(residentSnapshot);
  }
  const ids = c.type === "unload" ? c.ids : c.items.map((item) => item.id);
  const changedIds = new Set(ids);
  if (changedIds.size !== ids.length) {
    throw new Error("duplicate ids in context change");
  }
  if (c.type !== "unload") {
    for (const item of c.items) validateItemTokens(item.tokens);
  }

  // Each ID changes at most once, so appended items never need indexing.
  const priorIndex = new Map<string, number>();
  if (changedIds.size > 0) {
    s.items.forEach(({ id }, index) => {
      if (!priorIndex.has(id)) priorIndex.set(id, index);
    });
  }

  let items: ContextItem[];
  if (c.type === "unload") {
    for (const id of changedIds) {
      if (!priorIndex.has(id)) throw new Error(`unknown item id: ${id}`);
    }
    const removed = new Set(c.removedIds ?? []);
    if (removed.size !== (c.removedIds?.length ?? 0))
      throw new Error("duplicate removed ids in context change");
    for (const id of removed) {
      if (!changedIds.has(id))
        throw new Error(`removed id not unloaded: ${id}`);
    }
    items = s.items
      .filter((item) => !removed.has(item.id))
      .map((item) => ({ ...item }));
  } else {
    items = s.items.map((item) => ({ ...item }));
    for (const incoming of c.items) {
      const index = priorIndex.get(incoming.id);
      if (index === undefined) {
        if (c.type === "expand")
          throw new Error(`unknown item id: ${incoming.id}`);
        items.push({ ...incoming });
      } else {
        const previous = items[index];
        if (
          incoming.tokens > previous.tokens ||
          (!isResident(previous) && isResident(incoming))
        ) {
          items[index] = {
            ...incoming,
            tokens: isResident(previous)
              ? Math.max(previous.tokens, incoming.tokens)
              : incoming.tokens,
            ...(isResident(previous) && !isResident(incoming)
              ? { definitionInContext: true }
              : {}),
          };
        }
      }
    }
  }

  const measuredItems = residentSnapshot ?? s.items;
  return {
    available: availableFor(m.phase, m.report, m.userSetting, measuredItems),
    items,
    ...(m.phase === "mid-session" && m.report.freeSpace !== null
      ? {
          measurement: {
            freeSpace: m.report.freeSpace,
            residentItems: measuredItems
              .filter(isResident)
              .map(({ id, kind, tokens }) => ({ id, kind, tokens })),
          },
        }
      : {}),
  };
}

export function toLoadScoreInput(s: ContextState): LoadScoreInput {
  const residentItems = new Map(
    s.measurement?.residentItems.map(({ id, kind, tokens }) => [
      id,
      { kind, tokens },
    ]),
  );
  const currentIds = new Set(s.items.map(({ id }) => id));
  const input: LoadScoreInput = {
    items: s.items
      .map(({ id, kind, tokens, definitionInContext }) => ({
        kind,
        tokens,
        loaded: true,
        ...(definitionInContext === undefined ? {} : { definitionInContext }),
        ...(residentItems.has(id)
          ? {
              resident: true,
              residentTokens: residentItems.get(id)?.tokens,
            }
          : {}),
      }))
      .concat(
        (s.measurement?.residentItems ?? [])
          .filter(({ id }) => !currentIds.has(id))
          .map(({ kind, tokens }) => ({
            kind,
            tokens,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: tokens,
          })),
      ),
  };
  if (s.measurement) {
    input.freeContext = s.measurement.freeSpace;
  } else if (s.available.tokens !== null)
    input.totalContext = s.available.tokens;
  return input;
}

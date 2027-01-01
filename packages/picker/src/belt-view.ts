import {
  el,
  type PickerView,
  type ActionValues,
  type ViewNode,
} from "./picker-view.ts";
import {
  mayLoad,
  scoreWarningText,
  type ScoreWarning,
} from "./score-warning.ts";

export type BeltViewItem = {
  id: string;
  kind: "skill" | "tool";
  name: string;
  description?: string;
  provider: string | null;
  trust: string;
  tokens: number | null;
  unavailable?: string;
};

export type BeltViewInput = {
  requestId: string;
  name: string;
  description?: string;
  items: readonly BeltViewItem[];
  warning: ScoreWarning;
};

function isUnavailable(item: BeltViewItem): boolean {
  return item.unavailable !== undefined && item.unavailable !== "";
}

function formatSize(tokens: number | null): string {
  return tokens === null
    ? "Size not known"
    : `about ${tokens} tokens (estimate)`;
}

function renderItem(item: BeltViewItem): ViewNode {
  const parts: ViewNode[] = [];
  const headingText = `${item.kind}: ${item.name}`;

  if (isUnavailable(item)) {
    parts.push(el("strong", {}, headingText));
    parts.push(el("p", {}, `Unavailable: ${item.unavailable}`));
  } else {
    parts.push(
      el(
        "label",
        {},
        el("input", {
          type: "checkbox",
          name: "item",
          value: item.id,
          checked: true,
        }),
        ` ${headingText}`,
      ),
    );
  }

  if (item.description !== undefined && item.description !== "") {
    parts.push(el("p", {}, item.description));
  }

  const provider =
    item.provider !== null && item.provider !== ""
      ? item.provider
      : "Provider not known";
  parts.push(
    el(
      "p",
      {},
      `${provider} | Trust: ${item.trust} | ${formatSize(item.tokens)}`,
    ),
  );

  return el("li", {}, ...parts);
}

export function beltView(input: BeltViewInput): PickerView {
  const { warning } = input;
  const body: ViewNode[] = [el("h2", {}, input.name)];

  if (input.description !== undefined && input.description !== "") {
    body.push(el("p", {}, input.description));
  }

  const scoreChildren: ViewNode[] = [
    el(
      "p",
      {},
      el("strong", {}, `${warning.symbol} ${warning.label}: ${warning.score}`),
    ),
  ];
  if (warning.message !== null) {
    scoreChildren.push(el("p", {}, warning.message));
  }
  if (warning.note !== null) {
    scoreChildren.push(el("p", {}, warning.note));
  }
  body.push(el("section", { "aria-label": "Load score" }, ...scoreChildren));

  const selectionChildren: ViewNode[] = [
    el("input", { type: "hidden", name: "request", value: input.requestId }),
    el("ul", {}, ...input.items.map(renderItem)),
    el("p", {}, "Changed ticks need a new score first."),
    el(
      "button",
      {
        type: "submit",
        name: "action",
        value: "score-items",
        formnovalidate: true,
      },
      "Update score",
    ),
  ];

  if (warning.confirm === "waiting") {
    selectionChildren.push(el("p", {}, "Waiting for a person"));
  } else {
    if (warning.confirm === "click") {
      selectionChildren.push(
        el(
          "label",
          {},
          el("input", {
            type: "checkbox",
            name: "confirmed",
            value: "yes",
            required: true,
          }),
          " Load anyway",
        ),
      );
    }
    selectionChildren.push(
      el(
        "button",
        { type: "submit", name: "action", value: "load-items" },
        "Load",
      ),
    );
  }

  body.push(el("form", {}, ...selectionChildren));

  return {
    title: input.name,
    body,
    announcement: scoreWarningText(warning),
  };
}

export function readLoadRequest(
  values: ActionValues,
  current: BeltViewInput,
): { ok: true; items: string[] } | { ok: false; message: string } {
  const requests = Object.hasOwn(values, "request")
    ? values.request
    : undefined;
  if (
    !Array.isArray(requests) ||
    requests.length !== 1 ||
    requests[0] !== current.requestId
  ) {
    return {
      ok: false,
      message: "This load request is out of date. Reopen or rescore first.",
    };
  }

  const submitted = Object.hasOwn(values, "item") ? values.item : undefined;
  if (!Array.isArray(submitted) || submitted.length === 0) {
    return { ok: false, message: "No items were selected to load." };
  }

  const itemsById = new Map<string, BeltViewItem>();
  let availableCount = 0;
  for (const item of current.items) {
    itemsById.set(item.id, item);
    if (!isUnavailable(item)) availableCount += 1;
  }

  const seen = new Set<string>();
  for (const id of submitted) {
    const item = itemsById.get(id);
    if (item === undefined) {
      return { ok: false, message: "Unknown item in load request." };
    }
    if (seen.has(id)) {
      return { ok: false, message: "Repeated item in load request." };
    }
    if (isUnavailable(item)) {
      return { ok: false, message: "Unavailable item cannot be loaded." };
    }
    seen.add(id);
  }

  if (submitted.length !== availableCount) {
    return {
      ok: false,
      message: "Changed ticks need a new score first.",
    };
  }

  const confirmedValues = Object.hasOwn(values, "confirmed")
    ? values.confirmed
    : undefined;
  const confirmed =
    Array.isArray(confirmedValues) &&
    confirmedValues.length === 1 &&
    confirmedValues[0] === "yes";

  if (!mayLoad(current.warning, confirmed)) {
    return {
      ok: false,
      message:
        current.warning.confirm === "waiting"
          ? "Waiting for a person before loading."
          : "Confirm the strong warning before loading.",
    };
  }

  return { ok: true, items: [...submitted] };
}

export const SCORE_ITEMS_ACTION = "score-items";

export type RescoreRequest = {
  requestId: string;
  items: readonly BeltViewItem[];
};

export type RescoreBeltSelectionOptions = {
  values: ActionValues;
  current: BeltViewInput;
  score: (request: RescoreRequest) => Promise<ScoreWarning> | ScoreWarning;
  nextRequestId: () => string;
  isCurrent?: (requestId: string) => boolean;
};

export type RescoreBeltSelectionResult =
  | {
      ok: true;
      requestId: string;
      items: string[];
      current: BeltViewInput;
      view: PickerView;
    }
  | {
      ok: false;
      stale?: boolean;
      message: string;
    };

export function readRescoreRequest(
  values: ActionValues,
  current: BeltViewInput,
): { ok: true; items: string[] } | { ok: false; message: string } {
  if (Object.hasOwn(values, "action")) {
    const actions = values.action;
    if (
      !Array.isArray(actions) ||
      actions.length !== 1 ||
      actions[0] !== SCORE_ITEMS_ACTION
    ) {
      return { ok: false, message: "Invalid action for rescore request." };
    }
  }

  const requests = Object.hasOwn(values, "request")
    ? values.request
    : undefined;
  if (
    !Array.isArray(requests) ||
    requests.length !== 1 ||
    requests[0] !== current.requestId
  ) {
    return {
      ok: false,
      message: "This score request is out of date. Reopen or rescore first.",
    };
  }

  const submitted = Object.hasOwn(values, "item") ? values.item : undefined;
  if (!Array.isArray(submitted) || submitted.length === 0) {
    return { ok: false, message: "Select at least one item to score." };
  }

  const itemsById = new Map<string, BeltViewItem>();
  for (const item of current.items) {
    itemsById.set(item.id, item);
  }

  const seen = new Set<string>();
  for (const id of submitted) {
    const item = itemsById.get(id);
    if (item === undefined) {
      return { ok: false, message: "Unknown item in score request." };
    }
    if (seen.has(id)) {
      return { ok: false, message: "Repeated item in score request." };
    }
    if (isUnavailable(item)) {
      return { ok: false, message: "Unavailable item cannot be scored." };
    }
    seen.add(id);
  }

  return { ok: true, items: [...submitted] };
}

export async function rescoreBeltSelection(
  options: RescoreBeltSelectionOptions,
): Promise<RescoreBeltSelectionResult> {
  const parsed = readRescoreRequest(options.values, options.current);
  if (!parsed.ok) {
    return { ok: false, message: parsed.message };
  }

  const originRequestId = options.current.requestId;
  if (options.isCurrent !== undefined && !options.isCurrent(originRequestId)) {
    return {
      ok: false,
      stale: true,
      message: "This score request is out of date. Reopen or rescore first.",
    };
  }

  const freshRequestId = options.nextRequestId();
  if (
    typeof freshRequestId !== "string" ||
    freshRequestId === "" ||
    freshRequestId === originRequestId
  ) {
    return {
      ok: false,
      message: "A fresh request identity is required to preview a new score.",
    };
  }

  const selectedSet = new Set(parsed.items);
  const selectedItems: BeltViewItem[] = options.current.items
    .filter((item) => selectedSet.has(item.id))
    .map((item) => ({ ...item }));

  let freshWarning: ScoreWarning;
  try {
    freshWarning = await options.score({
      requestId: freshRequestId,
      items: selectedItems.map((item) => ({ ...item })),
    });
  } catch {
    return { ok: false, message: "Could not calculate load score preview." };
  }

  if (options.isCurrent !== undefined && !options.isCurrent(originRequestId)) {
    return {
      ok: false,
      stale: true,
      message: "A newer selection request replaced this preview.",
    };
  }

  const nextInput: BeltViewInput = {
    requestId: freshRequestId,
    name: options.current.name,
    ...(options.current.description === undefined ||
    options.current.description === ""
      ? {}
      : { description: options.current.description }),
    items: selectedItems,
    warning: freshWarning,
  };

  return {
    ok: true,
    requestId: freshRequestId,
    items: selectedItems.map((item) => item.id),
    current: nextInput,
    view: beltView(nextInput),
  };
}

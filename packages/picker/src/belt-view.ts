import {
  el,
  actionForm,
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

  const itemNodes = input.items.map(renderItem);
  body.push(
    actionForm(
      "score-items",
      {},
      el("ul", {}, ...itemNodes),
      el("p", {}, "Changed ticks need a new score first."),
      el("button", { type: "submit" }, "Update score"),
    ),
  );

  if (warning.confirm === "waiting") {
    body.push(el("p", {}, "Waiting for a person"));
  } else {
    const loadChildren: ViewNode[] = input.items
      .filter((item) => !isUnavailable(item))
      .map((item) =>
        el("input", { type: "hidden", name: "item", value: item.id }),
      );

    if (warning.confirm === "click") {
      loadChildren.push(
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

    loadChildren.push(el("button", { type: "submit" }, "Load"));
    body.push(
      actionForm("load-items", { request: input.requestId }, ...loadChildren),
    );
  }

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

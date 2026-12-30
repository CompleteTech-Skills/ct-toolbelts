import type {
  PickAlternativePage,
  PickRecommendation,
} from "../../core/src/pick-result-alternatives.ts";
import { readPickAlternatives } from "../../core/src/pick-result-alternatives.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

const DEFAULT_PAGE_SIZE = 5;
const MAX_PAGE_SIZE = 50;

export type PickAlternativesNavigationState = {
  readonly recommendation: PickRecommendation;
  readonly pageSize: number;
  readonly offset: number;
  readonly showing: "recommendation" | "alternatives";
  readonly view: PickerView;
};

export type PickAlternativesNavigationOutcome =
  | { ok: true; state: PickAlternativesNavigationState; view: PickerView }
  | { ok: false; message: string };

export type PickAlternativesNavigationOptions = {
  readonly pageSize?: number;
  readonly previous?: PickAlternativesNavigationState;
};

function pageSizeValue(value: number | undefined): number {
  const size = value ?? DEFAULT_PAGE_SIZE;
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_PAGE_SIZE) {
    throw new RangeError(
      `pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}.`,
    );
  }
  return size;
}

function recommendationText(recommendation: PickRecommendation): string {
  const { pick } = recommendation;
  if (pick?.kind === "item") return `Suggested item: ${pick.line}`;
  if (pick?.kind === "neither")
    return "The recommendation is neither: no listed item fits.";
  return "No recommendation is available. Results remain in index order.";
}

function recommendationNodes(recommendation: PickRecommendation): ViewNode[] {
  const nodes: ViewNode[] = [el("p", {}, recommendationText(recommendation))];
  if (recommendation.confidence !== null) {
    nodes.push(
      el(
        "p",
        {},
        `Confidence: ${Math.round(recommendation.confidence * 100)}%`,
      ),
    );
  }
  nodes.push(el("p", {}, recommendation.reason));
  if (recommendation.alternatives.length > 0) {
    nodes.push(
      actionForm(
        "show-pick-alternatives",
        {},
        el(
          "button",
          { type: "submit", id: "show-pick-alternatives" },
          "View alternatives",
        ),
      ),
    );
  } else {
    nodes.push(el("p", {}, "There are no alternatives."));
  }
  return nodes;
}

function alternativesNodes(
  recommendation: PickRecommendation,
  pageSize: number,
  offset: number,
): { nodes: ViewNode[]; page: PickAlternativePage } {
  const page = readPickAlternatives(recommendation, offset, pageSize);
  const nodes: ViewNode[] = [el("h2", {}, "Alternatives")];
  if (page.rows.length === 0) {
    nodes.push(el("p", {}, "There are no alternatives."));
  } else {
    nodes.push(el("ol", {}, ...page.rows.map((row) => el("li", {}, row.line))));
  }
  const controls: ViewNode[] = [];
  if (offset > 0) {
    controls.push(
      actionForm(
        "pick-alternatives-page",
        { offset: String(Math.max(0, offset - pageSize)) },
        el(
          "button",
          { type: "submit", id: "pick-alternatives-previous" },
          "Previous page",
        ),
      ),
    );
  }
  if (page.nextOffset !== undefined) {
    controls.push(
      actionForm(
        "pick-alternatives-page",
        { offset: String(page.nextOffset) },
        el(
          "button",
          { type: "submit", id: "pick-alternatives-next" },
          "Next page",
        ),
      ),
    );
  }
  controls.push(
    actionForm(
      "return-to-pick",
      {},
      el(
        "button",
        { type: "submit", id: "return-to-pick" },
        "Back to recommendation",
      ),
    ),
  );
  nodes.push(...controls);
  return { nodes, page };
}

function buildView(
  recommendation: PickRecommendation,
  pageSize: number,
  offset: number,
  showing: "recommendation" | "alternatives",
): PickerView {
  if (showing === "recommendation") {
    return {
      title: "Pick result",
      body: [
        el(
          "section",
          { "aria-label": "Pick recommendation" },
          el("h2", {}, "Recommendation"),
          ...recommendationNodes(recommendation),
        ),
      ],
      announcement: recommendationText(recommendation),
    };
  }
  const { nodes, page } = alternativesNodes(recommendation, pageSize, offset);
  return {
    title: "Pick alternatives",
    body: [el("section", { "aria-label": "Pick alternatives" }, ...nodes)],
    announcement: `Showing ${page.rows.length} ${page.rows.length === 1 ? "alternative" : "alternatives"}, starting at ${page.rows.length === 0 ? 0 : offset + 1}.`,
  };
}

function makeState(
  recommendation: PickRecommendation,
  pageSize: number,
  offset: number,
  showing: "recommendation" | "alternatives",
): PickAlternativesNavigationState {
  return {
    recommendation,
    pageSize,
    offset,
    showing,
    view: buildView(recommendation, pageSize, offset, showing),
  };
}

export function startPickAlternativesNavigation(
  recommendation: PickRecommendation,
  options: PickAlternativesNavigationOptions = {},
): PickAlternativesNavigationState {
  const pageSize = pageSizeValue(
    options.pageSize ?? options.previous?.pageSize,
  );
  const previous = options.previous;
  const showing = previous?.showing ?? "recommendation";
  const previousOffset =
    showing === "alternatives" ? (previous?.offset ?? 0) : 0;
  const lastPageOffset =
    Math.floor(Math.max(0, recommendation.alternatives.length - 1) / pageSize) *
    pageSize;
  const offset = Math.min(previousOffset, lastPageOffset);
  return makeState(recommendation, pageSize, offset, showing);
}

function singleValue(
  values: ActionValues,
  key: string,
): string | undefined | null {
  if (!Object.hasOwn(values, key)) return undefined;
  const value = values[key];
  return Array.isArray(value) &&
    value.length === 1 &&
    typeof value[0] === "string"
    ? value[0]
    : null;
}

export function handlePickAlternativesNavigation(
  state: PickAlternativesNavigationState,
  values: ActionValues,
): PickAlternativesNavigationOutcome {
  const action = singleValue(values, "action");
  if (action === null) return { ok: false, message: "Invalid action value." };
  if (action === "show-pick-alternatives") {
    return {
      ok: true,
      state: makeState(state.recommendation, state.pageSize, 0, "alternatives"),
      view: buildView(state.recommendation, state.pageSize, 0, "alternatives"),
    };
  }
  if (action === "return-to-pick") {
    return {
      ok: true,
      state: makeState(
        state.recommendation,
        state.pageSize,
        0,
        "recommendation",
      ),
      view: buildView(
        state.recommendation,
        state.pageSize,
        0,
        "recommendation",
      ),
    };
  }
  if (action === "pick-alternatives-page") {
    const rawOffset = singleValue(values, "offset");
    if (typeof rawOffset !== "string" || !/^(0|[1-9]\d*)$/.test(rawOffset)) {
      return { ok: false, message: "Invalid alternatives page." };
    }
    const offset = Number(rawOffset);
    if (
      !Number.isSafeInteger(offset) ||
      offset % state.pageSize !== 0 ||
      offset >= state.recommendation.alternatives.length
    ) {
      return { ok: false, message: "Invalid alternatives page." };
    }
    const nextState = makeState(
      state.recommendation,
      state.pageSize,
      offset,
      "alternatives",
    );
    return { ok: true, state: nextState, view: nextState.view };
  }
  return { ok: false, message: "Unknown pick navigation action." };
}

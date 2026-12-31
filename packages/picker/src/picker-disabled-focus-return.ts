import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

type FocusState =
  | "missing"
  | "focusable"
  | "disabled"
  | "disabled-fieldset"
  | "hidden"
  | "not-focusable";

export type DisabledFocusReturnReport = {
  focusedId: string;
  before: FocusState;
  after: FocusState;
  lookupFoundUnavailable: boolean;
  destination:
    | { kind: "match"; id: string }
    | { kind: "heading"; title: string; tabindex: -1 };
};

function focusState(view: PickerView, id: string): FocusState {
  if (!id) return "missing";
  // renderPage places main before the view contents and the live region after.
  if (id === PICKER_MAIN_ID) return "not-focusable";

  function visit(
    node: ViewNode,
    hiddenAncestor: boolean,
    disabledByFieldset: boolean,
  ): FocusState {
    if (typeof node === "string") return "missing";
    const tag = node.tag.toLowerCase();
    const { attrs, children } = node;
    const hidden =
      hiddenAncestor ||
      Object.hasOwn(attrs, "hidden") ||
      Object.hasOwn(attrs, "inert") ||
      attrs["aria-hidden"] === "true";
    const disabled = Object.hasOwn(attrs, "disabled");

    if (attrs.id === id) {
      if (disabled) return "disabled";
      const control = tag === "button" || tag === "input" || tag === "select";
      if (disabledByFieldset && (control || tag === "fieldset"))
        return "disabled-fieldset";
      if (
        hidden ||
        (tag === "input" && String(attrs.type).toLowerCase() === "hidden")
      )
        return "hidden";
      if (control || (tag === "a" && typeof attrs.href === "string"))
        return "focusable";
      // A negative tabindex still permits focus() after an update.
      return typeof attrs.tabindex === "string" &&
        /^[+-]?\d+/.test(attrs.tabindex.trim())
        ? "focusable"
        : "not-focusable";
    }

    // The first direct legend exempts its subtree from this fieldset only.
    const locked = tag === "fieldset" && disabled;
    let seenLegend = false;
    for (const child of children) {
      const firstLegend =
        !seenLegend &&
        typeof child !== "string" &&
        child.tag.toLowerCase() === "legend";
      if (firstLegend) seenLegend = true;
      const state = visit(
        child,
        hidden,
        disabledByFieldset || (locked && !firstLegend),
      );
      if (state !== "missing") return state;
    }
    return "missing";
  }

  for (const node of view.body) {
    const state = visit(node, false, false);
    if (state !== "missing") return state;
  }
  return id === PICKER_ANNOUNCEMENT_ID ? "not-focusable" : "missing";
}

/**
 * Predict the script's focus destination for a supplied ID across a redraw.
 * A lookup can succeed even when the script must fall back to the page h1.
 * The tree cannot verify whether the browser actually grants focus.
 */
export function checkDisabledFocusReturn(
  before: PickerView,
  after: PickerView,
  focusedId: string,
): DisabledFocusReturnReport {
  const state = focusState(after, focusedId);
  return {
    focusedId,
    before: focusState(before, focusedId),
    after: state,
    lookupFoundUnavailable: state !== "missing" && state !== "focusable",
    destination:
      state === "focusable"
        ? { kind: "match", id: focusedId }
        : { kind: "heading", title: after.title, tabindex: -1 },
  };
}

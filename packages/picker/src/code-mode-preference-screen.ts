import type { CodeModeComparison } from "../../core/src/code-mode-suggestion.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { describeScore } from "./score-warning.ts";

export type CodeModePreferenceInput = {
  belt: string;
  on: boolean;
  comparison: CodeModeComparison;
  suggestion: { text: string } | null;
};

export type CodeModePreferenceIntent =
  | { kind: "set-belt"; belt: string; on: boolean }
  | { kind: "set-all"; on: boolean }
  | { kind: "cancel" };

function button(value: string, label: string) {
  return el(
    "button",
    { type: "submit", name: "action", value, id: value },
    label,
  );
}

export function codeModePreferenceScreen({
  belt,
  on,
  comparison,
  suggestion,
}: CodeModePreferenceInput): PickerView {
  const body: ViewNode[] = [
    el("p", {}, `Code mode is ${on ? "on" : "off"} for ${belt}.`),
  ];

  if (suggestion !== null) {
    const options = { estimate: true, personPresent: true };
    const normal = describeScore(comparison.normal, options);
    const codeMode = describeScore(comparison.codeMode, options);
    // The core supplies both estimates and any caveat about unmeasured savings.
    body.push(
      el(
        "h2",
        {},
        `The load level may drop from ${normal.label} to ${codeMode.label}`,
      ),
      el("p", {}, suggestion.text),
    );
  }

  body.push(
    el(
      "form",
      {},
      el(
        "fieldset",
        {},
        el("legend", {}, "This belt"),
        button("code-mode-belt-on", `Turn on for this belt (${belt})`),
        button("code-mode-belt-off", `Turn off for this belt (${belt})`),
      ),
      el(
        "fieldset",
        {},
        el("legend", {}, "All belts"),
        el(
          "p",
          {},
          "A choice for all belts replaces individual belt choices. You can change them again later.",
        ),
        button("code-mode-all-on", "Turn on for all belts"),
        button("code-mode-all-off", "Turn off for all belts"),
      ),
      button("code-mode-cancel", "Cancel"),
    ),
  );
  return { title: "Code mode preferences", body, announcement: null };
}

/** Only the selected button submits a value. The current belt comes from the caller. */
export function readCodeModePreference(
  values: ActionValues,
  belt: string,
): CodeModePreferenceIntent | null {
  if (
    !values ||
    !Object.hasOwn(values, "action") ||
    Object.keys(values).length !== 1 ||
    !Array.isArray(values.action) ||
    values.action.length !== 1
  )
    return null;

  const [action] = values.action;
  switch (action) {
    case "code-mode-belt-on":
    case "code-mode-belt-off":
      if (typeof belt !== "string" || belt.length < 1 || belt.length > 200)
        return null;
      return { kind: "set-belt", belt, on: action === "code-mode-belt-on" };
    case "code-mode-all-on":
    case "code-mode-all-off":
      return { kind: "set-all", on: action === "code-mode-all-on" };
    case "code-mode-cancel":
      return { kind: "cancel" };
    default:
      return null;
  }
}

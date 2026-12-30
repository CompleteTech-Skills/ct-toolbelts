import type {
  ContextKey,
  ContextSizeAnswer,
} from "../../core/src/context-size-setting.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

const minimum = 1_000;
const maximum = 100_000_000;

export function contextSizeView(
  key: ContextKey,
  saved: ContextSizeAnswer,
  problem?: string,
): PickerView {
  const initial = saved.state === "set" ? String(saved.tokens) : "";
  const describedBy =
    problem === undefined
      ? "context-size-identity context-size-help"
      : "context-size-identity context-size-help context-size-error";
  const body = [
    el("p", {}, "Tell Tool Belts the context size for this agent and model."),
    ...(saved.state === "skipped"
      ? [
          el(
            "p",
            {},
            "You chose not to set a context size. You can change this later.",
          ),
        ]
      : []),
    ...(problem === undefined
      ? []
      : [el("p", { id: "context-size-error", class: "error" }, problem)]),
    actionForm(
      "save-context-size",
      { agent: key.agent, model: key.model },
      el("label", { for: "context-size" }, "Context size in tokens"),
      el(
        "p",
        { id: "context-size-identity" },
        `Agent: ${key.agent}. Model: ${key.model}.`,
      ),
      el(
        "p",
        { id: "context-size-help" },
        `Enter a whole number from ${minimum.toLocaleString("en-US")} to ${maximum.toLocaleString("en-US")} tokens. Your answer is used as an estimate of the context window and affects estimated free space and load scores.`,
      ),
      el("input", {
        id: "context-size",
        name: "tokens",
        type: "number",
        min: String(minimum),
        max: String(maximum),
        step: "1",
        inputmode: "numeric",
        value: initial,
        required: true,
        "aria-describedby": describedBy,
        ...(problem === undefined ? {} : { "aria-invalid": "true" }),
      }),
      el("button", { type: "submit" }, "Save"),
    ),
    actionForm(
      "skip-context-size",
      { agent: key.agent, model: key.model },
      el("button", { type: "submit" }, "Not sure"),
    ),
  ];
  return {
    title: "Set context size",
    body,
    announcement: problem ?? null,
  };
}

export function readContextSize(
  values: ActionValues,
): { ok: true; tokens: number } | { ok: false; message: string } {
  const entries = values.tokens;
  if (
    entries === undefined ||
    entries.length !== 1 ||
    !/^\d+$/.test(entries[0] ?? "")
  ) {
    return { ok: false, message: "Enter a whole number using digits only." };
  }
  const tokens = Number(entries[0]);
  if (!Number.isSafeInteger(tokens) || tokens < minimum || tokens > maximum) {
    return {
      ok: false,
      message: `Enter a context size from ${minimum.toLocaleString("en-US")} to ${maximum.toLocaleString("en-US")} tokens.`,
    };
  }
  return { ok: true, tokens };
}

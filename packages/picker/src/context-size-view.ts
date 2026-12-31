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
const digits = /^\d+$/;

export function contextSizeView(
  key: ContextKey,
  saved: ContextSizeAnswer,
  problem?: string,
  attempted?: string,
): PickerView {
  const draft =
    problem !== undefined && attempted !== undefined && digits.test(attempted)
      ? attempted
      : undefined;
  const initial = draft ?? (saved.state === "set" ? String(saved.tokens) : "");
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
    ...(draft !== undefined && saved.state === "set"
      ? [
          el(
            "p",
            {},
            `Your saved context size is still ${saved.tokens.toLocaleString("en-US")} tokens. Unsaved changes do not affect free-space estimates.`,
          ),
        ]
      : []),
    ...(problem === undefined
      ? []
      : [
          el(
            "p",
            { id: "context-size-error", class: "error", role: "alert" },
            problem,
          ),
        ]),
    actionForm(
      "save-context-size",
      { agent: key.agent, model: key.model },
      el(
        "label",
        { for: "context-size" },
        draft === undefined
          ? "Context size in tokens"
          : "Context size in tokens (unsaved)",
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
        ...(problem === undefined
          ? {}
          : {
              "aria-invalid": "true",
              "aria-describedby": "context-size-error",
            }),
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
    !digits.test(entries[0] ?? "")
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

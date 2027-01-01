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

export type ContextSizeDraft = {
  value: string;
  status: "unsaved" | "save unconfirmed";
};

export type ContextSizeView = PickerView & {
  attempted?: ContextSizeDraft;
  editId?: string;
};

function draftStatus(
  attempted: ContextSizeDraft,
  currentValue: string,
): string {
  if (currentValue !== attempted.value) return "draft";
  // The label stays in the page as the user types. Name the submission it describes.
  return attempted.status === "unsaved"
    ? `${attempted.value} is unsaved`
    : `save unconfirmed for ${attempted.value}`;
}

export function contextSizeView(
  key: ContextKey,
  saved: ContextSizeAnswer,
  problem?: string,
  attempted?: ContextSizeDraft,
  currentValue?: string,
  editId?: string,
): ContextSizeView {
  const draft =
    problem !== undefined &&
    attempted !== undefined &&
    digits.test(attempted.value)
      ? attempted
      : undefined;
  const initial =
    currentValue ??
    draft?.value ??
    (saved.state === "set" ? String(saved.tokens) : "");
  const fields = {
    agent: key.agent,
    model: key.model,
    ...(editId === undefined ? {} : { editId }),
  };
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
            `The picker last read a saved size of ${saved.tokens.toLocaleString("en-US")} tokens. The picker excludes this edit from free-space calculations.`,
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
      fields,
      el(
        "label",
        { for: "context-size" },
        draft === undefined
          ? "Context size in tokens"
          : `Context size in tokens (${draftStatus(draft, initial)})`,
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
      fields,
      el("button", { type: "submit" }, "Not sure"),
    ),
  ];
  if (editId !== undefined && saved.state !== "unasked") {
    body.push(
      actionForm(
        "cancel-context-size",
        fields,
        el("button", { type: "submit" }, "Cancel"),
      ),
    );
  }
  return {
    title: "Set context size",
    ...(editId === undefined ? {} : { editId }),
    ...(draft === undefined ? {} : { attempted: { ...draft } }),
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

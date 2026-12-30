import { el, type ActionValues, type ViewElement } from "./picker-view.ts";
import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";

export type ApprovalChoice = {
  setting: ApprovalSetting;
  label: string;
  sentence: string;
};

const validScopes = new Set<string>([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);

function assertScope(scope: ApprovalScope): void {
  if (typeof scope !== "string" || !validScopes.has(scope)) {
    throw new TypeError(`Unknown approval scope: ${String(scope)}`);
  }
}

export function approvalChoices(scope: ApprovalScope): ApprovalChoice[] {
  assertScope(scope);
  if (scope === "skill") {
    return [
      {
        setting: "one-time",
        label: "One time",
        sentence: "Tool Belts asks again when this skill changes.",
      },
      {
        setting: "one-time-plus-updates",
        label: "One time plus updates",
        sentence:
          "Updates to this skill load with a warning, without asking again.",
      },
    ];
  }
  return [
    {
      setting: "one-time",
      label: "One time",
      sentence: `Tool Belts asks again when this ${scope} or anything in it changes.`,
    },
    {
      setting: "one-time-plus-updates",
      label: "One time plus updates",
      sentence:
        "Updates to what you approve now load with a warning, and Tool Belts asks before anything new.",
    },
    {
      setting: "never-ask",
      label: "Never ask",
      sentence: `Tool Belts does not ask again, and it also downloads and loads new items from this ${scope}.`,
    },
  ];
}

export function approvalChoiceFields(
  scope: ApprovalScope,
  current: ApprovalSetting | null,
): ViewElement {
  const choices = approvalChoices(scope);
  const selected =
    current === null ? "one-time" : current === "never-ask" ? null : current;

  const optionNodes = choices.map((choice) => {
    const id = `approval-${scope}-${choice.setting}`;
    const sentenceId = `${id}-note`;
    const attrs: Record<string, string | true> = {
      type: "radio",
      id,
      name: "setting",
      value: choice.setting,
      required: true,
      "aria-describedby": sentenceId,
    };
    if (selected === choice.setting) {
      attrs.checked = true;
    }
    return el(
      "div",
      {},
      el("input", attrs),
      " ",
      el("label", { for: id }, choice.label),
      el("p", { id: sentenceId }, choice.sentence),
    );
  });

  const children: ViewElement[] = [
    el("legend", {}, `Approval for this ${scope}`),
    ...(current === "never-ask"
      ? [el("p", {}, "Current choice: Never ask")]
      : []),
    ...optionNodes,
    el("p", {}, "A failed security scan still pauses the item."),
  ];

  return el("fieldset", {}, ...children);
}

export function readApprovalChoice(
  values: ActionValues,
  scope: ApprovalScope,
): { ok: true; setting: ApprovalSetting } | { ok: false; message: string } {
  const choices = approvalChoices(scope);
  const raw = Object.hasOwn(values, "setting") ? values.setting : undefined;
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, message: "Choose an approval setting." };
  }
  if (raw.length > 1) {
    return { ok: false, message: "Choose only one approval setting." };
  }
  const value = raw[0];
  const offered = choices.find((choice) => choice.setting === value);
  if (!offered) {
    if (scope === "skill" && value === "never-ask") {
      return {
        ok: false,
        message: "Never ask is not available for a skill.",
      };
    }
    return {
      ok: false,
      message: "Choose an approval setting offered for this scope.",
    };
  }
  return { ok: true, setting: offered.setting };
}

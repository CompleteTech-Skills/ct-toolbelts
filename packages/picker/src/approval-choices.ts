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

export type ApprovalChoiceFieldsOptions = {
  readonly idPrefix?: string;
  readonly subjectName?: string;
};

const validScopes = new Set<string>([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);

const validIdPrefixPattern = /^[A-Za-z0-9][A-Za-z0-9:_-]*$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
let nextGeneratedId = 0;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertScope(scope: ApprovalScope): void {
  if (typeof scope !== "string" || !validScopes.has(scope)) {
    throw new TypeError(`Unknown approval scope: ${String(scope)}`);
  }
}

function parseFieldOptions(options: ApprovalChoiceFieldsOptions | undefined): {
  idPrefix: string | undefined;
  subjectName: string | undefined;
} {
  if (options === undefined) {
    return { idPrefix: undefined, subjectName: undefined };
  }
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("Approval choice options must be an object");
  }
  let idPrefix: string | undefined;
  if (options.idPrefix !== undefined) {
    if (
      typeof options.idPrefix !== "string" ||
      !validIdPrefixPattern.test(options.idPrefix)
    ) {
      throw new TypeError(
        "Approval choice idPrefix must use only letters, digits, colons, hyphens, or underscores",
      );
    }
    idPrefix = options.idPrefix;
  }
  let subjectName: string | undefined;
  if (options.subjectName !== undefined) {
    if (typeof options.subjectName !== "string") {
      throw new TypeError("Approval choice subjectName must be a string");
    }
    const cleaned = cleanText(options.subjectName).trim();
    if (cleaned.length === 0) {
      throw new TypeError(
        "Approval choice subjectName must be a non-empty string",
      );
    }
    subjectName = cleaned;
  }
  return { idPrefix, subjectName };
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
  options?: ApprovalChoiceFieldsOptions,
): ViewElement {
  const choices = approvalChoices(scope);
  const { idPrefix, subjectName } = parseFieldOptions(options);
  const selected =
    current === null ? "one-time" : current === "never-ask" ? null : current;
  const uniqueIdPrefix = idPrefix ?? `approval-instance-${++nextGeneratedId}`;
  const baseId = `approval-${uniqueIdPrefix}-${scope}`;
  const legendText =
    subjectName === undefined
      ? `Approval for this ${scope}`
      : `Approval for this ${scope}: ${subjectName}`;

  const optionNodes = choices.map((choice) => {
    const id = `${baseId}-${choice.setting}`;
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
    el("legend", {}, legendText),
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

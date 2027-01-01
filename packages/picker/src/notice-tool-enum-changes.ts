import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function escapeUnsafe(value: string): string {
  return value.replace(
    unsafeTextPattern,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;

export type ToolEnumChoice = string | number | boolean;

export type ToolEnumPropertyChange = {
  readonly name: string;
  readonly added: readonly ToolEnumChoice[];
  readonly removed: readonly ToolEnumChoice[];
};

export type ToolEnumChanges = {
  readonly status: "detailed" | "fallback";
  readonly reason: string | null;
  readonly name: string;
  readonly server: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly changedFields: readonly string[];
  readonly properties: readonly ToolEnumPropertyChange[];
};

function record(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? (value as Record<string, unknown>)
    : null;
}

function validNotice(notice: unknown): notice is UpdateNotice {
  if (notice === null || typeof notice !== "object") return false;
  const value = notice as Partial<UpdateNotice>;
  return (
    value.kind === "tool" &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    typeof value.previousVersion === "string" &&
    fingerprintPattern.test(value.previousVersion) &&
    typeof value.currentVersion === "string" &&
    fingerprintPattern.test(value.currentVersion) &&
    value.previousVersion !== value.currentVersion &&
    Array.isArray(value.changedFields)
  );
}

function fallback(notice: UpdateNotice, reason: string): ToolEnumChanges {
  return Object.freeze({
    status: "fallback",
    reason,
    name: notice.name,
    server: notice.server,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    properties: Object.freeze([]),
  });
}

function inputProperties(tool: ToolDefinition): Record<string, unknown> | null {
  const schema = record(tool.inputSchema);
  if (
    schema === null ||
    schema.type !== "object" ||
    Object.keys(schema).some(
      (key) => key !== "type" && key !== "properties" && key !== "required",
    )
  ) {
    return null;
  }
  const properties =
    schema.properties === undefined ? {} : record(schema.properties);
  if (properties === null) return null;
  const required = schema.required === undefined ? [] : schema.required;
  if (
    !Array.isArray(required) ||
    required.some((name) => typeof name !== "string") ||
    new Set(required).size !== required.length ||
    required.some((name) => !Object.hasOwn(properties, name))
  ) {
    return null;
  }
  return properties;
}

function isValidChoiceForType(type: string, choice: unknown): boolean {
  if (type === "string") return typeof choice === "string";
  if (type === "boolean") return typeof choice === "boolean";
  if (type === "number")
    return typeof choice === "number" && Number.isFinite(choice);
  if (type === "integer")
    return typeof choice === "number" && Number.isInteger(choice);
  return false;
}

function enumValues(value: unknown): readonly ToolEnumChoice[] | null {
  const schema = record(value);
  if (
    schema === null ||
    (schema.type !== "string" &&
      schema.type !== "number" &&
      schema.type !== "integer" &&
      schema.type !== "boolean")
  ) {
    return null;
  }
  if (Object.keys(schema).some((key) => key !== "type" && key !== "enum")) {
    return null;
  }
  if (!Array.isArray(schema.enum)) return null;
  const schemaType = schema.type;
  const choices: ToolEnumChoice[] = [];
  for (const choice of schema.enum) {
    if (!isValidChoiceForType(schemaType, choice)) return null;
    choices.push(
      typeof choice === "number" && Object.is(choice, -0)
        ? 0
        : (choice as ToolEnumChoice),
    );
  }
  if (new Set(choices).size !== choices.length) return null;
  return choices;
}

/** Compare finite scalar choices when supplied definitions match notice fingerprints. */
export async function compareToolEnumChanges(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ToolEnumChanges | null> {
  if (!validNotice(notice)) return null;
  if (!notice.changedFields.includes("inputSchema")) {
    return fallback(notice, "inputSchema not reported as changed");
  }
  if (
    before === undefined ||
    before === null ||
    after === undefined ||
    after === null
  ) {
    return fallback(notice, "missing tool definition");
  }
  try {
    if (
      before.name !== notice.name ||
      after.name !== notice.name ||
      (await toolFingerprint(before)) !== notice.previousVersion ||
      (await toolFingerprint(after)) !== notice.currentVersion
    ) {
      return fallback(notice, "definition does not match notice version");
    }
  } catch {
    return fallback(notice, "definition could not be fingerprinted");
  }

  const prior = inputProperties(before);
  const current = inputProperties(after);
  if (prior === null || current === null) {
    return fallback(notice, "unsupported input schema shape");
  }

  const changes: ToolEnumPropertyChange[] = [];
  const names = [
    ...new Set([...Object.keys(prior), ...Object.keys(current)]),
  ].sort();
  for (const name of names) {
    const priorProperty = Object.hasOwn(prior, name) ? prior[name] : undefined;
    const currentProperty = Object.hasOwn(current, name)
      ? current[name]
      : undefined;
    const priorSchema = record(priorProperty);
    const currentSchema = record(currentProperty);
    const priorHasEnum =
      priorSchema !== null && Object.hasOwn(priorSchema, "enum");
    const currentHasEnum =
      currentSchema !== null && Object.hasOwn(currentSchema, "enum");
    if (!priorHasEnum && !currentHasEnum) continue;
    if (priorProperty === undefined || currentProperty === undefined) {
      return fallback(notice, "enum property was added or removed");
    }
    const priorChoices = enumValues(priorProperty);
    const currentChoices = enumValues(currentProperty);
    if (priorChoices === null || currentChoices === null) {
      return fallback(notice, "unsupported scalar enum definition");
    }
    const added = currentChoices.filter(
      (choice) => !priorChoices.includes(choice),
    );
    const removed = priorChoices.filter(
      (choice) => !currentChoices.includes(choice),
    );
    if (added.length > 0 || removed.length > 0) {
      changes.push(
        Object.freeze({
          name,
          added: Object.freeze(added),
          removed: Object.freeze(removed),
        }),
      );
    }
  }
  if (changes.length === 0) {
    return fallback(notice, "no changed enum choices found");
  }
  return Object.freeze({
    status: "detailed",
    reason: null,
    name: notice.name,
    server: notice.server,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    properties: Object.freeze(changes),
  });
}

function formatChoice(value: ToolEnumChoice): string {
  if (typeof value === "string") {
    return `${escapeUnsafe(JSON.stringify(value))} (string)`;
  }
  if (typeof value === "number") {
    return `${Object.is(value, -0) ? "0" : JSON.stringify(value)} (number)`;
  }
  return `${value ? "true" : "false"} (boolean)`;
}

function choices(
  label: string,
  values: readonly ToolEnumChoice[],
): ViewNode | null {
  if (values.length === 0) return null;
  return el(
    "p",
    {},
    `${label}: ${values.map((value) => formatChoice(value)).join(", ")}.`,
  );
}

/** Render a focused picker detail, retaining the notice's version comparison fallback. */
export async function toolEnumChangesSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  const result = await compareToolEnumChanges(notice, before, after);
  if (result === null) return null;
  const identity =
    result.server === null
      ? result.name
      : `${result.name} on server ${result.server}`;
  const details: ViewNode[] = [
    el("h3", {}, `tool: ${identity}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, result.previousVersion),
      "; current version: ",
      el("code", {}, result.currentVersion),
      ".",
    ),
  ];
  if (result.changesUrl !== null) {
    details.push(
      el("p", {}, el("a", { href: result.changesUrl }, "Compare versions")),
    );
  }
  if (result.status === "detailed") {
    details.push(
      el(
        "section",
        {},
        el("h4", {}, "Allowed choices changed"),
        el(
          "ul",
          {},
          ...result.properties.map((property) =>
            el(
              "li",
              {},
              el("strong", {}, escapeUnsafe(property.name)),
              ...[
                choices("Added choices", property.added),
                choices("Removed choices", property.removed),
              ].filter((row): row is ViewNode => row !== null),
            ),
          ),
        ),
      ),
    );
  } else {
    details.push(
      el(
        "p",
        {},
        result.changedFields.length > 0
          ? `Changed fields: ${result.changedFields.join(", ")}.`
          : "No comparison is available.",
      ),
    );
  }
  return el("section", {}, ...details);
}

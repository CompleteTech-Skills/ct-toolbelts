import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const allowedSchemaKeys = new Set(["type", "properties", "required"]);

type ObjectSchema = {
  properties: Record<string, unknown>;
  required: ReadonlySet<string>;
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

function objectSchema(value: unknown): ObjectSchema | null {
  const schema = record(value);
  if (schema === null) return null;
  if (Object.keys(schema).some((key) => !allowedSchemaKeys.has(key)))
    return null;
  if (schema.type !== "object") return null;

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
  return { properties, required: new Set(required as string[]) };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = record(value);
  if (object !== null) {
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function fallback(notice: UpdateNotice): ViewElement {
  const fields = notice.changedFields;
  return el(
    "p",
    {},
    fields.length > 0
      ? `Changed fields: ${fields.join(", ")}.`
      : "No comparison is available.",
  );
}

// JavaScript lacks Bidi_Class. Match the same right-to-left ranges as waiting-belt-progress.
const rtlText =
  /[\u0590-\u08ff\u200f\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

function propertyEscapes(name: string): RegExp {
  // Normalization and bidirectional layout can make distinct keys look alike.
  return rtlText.test(name) || name !== name.normalize("NFC")
    ? / {2,}|[\p{Cc}\P{ASCII}]/gu
    : / {2,}|[^\S ]|[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
}

function quoteProperty(name: string): string {
  // Quote first so literal backslashes stay distinct from Unicode escapes.
  return JSON.stringify(name).replace(propertyEscapes(name), (text) => {
    // HTML collapses runs of spaces even inside quotes.
    if (text.startsWith(" ")) return "\\u0020".repeat(text.length);
    // JSON needs a separate escape for each UTF-16 code unit.
    return text
      .split("")
      .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
      .join("");
  });
}

function propertyRow(label: string, names: string[], group = names): string[] {
  if (names.length === 0) return [];
  const quote = group.some(
    (name) =>
      name === "" ||
      name.trim() !== name ||
      /[,"'\\]/.test(name) ||
      name.search(propertyEscapes(name)) !== -1,
  );
  const displayed = quote ? names.map(quoteProperty) : names;
  return [`${label}: ${displayed.join(", ")}.`];
}

function schemaRows(prior: ObjectSchema, current: ObjectSchema): string[] {
  const priorNames = Object.keys(prior.properties).sort();
  const currentNames = Object.keys(current.properties).sort();
  const added = currentNames.filter(
    (name) => !Object.hasOwn(prior.properties, name),
  );
  const addedRequired = added.filter((name) => current.required.has(name));
  const removed = priorNames.filter(
    (name) => !Object.hasOwn(current.properties, name),
  );
  const common = priorNames.filter((name) =>
    Object.hasOwn(current.properties, name),
  );
  const becameRequired = common.filter(
    (name) => !prior.required.has(name) && current.required.has(name),
  );
  const becameOptional = common.filter(
    (name) => prior.required.has(name) && !current.required.has(name),
  );
  const changed = common.filter(
    (name) =>
      canonical(prior.properties[name]) !== canonical(current.properties[name]),
  );

  return [
    ...propertyRow("Added", added),
    ...propertyRow("Added required", addedRequired, added),
    ...propertyRow("Removed", removed),
    ...propertyRow("Now required", becameRequired),
    ...propertyRow("Now optional", becameOptional),
    ...propertyRow("Changed definition", changed),
  ];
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

/**
 * Show input and output schema details only when both supplied definitions
 * match the fingerprints in the existing tool notice and use the supported
 * object shape. Otherwise, retain the notice's original changed-field summary.
 */
export async function toolSchemaComparisonSection(
  notice: UpdateNotice,
  before: ToolDefinition,
  after: ToolDefinition,
): Promise<ViewElement | null> {
  if (!validNotice(notice)) return null;
  const inputChanged = notice.changedFields.includes("inputSchema");
  const outputChanged = notice.changedFields.includes("outputSchema");
  if (!inputChanged && !outputChanged) return fallback(notice);
  try {
    if (
      before.name !== notice.name ||
      after.name !== notice.name ||
      (await toolFingerprint(before)) !== notice.previousVersion ||
      (await toolFingerprint(after)) !== notice.currentVersion
    ) {
      return fallback(notice);
    }
  } catch {
    return fallback(notice);
  }

  const sections: ViewElement[] = [];
  if (inputChanged) {
    const prior = objectSchema(before.inputSchema);
    const current = objectSchema(after.inputSchema);
    if (prior === null || current === null) return fallback(notice);
    const rows = schemaRows(prior, current);
    if (rows.length === 0) return fallback(notice);
    sections.push(
      el(
        "section",
        {},
        el("h4", {}, "Input changes"),
        el("ul", {}, ...rows.map((row) => el("li", {}, row))),
      ),
    );
  }

  if (outputChanged) {
    const beforeOutput = before.outputSchema;
    const afterOutput = after.outputSchema;
    if (beforeOutput === undefined && afterOutput === undefined)
      return fallback(notice);
    if (beforeOutput === undefined) {
      sections.push(
        el(
          "section",
          {},
          el("h4", {}, "Output changes"),
          el("ul", {}, el("li", {}, "Output schema added.")),
        ),
      );
    } else if (afterOutput === undefined) {
      sections.push(
        el(
          "section",
          {},
          el("h4", {}, "Output changes"),
          el("ul", {}, el("li", {}, "Output schema removed.")),
        ),
      );
    } else {
      const prior = objectSchema(beforeOutput);
      const current = objectSchema(afterOutput);
      if (prior === null || current === null) return fallback(notice);
      const rows = schemaRows(prior, current);
      if (rows.length === 0) return fallback(notice);
      sections.push(
        el(
          "section",
          {},
          el("h4", {}, "Output changes"),
          el("ul", {}, ...rows.map((row) => el("li", {}, row))),
        ),
      );
    }
  }

  return el("div", {}, ...sections);
}

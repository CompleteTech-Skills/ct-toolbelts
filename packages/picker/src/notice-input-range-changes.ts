import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const allowedSchemaKeys = new Set(["type", "properties", "required"]);
const unsupportedCompositionKeys = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "$ref",
  "$defs",
  "definitions",
  "if",
  "then",
  "else",
  "dependentSchemas",
  "patternProperties",
  "additionalProperties",
]);

type ObjectSchema = {
  properties: Record<string, unknown>;
  required: ReadonlySet<string>;
};

type NumericBound = {
  value: number;
  inclusive: boolean;
};

type NumericBounds = {
  min: NumericBound | null;
  max: NumericBound | null;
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

function hasUnsupportedComposition(
  properties: Record<string, unknown>,
): boolean {
  for (const name of Object.keys(properties)) {
    const property = record(properties[name]);
    if (property === null) return true;
    if (
      Object.keys(property).some((key) => unsupportedCompositionKeys.has(key))
    ) {
      return true;
    }
  }
  return false;
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Object.is(value, -0) ? 0 : value;
}

function extractBound(
  schema: Record<string, unknown>,
  inclusiveKey: "minimum" | "maximum",
  exclusiveKey: "exclusiveMinimum" | "exclusiveMaximum",
): { ok: true; bound: NumericBound | null } | { ok: false } {
  const hasInclusive = Object.hasOwn(schema, inclusiveKey);
  const hasExclusive = Object.hasOwn(schema, exclusiveKey);

  if (!hasInclusive && !hasExclusive) return { ok: true, bound: null };

  if (hasExclusive && typeof schema[exclusiveKey] === "boolean") {
    if (!hasInclusive) return { ok: false };
    const value = finiteNumber(schema[inclusiveKey]);
    if (value === null) return { ok: false };
    return {
      ok: true,
      bound: { value, inclusive: schema[exclusiveKey] === false },
    };
  }

  if (hasInclusive && hasExclusive) return { ok: false };

  if (hasInclusive) {
    const value = finiteNumber(schema[inclusiveKey]);
    if (value === null) return { ok: false };
    return { ok: true, bound: { value, inclusive: true } };
  }

  const value = finiteNumber(schema[exclusiveKey]);
  if (value === null) return { ok: false };
  return { ok: true, bound: { value, inclusive: false } };
}

function numericBounds(schema: Record<string, unknown>): NumericBounds | null {
  const min = extractBound(schema, "minimum", "exclusiveMinimum");
  if (!min.ok) return null;
  const max = extractBound(schema, "maximum", "exclusiveMaximum");
  if (!max.ok) return null;
  return { min: min.bound, max: max.bound };
}

function sameBound(a: NumericBound | null, b: NumericBound | null): boolean {
  if (a === null || b === null) return a === b;
  return a.value === b.value && a.inclusive === b.inclusive;
}

function formatBound(bound: NumericBound | null): string {
  if (bound === null) return "none";
  return `${bound.value} (${bound.inclusive ? "inclusive" : "exclusive"})`;
}

function safeHttpsLink(urlString: string | null): ViewElement | null {
  if (typeof urlString !== "string") return null;
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return null;
  }
  return el("a", { href: urlString }, "View changes");
}

function warningText(notice: UpdateNotice): string {
  if (typeof notice.text === "string" && notice.text.trim().length > 0) {
    return notice.text;
  }
  return notice.changedFields.length > 0
    ? `Changed fields: ${notice.changedFields.join(", ")}.`
    : "No comparison is available.";
}

function fallback(notice: UpdateNotice): ViewElement {
  const text = warningText(notice);
  const link = safeHttpsLink(notice.changesUrl);
  const children: ViewNode[] =
    link !== null && !text.includes(notice.changesUrl as string)
      ? [text, " ", link]
      : [text];
  return el("p", {}, ...children);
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
 * Show documented numeric input limit changes (minimum, maximum, removed bounds,
 * and inclusive versus exclusive endpoints) only when both supplied definitions
 * match the fingerprints in the existing tool notice and use supported object
 * shapes without composition keywords. Otherwise, retain the full warning.
 */
export async function toolInputRangeChangesSection(
  notice: UpdateNotice,
  before: ToolDefinition,
  after: ToolDefinition,
): Promise<ViewElement | null> {
  if (!validNotice(notice)) return null;
  if (!notice.changedFields.includes("inputSchema")) return fallback(notice);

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

  const prior = objectSchema(before.inputSchema);
  const current = objectSchema(after.inputSchema);
  if (prior === null || current === null) return fallback(notice);
  if (
    hasUnsupportedComposition(prior.properties) ||
    hasUnsupportedComposition(current.properties)
  ) {
    return fallback(notice);
  }

  const rows: string[] = [];
  const commonNames = Object.keys(prior.properties)
    .filter((name) => Object.hasOwn(current.properties, name))
    .sort();

  for (const name of commonNames) {
    const priorProp = record(prior.properties[name]);
    const currentProp = record(current.properties[name]);
    if (priorProp === null || currentProp === null) return fallback(notice);

    if (
      (priorProp.type !== "number" && priorProp.type !== "integer") ||
      priorProp.type !== currentProp.type
    ) {
      continue;
    }

    const priorBounds = numericBounds(priorProp);
    const currentBounds = numericBounds(currentProp);
    if (priorBounds === null || currentBounds === null) return fallback(notice);

    const changes: string[] = [];
    if (!sameBound(priorBounds.min, currentBounds.min)) {
      changes.push(
        `minimum ${formatBound(priorBounds.min)} -> ${formatBound(currentBounds.min)}`,
      );
    }
    if (!sameBound(priorBounds.max, currentBounds.max)) {
      changes.push(
        `maximum ${formatBound(priorBounds.max)} -> ${formatBound(currentBounds.max)}`,
      );
    }

    if (changes.length > 0) {
      rows.push(`${name}: ${changes.join("; ")}`);
    }
  }

  if (rows.length === 0) return fallback(notice);

  const link = safeHttpsLink(notice.changesUrl);
  const children: ViewNode[] = [
    el("h4", {}, "Input range changes"),
    el("ul", {}, ...rows.map((row) => el("li", {}, row))),
  ];
  if (link !== null) {
    children.push(el("p", {}, link));
  }
  return el("section", {}, ...children);
}

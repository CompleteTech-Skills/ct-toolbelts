import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const allowedSchemaKeys = new Set(["type", "properties", "required"]);
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const maxNestingDepth = 32;

type ObjectSchema = {
  properties: Record<string, unknown>;
  required: ReadonlySet<string>;
};

export type NestedInputChangesStatus = "detailed" | "fallback";

export type NestedInputChanges = {
  readonly status: NestedInputChangesStatus;
  readonly reason: string | null;
  readonly name: string;
  readonly server: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly changedFields: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly becameRequired: readonly string[];
  readonly becameOptional: readonly string[];
  readonly changedDefinitions: readonly string[];
  readonly unsupportedPaths: readonly string[];
};

type DiffBuckets = {
  added: string[];
  removed: string[];
  becameRequired: string[];
  becameOptional: string[];
  changedDefinitions: string[];
  unsupportedPaths: string[];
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

function escapeUnsafe(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(
      unsafeTextPattern,
      (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}

/**
 * Format a property path using RFC 6901 JSON Pointer syntax so literal dots,
 * slashes, tildes, and repeated child names under different parents remain
 * unambiguous.
 */
export function formatInputPath(segments: readonly string[]): string {
  if (segments.length === 0) return "/";
  return segments
    .map(
      (segment) =>
        `/${escapeUnsafe(segment).replace(/~/g, "~0").replace(/\//g, "~1")}`,
    )
    .join("");
}

function objectSchema(value: unknown): ObjectSchema | null {
  const schema = record(value);
  if (schema === null) return null;
  if (Object.keys(schema).some((key) => !allowedSchemaKeys.has(key))) {
    return null;
  }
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

function looksLikeObjectConstruct(value: unknown): boolean {
  const schema = record(value);
  if (schema === null) return false;
  return (
    schema.type === "object" ||
    Object.hasOwn(schema, "properties") ||
    Object.hasOwn(schema, "required") ||
    Object.hasOwn(schema, "allOf") ||
    Object.hasOwn(schema, "anyOf") ||
    Object.hasOwn(schema, "oneOf") ||
    Object.hasOwn(schema, "$ref") ||
    Object.hasOwn(schema, "additionalProperties") ||
    Object.hasOwn(schema, "patternProperties") ||
    Object.hasOwn(schema, "not") ||
    Object.hasOwn(schema, "if") ||
    Object.hasOwn(schema, "then") ||
    Object.hasOwn(schema, "else")
  );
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

function canonicalObjectSchema(schema: ObjectSchema): string {
  const props = Object.keys(schema.properties)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(schema.properties[key])}`)
    .join(",");
  const req = [...schema.required]
    .sort()
    .map((key) => JSON.stringify(key))
    .join(",");
  return `{"properties":{${props}},"required":[${req}],"type":"object"}`;
}

function sameSchema(prior: unknown, current: unknown): boolean {
  const priorObj = objectSchema(prior);
  const currentObj = objectSchema(current);
  if (priorObj !== null && currentObj !== null) {
    return (
      canonicalObjectSchema(priorObj) === canonicalObjectSchema(currentObj)
    );
  }
  return canonical(prior) === canonical(current);
}

function collectNestedDiffs(
  prior: ObjectSchema,
  current: ObjectSchema,
  prefix: readonly string[],
  depth: number,
  buckets: DiffBuckets,
): void {
  const priorNames = Object.keys(prior.properties).sort();
  const currentNames = Object.keys(current.properties).sort();

  for (const name of currentNames) {
    if (!Object.hasOwn(prior.properties, name)) {
      buckets.added.push(formatInputPath([...prefix, name]));
    }
  }
  for (const name of priorNames) {
    if (!Object.hasOwn(current.properties, name)) {
      buckets.removed.push(formatInputPath([...prefix, name]));
    }
  }

  for (const name of priorNames) {
    if (!Object.hasOwn(current.properties, name)) continue;
    const pathSegments = [...prefix, name];
    const path = formatInputPath(pathSegments);

    const wasRequired = prior.required.has(name);
    const isRequired = current.required.has(name);
    if (!wasRequired && isRequired) buckets.becameRequired.push(path);
    if (wasRequired && !isRequired) buckets.becameOptional.push(path);

    const priorChild = prior.properties[name];
    const currentChild = current.properties[name];
    if (sameSchema(priorChild, currentChild)) continue;

    const priorChildSchema = objectSchema(priorChild);
    const currentChildSchema = objectSchema(currentChild);
    if (priorChildSchema !== null && currentChildSchema !== null) {
      if (depth >= maxNestingDepth) {
        buckets.unsupportedPaths.push(path);
      } else {
        collectNestedDiffs(
          priorChildSchema,
          currentChildSchema,
          pathSegments,
          depth + 1,
          buckets,
        );
      }
      continue;
    }

    if (
      looksLikeObjectConstruct(priorChild) ||
      looksLikeObjectConstruct(currentChild)
    ) {
      buckets.unsupportedPaths.push(path);
    } else {
      buckets.changedDefinitions.push(path);
    }
  }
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

function fallbackResult(
  notice: UpdateNotice,
  reason: string,
): NestedInputChanges {
  return Object.freeze({
    status: "fallback",
    reason,
    name: notice.name,
    server: notice.server,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    added: Object.freeze([]),
    removed: Object.freeze([]),
    becameRequired: Object.freeze([]),
    becameOptional: Object.freeze([]),
    changedDefinitions: Object.freeze([]),
    unsupportedPaths: Object.freeze([]),
  });
}

function hasAnyChange(buckets: DiffBuckets): boolean {
  return (
    buckets.added.length > 0 ||
    buckets.removed.length > 0 ||
    buckets.becameRequired.length > 0 ||
    buckets.becameOptional.length > 0 ||
    buckets.changedDefinitions.length > 0 ||
    buckets.unsupportedPaths.length > 0
  );
}

/**
 * Compare nested object input schemas for a tool update notice when both
 * supplied definitions match the notice's pinned fingerprints and use the
 * supported object subset. Preserves both versions and any existing comparison
 * link. Never makes claims about server behavior.
 */
export async function compareNestedInputChanges(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<NestedInputChanges | null> {
  if (!validNotice(notice)) return null;
  if (!notice.changedFields.includes("inputSchema")) {
    return fallbackResult(notice, "inputSchema not reported as changed");
  }
  if (
    before === undefined ||
    before === null ||
    after === undefined ||
    after === null
  ) {
    return fallbackResult(notice, "missing tool definition");
  }

  try {
    if (
      before.name !== notice.name ||
      after.name !== notice.name ||
      (await toolFingerprint(before)) !== notice.previousVersion ||
      (await toolFingerprint(after)) !== notice.currentVersion
    ) {
      return fallbackResult(notice, "definition does not match notice version");
    }
  } catch {
    return fallbackResult(notice, "definition could not be fingerprinted");
  }

  const prior = objectSchema(before.inputSchema);
  const current = objectSchema(after.inputSchema);
  if (prior === null || current === null) {
    return fallbackResult(notice, "unsupported input schema shape");
  }

  const buckets: DiffBuckets = {
    added: [],
    removed: [],
    becameRequired: [],
    becameOptional: [],
    changedDefinitions: [],
    unsupportedPaths: [],
  };
  collectNestedDiffs(prior, current, [], 0, buckets);
  if (!hasAnyChange(buckets)) {
    return fallbackResult(notice, "no semantic input schema differences found");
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
    added: Object.freeze(buckets.added.sort()),
    removed: Object.freeze(buckets.removed.sort()),
    becameRequired: Object.freeze(buckets.becameRequired.sort()),
    becameOptional: Object.freeze(buckets.becameOptional.sort()),
    changedDefinitions: Object.freeze(buckets.changedDefinitions.sort()),
    unsupportedPaths: Object.freeze(buckets.unsupportedPaths.sort()),
  });
}

function changeRow(label: string, paths: readonly string[]): ViewElement {
  if (paths.length === 1 && !paths[0].includes(", ")) {
    return el("li", {}, `${label}: ${paths[0]}.`);
  }
  return el(
    "li",
    {},
    `${label}:`,
    el("ul", {}, ...paths.map((path) => el("li", {}, path))),
  );
}

function changeRows(result: NestedInputChanges): ViewElement[] {
  const groups: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["Added", result.added],
    ["Removed", result.removed],
    ["Now required", result.becameRequired],
    ["Now optional", result.becameOptional],
    ["Changed definition", result.changedDefinitions],
    ["Changed definition (unsupported nested schema)", result.unsupportedPaths],
  ];
  return groups.flatMap(([label, paths]) =>
    paths.length > 0 ? [changeRow(label, paths)] : [],
  );
}

function fallbackParagraph(changedFields: readonly string[]): ViewElement {
  return el(
    "p",
    {},
    changedFields.length > 0
      ? `Changed fields: ${changedFields.join(", ")}.`
      : "No comparison is available.",
  );
}

/**
 * Render an informational view section showing nested input schema changes for
 * an approved tool update notice. Preserves the item identity, both pinned
 * versions, and any existing comparison link, and falls back to the notice's
 * changed-field summary when definitions are missing, mismatched, or
 * unsupported.
 */
export async function nestedInputChangesSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  const result = await compareNestedInputChanges(notice, before, after);
  if (result === null) return null;

  const identity =
    result.server !== null
      ? `${result.name} on server ${result.server}`
      : result.name;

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
        el("h4", {}, "Input changes"),
        el("ul", {}, ...changeRows(result)),
      ),
    );
  } else {
    details.push(fallbackParagraph(result.changedFields));
  }

  return el("section", {}, ...details);
}

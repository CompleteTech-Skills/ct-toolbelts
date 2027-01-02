import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import {
  compareNestedInputChanges,
  formatInputPath,
  type NestedInputChanges,
} from "./notice-nested-input-changes.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const allowedObjectKeys = new Set(["type", "properties", "required"]);
const allowedTupleArrayKeys = new Set(["type", "prefixItems", "items"]);
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const maxNestingDepth = 32;

export type FieldPathSegment =
  | { readonly kind: "property"; readonly name: string }
  | { readonly kind: "index"; readonly index: number };

export type FieldChangeKind =
  | "added"
  | "removed"
  | "became-required"
  | "became-optional"
  | "changed-definition"
  | "unsupported-path";

export type FieldSchemaScope = "inputSchema" | "outputSchema";

export type ReadableFieldPathEntry = {
  readonly scope: FieldSchemaScope;
  readonly change: FieldChangeKind;
  readonly segments: readonly FieldPathSegment[];
  readonly pointer: string;
  readonly label: string;
};

export type NoticeFieldPathReadingStatus = "detailed" | "top-level-only";

export type NoticeFieldPathReading = {
  readonly status: NoticeFieldPathReadingStatus;
  readonly reason: string | null;
  readonly name: string;
  readonly server: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly changedFields: readonly string[];
  readonly entries: readonly ReadableFieldPathEntry[];
};

type ObjectSchema = {
  readonly kind: "object";
  readonly properties: Record<string, unknown>;
  readonly required: ReadonlySet<string>;
};

type TupleArraySchema = {
  readonly kind: "tuple-array";
  readonly items: readonly unknown[];
};

const changeLabels: Readonly<Record<FieldChangeKind, string>> = Object.freeze({
  added: "Added",
  removed: "Removed",
  "became-required": "Now required",
  "became-optional": "Now optional",
  "changed-definition": "Changed definition",
  "unsupported-path": "Changed definition (unsupported nested schema)",
});

const changeOrder: readonly FieldChangeKind[] = [
  "added",
  "removed",
  "became-required",
  "became-optional",
  "changed-definition",
  "unsupported-path",
];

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
  return value.replace(
    unsafeTextPattern,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return null;
  }
  return value;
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

function objectSchema(value: unknown): ObjectSchema | null {
  const schema = record(value);
  if (schema === null) return null;
  if (Object.keys(schema).some((key) => !allowedObjectKeys.has(key))) {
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
  return {
    kind: "object",
    properties,
    required: new Set(required as string[]),
  };
}

function tupleArraySchema(value: unknown): TupleArraySchema | null {
  const schema = record(value);
  if (schema === null) return null;
  if (schema.type !== "array") return null;
  if (Object.keys(schema).some((key) => !allowedTupleArrayKeys.has(key))) {
    return null;
  }
  const hasPrefixItems = Object.hasOwn(schema, "prefixItems");
  const hasItems = Object.hasOwn(schema, "items");
  if (hasPrefixItems && hasItems) return null;
  if (hasPrefixItems && Array.isArray(schema.prefixItems)) {
    return { kind: "tuple-array", items: schema.prefixItems };
  }
  if (hasItems && Array.isArray(schema.items)) {
    return { kind: "tuple-array", items: schema.items };
  }
  return null;
}

function looksLikeNestedConstruct(value: unknown): boolean {
  const schema = record(value);
  if (schema === null) return false;
  return (
    schema.type === "object" ||
    schema.type === "array" ||
    Object.hasOwn(schema, "properties") ||
    Object.hasOwn(schema, "required") ||
    Object.hasOwn(schema, "prefixItems") ||
    Object.hasOwn(schema, "items") ||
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

function canonicalSchema(value: unknown): string {
  const obj = objectSchema(value);
  if (obj !== null) {
    const props = Object.keys(obj.properties)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalSchema(obj.properties[key])}`,
      )
      .join(",");
    const req = [...obj.required]
      .sort()
      .map((key) => JSON.stringify(key))
      .join(",");
    return `{"properties":{${props}},"required":[${req}],"type":"object"}`;
  }
  const tuple = tupleArraySchema(value);
  if (tuple !== null) {
    return `{"prefixItems":[${tuple.items.map(canonicalSchema).join(",")}],"type":"array"}`;
  }
  return canonical(value);
}

function sameSchema(prior: unknown, current: unknown): boolean {
  return canonicalSchema(prior) === canonicalSchema(current);
}

function freezeSegments(
  segments: readonly FieldPathSegment[],
): readonly FieldPathSegment[] {
  return Object.freeze(
    segments.map((segment) =>
      segment.kind === "property"
        ? Object.freeze({ kind: "property" as const, name: segment.name })
        : Object.freeze({ kind: "index" as const, index: segment.index }),
    ),
  );
}

function makePointerFromSegments(
  segments: readonly FieldPathSegment[],
): string {
  return formatInputPath(
    segments.map((segment) =>
      segment.kind === "property" ? segment.name : String(segment.index),
    ),
  );
}

/**
 * Parse an RFC 6901 JSON Pointer whose segments represent object property
 * names (such as the paths produced by `compareNestedInputChanges`). Returns
 * `null` when the pointer does not start with `/` or contains an invalid `~`
 * escape sequence.
 */
export function parseJsonPointerSegments(
  pointer: string,
): readonly FieldPathSegment[] | null {
  if (typeof pointer !== "string" || !pointer.startsWith("/")) return null;
  if (pointer === "/") return Object.freeze([]);
  const rawParts = pointer.slice(1).split("/");
  const segments: FieldPathSegment[] = [];
  for (const part of rawParts) {
    if (/~(?![01])/.test(part)) return null;
    const name = part.replace(/~1/g, "/").replace(/~0/g, "~");
    segments.push(Object.freeze({ kind: "property", name }));
  }
  return Object.freeze(segments);
}

/**
 * Format structured field path segments into a labelled, unambiguous reading
 * string. Property names are always quoted (so literal punctuation stays inside
 * one segment) and array positions are labelled explicitly (so position 0 is
 * distinct from a property named "0").
 */
export function formatFieldPathSegments(
  segments: readonly FieldPathSegment[],
): string {
  if (segments.length === 0) return "root";
  return segments
    .map((segment) =>
      segment.kind === "property"
        ? `property ${escapeUnsafe(JSON.stringify(segment.name))}`
        : `array position ${segment.index}`,
    )
    .join(" > ");
}

function makeEntry(
  scope: FieldSchemaScope,
  change: FieldChangeKind,
  segments: readonly FieldPathSegment[],
  pointer?: string,
): ReadableFieldPathEntry {
  const frozenSegments = freezeSegments(segments);
  return Object.freeze({
    scope,
    change,
    segments: frozenSegments,
    pointer: pointer ?? makePointerFromSegments(frozenSegments),
    label: formatFieldPathSegments(frozenSegments),
  });
}

function compareSegments(
  a: readonly FieldPathSegment[],
  b: readonly FieldPathSegment[],
): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i += 1) {
    const segA = a[i]!;
    const segB = b[i]!;
    if (segA.kind !== segB.kind) {
      return segA.kind === "property" ? -1 : 1;
    }
    if (segA.kind === "index" && segB.kind === "index") {
      if (segA.index !== segB.index) return segA.index - segB.index;
    } else if (segA.kind === "property" && segB.kind === "property") {
      if (segA.name < segB.name) return -1;
      if (segA.name > segB.name) return 1;
    }
  }
  return a.length - b.length;
}

function sortEntries(
  entries: ReadableFieldPathEntry[],
): readonly ReadableFieldPathEntry[] {
  return Object.freeze(
    entries.sort((a, b) => {
      if (a.scope !== b.scope) {
        return a.scope === "inputSchema" ? -1 : 1;
      }
      const orderA = changeOrder.indexOf(a.change);
      const orderB = changeOrder.indexOf(b.change);
      if (orderA !== orderB) return orderA - orderB;
      return compareSegments(a.segments, b.segments);
    }),
  );
}

function topLevelOnly(
  notice: UpdateNotice,
  reason: string,
): NoticeFieldPathReading {
  return Object.freeze({
    status: "top-level-only",
    reason,
    name: escapeUnsafe(notice.name),
    server: notice.server === null ? null : escapeUnsafe(notice.server),
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze(
      notice.changedFields.map((field) => escapeUnsafe(field)),
    ),
    entries: Object.freeze([]),
  });
}

function comparisonMatchesNotice(
  notice: UpdateNotice,
  comparison: NestedInputChanges,
): boolean {
  return (
    comparison.name === notice.name &&
    comparison.server === notice.server &&
    comparison.previousVersion === notice.previousVersion &&
    comparison.currentVersion === notice.currentVersion
  );
}

/**
 * Compose an existing tool update notice and a `NestedInputChanges` result
 * into structured, labelled field path entries. Every segment emitted by
 * `compareNestedInputChanges` is an object property name, even when it
 * contains punctuation or digits. When comparison data is missing, mismatched,
 * or non-detailed, stops at the top-level changed-field summary.
 */
export function readNoticeFieldPathsFromComparison(
  notice: UpdateNotice,
  comparison?: NestedInputChanges | null,
): NoticeFieldPathReading | null {
  if (!validNotice(notice)) return null;
  if (comparison === undefined || comparison === null) {
    return topLevelOnly(notice, "no schema comparison evidence available");
  }
  if (!comparisonMatchesNotice(notice, comparison)) {
    return topLevelOnly(notice, "schema comparison does not match notice");
  }
  if (comparison.status !== "detailed") {
    return topLevelOnly(
      notice,
      comparison.reason ?? "only top-level changed-field evidence is available",
    );
  }

  const buckets: ReadonlyArray<readonly [FieldChangeKind, readonly string[]]> =
    [
      ["added", comparison.added],
      ["removed", comparison.removed],
      ["became-required", comparison.becameRequired],
      ["became-optional", comparison.becameOptional],
      ["changed-definition", comparison.changedDefinitions],
      ["unsupported-path", comparison.unsupportedPaths],
    ];

  const entries: ReadableFieldPathEntry[] = [];
  for (const [change, pointers] of buckets) {
    for (const pointer of pointers) {
      const segments = parseJsonPointerSegments(pointer);
      if (segments === null) {
        return topLevelOnly(notice, "comparison contained an invalid path");
      }
      entries.push(makeEntry("inputSchema", change, segments, pointer));
    }
  }

  if (entries.length === 0) {
    return topLevelOnly(notice, "no nested field paths found");
  }

  return Object.freeze({
    status: "detailed",
    reason: null,
    name: escapeUnsafe(notice.name),
    server: notice.server === null ? null : escapeUnsafe(notice.server),
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze(
      notice.changedFields.map((field) => escapeUnsafe(field)),
    ),
    entries: sortEntries(entries),
  });
}

function collectMixedSchemaDiffs(
  scope: FieldSchemaScope,
  prior: unknown,
  current: unknown,
  prefix: readonly FieldPathSegment[],
  depth: number,
  entries: ReadableFieldPathEntry[],
): void {
  if (sameSchema(prior, current)) return;

  const priorObj = objectSchema(prior);
  const currentObj = objectSchema(current);
  if (priorObj !== null && currentObj !== null) {
    if (depth >= maxNestingDepth) {
      entries.push(makeEntry(scope, "unsupported-path", prefix));
      return;
    }
    const priorNames = Object.keys(priorObj.properties).sort();
    const currentNames = Object.keys(currentObj.properties).sort();

    for (const name of currentNames) {
      if (!Object.hasOwn(priorObj.properties, name)) {
        entries.push(
          makeEntry(scope, "added", [...prefix, { kind: "property", name }]),
        );
      }
    }
    for (const name of priorNames) {
      if (!Object.hasOwn(currentObj.properties, name)) {
        entries.push(
          makeEntry(scope, "removed", [...prefix, { kind: "property", name }]),
        );
      }
    }

    for (const name of priorNames) {
      if (!Object.hasOwn(currentObj.properties, name)) continue;
      const nextPrefix: readonly FieldPathSegment[] = [
        ...prefix,
        { kind: "property", name },
      ];
      const wasRequired = priorObj.required.has(name);
      const isRequired = currentObj.required.has(name);
      if (!wasRequired && isRequired) {
        entries.push(makeEntry(scope, "became-required", nextPrefix));
      }
      if (wasRequired && !isRequired) {
        entries.push(makeEntry(scope, "became-optional", nextPrefix));
      }
      collectMixedSchemaDiffs(
        scope,
        priorObj.properties[name],
        currentObj.properties[name],
        nextPrefix,
        depth + 1,
        entries,
      );
    }
    return;
  }

  const priorTuple = tupleArraySchema(prior);
  const currentTuple = tupleArraySchema(current);
  if (priorTuple !== null && currentTuple !== null) {
    if (depth >= maxNestingDepth) {
      entries.push(makeEntry(scope, "unsupported-path", prefix));
      return;
    }
    const maxLen = Math.max(priorTuple.items.length, currentTuple.items.length);
    for (let index = 0; index < maxLen; index += 1) {
      const nextPrefix: readonly FieldPathSegment[] = [
        ...prefix,
        { kind: "index", index },
      ];
      const hasPrior = index < priorTuple.items.length;
      const hasCurrent = index < currentTuple.items.length;
      if (!hasPrior && hasCurrent) {
        entries.push(makeEntry(scope, "added", nextPrefix));
      } else if (hasPrior && !hasCurrent) {
        entries.push(makeEntry(scope, "removed", nextPrefix));
      } else {
        collectMixedSchemaDiffs(
          scope,
          priorTuple.items[index],
          currentTuple.items[index],
          nextPrefix,
          depth + 1,
          entries,
        );
      }
    }
    return;
  }

  if (looksLikeNestedConstruct(prior) || looksLikeNestedConstruct(current)) {
    entries.push(makeEntry(scope, "unsupported-path", prefix));
  } else {
    entries.push(makeEntry(scope, "changed-definition", prefix));
  }
}

async function matchingDefinitions(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<boolean> {
  if (
    before === undefined ||
    before === null ||
    after === undefined ||
    after === null
  ) {
    return false;
  }
  try {
    return (
      before.name === notice.name &&
      after.name === notice.name &&
      (await toolFingerprint(before)) === notice.previousVersion &&
      (await toolFingerprint(after)) === notice.currentVersion
    );
  } catch {
    return false;
  }
}

function hasTupleArraySchema(value: unknown, depth = 0): boolean {
  if (depth > maxNestingDepth) return false;
  if (tupleArraySchema(value) !== null) return true;
  const obj = objectSchema(value);
  if (obj !== null) {
    return Object.keys(obj.properties).some((key) =>
      hasTupleArraySchema(obj.properties[key], depth + 1),
    );
  }
  return false;
}

/**
 * Compose an existing tool update notice with optional before/after tool
 * definitions to locate precise changed definition fields as labelled path
 * segments. Uses `compareNestedInputChanges` for object-only input schemas and
 * also supports tuple array positions (`prefixItems` or array `items`) so array
 * positions are explicitly distinguished from object properties named with
 * digits. When only top-level evidence exists, stops at that level.
 */
export async function readNoticeFieldPaths(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<NoticeFieldPathReading | null> {
  if (!validNotice(notice)) return null;

  const inputChanged = notice.changedFields.includes("inputSchema");
  const outputChanged = notice.changedFields.includes("outputSchema");
  if (!inputChanged && !outputChanged) {
    return topLevelOnly(notice, "no schema fields reported as changed");
  }

  const inputComparison = await compareNestedInputChanges(
    notice,
    before,
    after,
  );
  const inputHasTuples =
    inputChanged &&
    before !== undefined &&
    before !== null &&
    after !== undefined &&
    after !== null &&
    (hasTupleArraySchema(before.inputSchema) ||
      hasTupleArraySchema(after.inputSchema));

  if (
    inputComparison !== null &&
    inputComparison.status === "detailed" &&
    !inputHasTuples &&
    !outputChanged
  ) {
    return readNoticeFieldPathsFromComparison(notice, inputComparison);
  }

  if (!(await matchingDefinitions(notice, before, after))) {
    return topLevelOnly(
      notice,
      inputComparison?.reason ?? "missing or mismatched tool definitions",
    );
  }

  const entries: ReadableFieldPathEntry[] = [];
  if (inputChanged) {
    if (
      inputComparison !== null &&
      inputComparison.status === "detailed" &&
      !inputHasTuples
    ) {
      const fromInput = readNoticeFieldPathsFromComparison(
        notice,
        inputComparison,
      );
      if (fromInput !== null && fromInput.status === "detailed") {
        entries.push(...fromInput.entries);
      }
    } else if (
      objectSchema(before!.inputSchema) !== null ||
      tupleArraySchema(before!.inputSchema) !== null
    ) {
      collectMixedSchemaDiffs(
        "inputSchema",
        before!.inputSchema,
        after!.inputSchema,
        [],
        0,
        entries,
      );
    }
  }

  if (outputChanged) {
    const beforeOutput = before!.outputSchema;
    const afterOutput = after!.outputSchema;
    if (beforeOutput === undefined && afterOutput !== undefined) {
      entries.push(makeEntry("outputSchema", "added", []));
    } else if (beforeOutput !== undefined && afterOutput === undefined) {
      entries.push(makeEntry("outputSchema", "removed", []));
    } else if (beforeOutput !== undefined && afterOutput !== undefined) {
      if (
        objectSchema(beforeOutput) !== null ||
        tupleArraySchema(beforeOutput) !== null
      ) {
        collectMixedSchemaDiffs(
          "outputSchema",
          beforeOutput,
          afterOutput,
          [],
          0,
          entries,
        );
      }
    }
  }

  if (entries.length === 0) {
    return topLevelOnly(notice, "only top-level schema evidence is available");
  }

  return Object.freeze({
    status: "detailed",
    reason: null,
    name: escapeUnsafe(notice.name),
    server: notice.server === null ? null : escapeUnsafe(notice.server),
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze(
      notice.changedFields.map((field) => escapeUnsafe(field)),
    ),
    entries: sortEntries(entries),
  });
}

function renderSegmentNodes(segments: readonly FieldPathSegment[]): ViewNode[] {
  if (segments.length === 0) {
    return [el("span", { "data-segment-kind": "root" }, "root")];
  }
  const nodes: ViewNode[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    if (i > 0) nodes.push(" > ");
    const segment = segments[i]!;
    if (segment.kind === "property") {
      nodes.push(
        el(
          "span",
          { "data-segment-kind": "property" },
          "property ",
          el("code", {}, escapeUnsafe(JSON.stringify(segment.name))),
        ),
      );
    } else {
      nodes.push(
        el(
          "span",
          { "data-segment-kind": "index" },
          "array position ",
          el("code", {}, String(segment.index)),
        ),
      );
    }
  }
  return nodes;
}

function renderScopeSection(
  title: string,
  entries: readonly ReadableFieldPathEntry[],
): ViewElement {
  const groups: ViewElement[] = [];
  for (const change of changeOrder) {
    const matched = entries.filter((entry) => entry.change === change);
    if (matched.length === 0) continue;
    groups.push(
      el(
        "li",
        { "data-change-kind": change },
        `${changeLabels[change]}:`,
        el(
          "ul",
          {},
          ...matched.map((entry) =>
            el("li", {}, ...renderSegmentNodes(entry.segments)),
          ),
        ),
      ),
    );
  }
  return el("section", {}, el("h4", {}, title), el("ul", {}, ...groups));
}

/**
 * Render an informational picker section from a `NoticeFieldPathReading`.
 * Preserves tool and server names, old and new fingerprints, and any valid
 * HTTPS comparison link. Never includes approval controls or alters decisions.
 */
export function renderFieldPathReadingSection(
  reading: NoticeFieldPathReading,
): ViewElement {
  const identity =
    reading.server !== null
      ? `${reading.name} on server ${reading.server}`
      : reading.name;

  const children: ViewNode[] = [
    el("h3", {}, `tool: ${identity}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, reading.previousVersion),
      "; current version: ",
      el("code", {}, reading.currentVersion),
      ".",
    ),
  ];

  const validUrl = safeHttpsUrl(reading.changesUrl);
  if (validUrl !== null) {
    children.push(el("p", {}, el("a", { href: validUrl }, "Compare versions")));
  }

  if (reading.status === "detailed" && reading.entries.length > 0) {
    const inputEntries = reading.entries.filter(
      (entry) => entry.scope === "inputSchema",
    );
    const outputEntries = reading.entries.filter(
      (entry) => entry.scope === "outputSchema",
    );
    if (inputEntries.length > 0) {
      children.push(renderScopeSection("Input field changes", inputEntries));
    }
    if (outputEntries.length > 0) {
      children.push(renderScopeSection("Output field changes", outputEntries));
    }
  } else {
    children.push(
      el(
        "p",
        {},
        reading.changedFields.length > 0
          ? `Changed fields: ${reading.changedFields.join(", ")}.`
          : "No comparison is available.",
      ),
    );
  }

  return el(
    "section",
    {
      "data-field-path-reading": "",
      "data-path-status": reading.status,
    },
    ...children,
  );
}

/**
 * Convenience helper that composes `readNoticeFieldPaths` and
 * `renderFieldPathReadingSection`. Returns `null` for invalid or non-tool
 * notices (such as skill notices).
 */
export async function noticeFieldPathReadingSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  const reading = await readNoticeFieldPaths(notice, before, after);
  if (reading === null) return null;
  return renderFieldPathReadingSection(reading);
}

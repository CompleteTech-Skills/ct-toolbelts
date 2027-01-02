import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const maxNestingDepth = 48;
type DefaultChange = Readonly<{
  path: string;
  kind: "added" | "removed" | "replaced";
  previous?: unknown;
  current?: unknown;
}>;

export type ToolDefaultChanges = Readonly<{
  status: "detailed" | "fallback";
  reason: string | null;
  name: string;
  server: string | null;
  announcement: string;
  previousVersion: string;
  currentVersion: string;
  changesUrl: string | null;
  changedFields: readonly string[];
  changes: readonly DefaultChange[];
}>;

function record(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? (value as Record<string, unknown>)
    : null;
}

function safeSegment(value: string): string {
  return value.replace(
    unsafeTextPattern,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function pointer(path: readonly string[]): string {
  return path.length === 0
    ? "/"
    : path
        .map(
          (part) =>
            `/${safeSegment(part).replace(/~/g, "~0").replace(/\//g, "~1")}`,
        )
        .join("");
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

function collectDefaults(
  value: unknown,
  path: readonly string[],
  found: Map<string, unknown>,
  depth = 0,
): boolean {
  if (depth > maxNestingDepth) return false;
  const schema = record(value);
  if (schema === null) return true;
  if (Object.hasOwn(schema, "default"))
    found.set(pointer(path), schema.default);

  const properties =
    schema.properties === undefined ? {} : record(schema.properties);
  if (properties === null) return false;
  for (const key of Object.keys(properties).sort()) {
    if (
      !collectDefaults(
        properties[key],
        [...path, "properties", key],
        found,
        depth + 1,
      )
    )
      return false;
  }

  for (const key of [
    "items",
    "additionalProperties",
    "not",
    "if",
    "then",
    "else",
  ]) {
    if (
      Object.hasOwn(schema, key) &&
      !collectDefaults(schema[key], [...path, key], found, depth + 1)
    )
      return false;
  }
  for (const key of ["prefixItems", "allOf", "anyOf", "oneOf"]) {
    if (!Object.hasOwn(schema, key)) continue;
    const children = schema[key];
    if (!Array.isArray(children)) return false;
    for (let i = 0; i < children.length; i++) {
      if (
        !collectDefaults(
          children[i],
          [...path, key, String(i)],
          found,
          depth + 1,
        )
      )
        return false;
    }
  }
  return true;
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

function fallback(notice: UpdateNotice, reason: string): ToolDefaultChanges {
  const identity =
    notice.server === null
      ? notice.name
      : `${notice.name} on server ${notice.server}`;
  return Object.freeze({
    status: "fallback",
    reason,
    name: notice.name,
    server: notice.server,
    announcement: `Default comparison for ${identity}.`,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    changes: Object.freeze([]),
  });
}

/** Compare explicit JSON Schema defaults from exact prior and current tool definitions. */
export async function compareToolDefaultChanges(
  decision: { readonly outcome: string },
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ToolDefaultChanges | null> {
  if (decision.outcome !== "soft-warning" || !validNotice(notice)) return null;
  if (!notice.changedFields.includes("inputSchema"))
    return fallback(notice, "inputSchema not reported as changed");
  if (before == null || after == null)
    return fallback(notice, "missing tool definition");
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
  const prior = new Map<string, unknown>();
  const current = new Map<string, unknown>();
  if (
    !collectDefaults(before.inputSchema, ["inputSchema"], prior) ||
    !collectDefaults(after.inputSchema, ["inputSchema"], current)
  ) {
    return fallback(notice, "unsupported input schema shape");
  }
  const changes: DefaultChange[] = [];
  for (const path of [
    ...new Set([...prior.keys(), ...current.keys()]),
  ].sort()) {
    const had = prior.has(path);
    const has = current.has(path);
    if (
      had &&
      has &&
      canonical(prior.get(path)) === canonical(current.get(path))
    )
      continue;
    changes.push(
      Object.freeze({
        path,
        kind: !had ? "added" : !has ? "removed" : "replaced",
        ...(had ? { previous: prior.get(path) } : {}),
        ...(has ? { current: current.get(path) } : {}),
      }),
    );
  }
  if (changes.length === 0)
    return fallback(notice, "no default differences found");
  const identity =
    notice.server === null
      ? notice.name
      : `${notice.name} on server ${notice.server}`;
  return Object.freeze({
    status: "detailed",
    reason: null,
    name: notice.name,
    server: notice.server,
    announcement: `Default comparison for ${identity}.`,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    changes: Object.freeze(changes),
  });
}

function display(value: unknown): string {
  return JSON.stringify(value);
}

/** Render a read-only default comparison, retaining the warning identity and destination. */
export async function toolDefaultChangesSection(
  decision: { readonly outcome: string },
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  const result = await compareToolDefaultChanges(
    decision,
    notice,
    before,
    after,
  );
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
  if (result.changesUrl !== null)
    details.push(
      el("p", {}, el("a", { href: result.changesUrl }, "Compare versions")),
    );
  if (result.status === "fallback") {
    details.push(
      el("p", {}, `Changed fields: ${result.changedFields.join(", ")}.`),
    );
  } else {
    details.push(
      el(
        "section",
        {},
        el("h4", {}, "Input default changes"),
        el(
          "ul",
          {},
          ...result.changes.map((change) =>
            el(
              "li",
              {},
              `${change.kind === "added" ? "Default added" : change.kind === "removed" ? "Default removed" : "Default replaced"} at ${change.path}: `,
              change.kind === "added"
                ? display(change.current)
                : change.kind === "removed"
                  ? display(change.previous)
                  : `${display(change.previous)} → ${display(change.current)}`,
            ),
          ),
        ),
      ),
    );
  }
  return el("section", {}, ...details);
}

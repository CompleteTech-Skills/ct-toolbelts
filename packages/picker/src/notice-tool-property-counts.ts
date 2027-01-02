import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const supportedSchemaKeys = new Set([
  "type",
  "properties",
  "required",
  "minProperties",
  "maxProperties",
]);

export type ToolPropertyCountLimitChange = {
  readonly name: "minProperties" | "maxProperties";
  readonly previous: number | null;
  readonly current: number | null;
};

export type ToolPropertyCountChanges = {
  readonly status: "detailed" | "fallback";
  readonly reason: string | null;
  readonly name: string;
  readonly server: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly changedFields: readonly string[];
  readonly limits: readonly ToolPropertyCountLimitChange[];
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
    (value.server === null ||
      (typeof value.server === "string" && value.server.trim().length > 0)) &&
    typeof value.previousVersion === "string" &&
    fingerprintPattern.test(value.previousVersion) &&
    typeof value.currentVersion === "string" &&
    fingerprintPattern.test(value.currentVersion) &&
    value.previousVersion !== value.currentVersion &&
    Array.isArray(value.changedFields)
  );
}

function fallback(
  notice: UpdateNotice,
  reason: string,
): ToolPropertyCountChanges {
  return Object.freeze({
    status: "fallback",
    reason,
    name: notice.name,
    server: notice.server,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    limits: Object.freeze([]),
  });
}

function objectInputSchema(value: unknown): Record<string, unknown> | null {
  const schema = record(value);
  if (
    schema === null ||
    schema.type !== "object" ||
    Object.keys(schema).some((key) => !supportedSchemaKeys.has(key))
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
  return schema;
}

function propertyLimit(
  schema: Record<string, unknown>,
  name: "minProperties" | "maxProperties",
): number | null | undefined {
  if (!Object.hasOwn(schema, name)) return null;
  const value = schema[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return undefined;
  }
  return value;
}

function fallbackText(result: ToolPropertyCountChanges): string {
  return result.changedFields.length > 0
    ? `Changed fields: ${result.changedFields.join(", ")}.`
    : "No comparison is available.";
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
  return el("a", { href: urlString }, "Compare versions");
}

/** Compare object property count bounds only when supplied definitions match the notice fingerprints. */
export async function compareToolPropertyCountChanges(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ToolPropertyCountChanges | null> {
  if (!validNotice(notice)) return null;
  if (!notice.changedFields.includes("inputSchema")) {
    return fallback(notice, "inputSchema not reported as changed");
  }
  if (before == null || after == null) {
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

  const prior = objectInputSchema(before.inputSchema);
  const current = objectInputSchema(after.inputSchema);
  if (prior === null || current === null) {
    return fallback(notice, "unsupported input schema shape");
  }
  const priorMin = propertyLimit(prior, "minProperties");
  const priorMax = propertyLimit(prior, "maxProperties");
  const currentMin = propertyLimit(current, "minProperties");
  const currentMax = propertyLimit(current, "maxProperties");
  if (
    priorMin === undefined ||
    priorMax === undefined ||
    currentMin === undefined ||
    currentMax === undefined
  ) {
    return fallback(notice, "unsupported property count limit");
  }
  if (
    (priorMin !== null && priorMax !== null && priorMin > priorMax) ||
    (currentMin !== null && currentMax !== null && currentMin > currentMax)
  ) {
    return fallback(notice, "inconsistent property count limits");
  }

  const limits: ToolPropertyCountLimitChange[] = [];
  if (priorMin !== currentMin) {
    limits.push(
      Object.freeze({
        name: "minProperties",
        previous: priorMin,
        current: currentMin,
      }),
    );
  }
  if (priorMax !== currentMax) {
    limits.push(
      Object.freeze({
        name: "maxProperties",
        previous: priorMax,
        current: currentMax,
      }),
    );
  }
  if (limits.length === 0)
    return fallback(notice, "no changed property count limits found");

  return Object.freeze({
    status: "detailed",
    reason: null,
    name: notice.name,
    server: notice.server,
    previousVersion: notice.previousVersion,
    currentVersion: notice.currentVersion,
    changesUrl: notice.changesUrl,
    changedFields: Object.freeze([...notice.changedFields]),
    limits: Object.freeze(limits),
  });
}

/** Render focused property count changes while preserving generic notice context on fallback. */
export async function toolPropertyCountChangesSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  const result = await compareToolPropertyCountChanges(notice, before, after);
  if (result === null) return null;
  const identity =
    result.server === null
      ? result.name
      : `${result.name} on server ${result.server}`;
  const children: ViewNode[] = [
    el("h3", {}, `tool: ${identity}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, result.previousVersion),
      "; Current version: ",
      el("code", {}, result.currentVersion),
      ".",
    ),
  ];
  const link = safeHttpsLink(result.changesUrl);
  if (link !== null) children.push(el("p", {}, link));
  if (result.status === "detailed") {
    const rows = result.limits.map((limit) => {
      const label = limit.name === "minProperties" ? "minimum" : "maximum";
      const previous =
        limit.previous === null ? "none" : String(limit.previous);
      const current = limit.current === null ? "none" : String(limit.current);
      return `${label} property count ${previous} -> ${current}.`;
    });
    children.push(
      el(
        "section",
        {},
        el("h4", {}, "Object input property count changes"),
        el("ul", {}, ...rows.map((row) => el("li", {}, row))),
      ),
    );
  } else {
    children.push(el("p", {}, fallbackText(result)));
  }
  return el("div", {}, ...children);
}

import {
  toolFingerprint,
  type JsonValue,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement } from "./picker-view.ts";

type Annotations = Record<string, JsonValue>;

function dataProperty(source: object, key: PropertyKey) {
  const property = Object.getOwnPropertyDescriptor(source, key);
  if (property && !Object.hasOwn(property, "value"))
    throw new TypeError("Tool evidence must not contain accessors");
  return property;
}

// Copy only data properties. Preserve array shape and extra keys so that
// toolFingerprint can still reject holes, symbols and other invalid JSON.
function snapshotJson(
  value: JsonValue,
  ancestors = new Set<object>(),
): JsonValue {
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) throw new TypeError("Cyclic tool evidence");

  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (!array && prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Tool evidence must contain plain objects");

  ancestors.add(value);
  const copy: JsonValue = array ? [] : Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const property = dataProperty(value, key);
    if (!property || (!array && !property.enumerable))
      throw new TypeError("Expected an enumerable JSON property");
    Object.defineProperty(copy, key, {
      ...property,
      value: snapshotJson(property.value, ancestors),
    });
  }
  ancestors.delete(value);
  return copy;
}

async function verifiedAnnotations(
  definition: ToolDefinition,
  notice: UpdateNotice,
  version: string,
): Promise<Annotations | null> {
  if (typeof definition !== "object" || Array.isArray(definition)) return null;
  const server = dataProperty(definition, "server");
  if (server && server.value !== notice.server) return null;

  const snapshot: ToolDefinition = {};
  for (const field of [
    "name",
    "description",
    "inputSchema",
    "outputSchema",
    "annotations",
  ] as const) {
    const value = dataProperty(definition, field)?.value;
    if (value !== undefined) snapshot[field] = snapshotJson(value);
  }

  const { name, annotations } = snapshot;
  if (
    name !== notice.name ||
    !annotations ||
    typeof annotations !== "object" ||
    Array.isArray(annotations)
  )
    return null;
  return (await toolFingerprint(snapshot)) === version ? annotations : null;
}

// Fingerprinted JSON ignores object key order and treats -0 and 0 alike.
function sameValue(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => sameValue(value, b[i]))
    );
  }
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  );
}

function quoted(text: string): string {
  return JSON.stringify(text).replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function display(value: JsonValue): string {
  if (Array.isArray(value)) return "(array contents omitted)";
  if (value !== null && typeof value === "object")
    return "(object contents omitted)";
  if (typeof value === "string") {
    return value.length > 80 ? "(long string omitted)" : quoted(value);
  }
  return JSON.stringify(value);
}

function changeRow(text: string): ViewElement {
  return el("li", {}, el("pre", {}, text));
}

function changeRows(before: Annotations, after: Annotations): ViewElement[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const rows: ViewElement[] = [];
  for (const key of [...keys].sort()) {
    const label = quoted(key);
    if (!Object.hasOwn(before, key)) {
      rows.push(changeRow(`Added ${label} with value ${display(after[key])}`));
    } else if (!Object.hasOwn(after, key)) {
      rows.push(
        changeRow(`Removed ${label} with value ${display(before[key])}`),
      );
    } else if (!sameValue(before[key], after[key])) {
      const from = display(before[key]);
      const to = display(after[key]);
      const detail = from === to ? from : `from ${from} to ${to}`;
      rows.push(changeRow(`Changed ${label} ${detail}`));
    }
  }
  return rows;
}

/** Supplement an existing warning with verified, server-specific annotation details. */
export async function toolAnnotationChangesSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  if (notice?.kind !== "tool") return null;

  const { name, server, previousVersion, currentVersion, changesUrl } = notice;
  const identity = server === null ? name : `${name} on server ${server}`;
  const details = [
    el("h3", {}, `Tool ${identity}`),
    el("p", {}, notice.text),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, previousVersion),
      ". Current version: ",
      el("code", {}, currentVersion),
      ".",
    ),
  ];
  if (changesUrl !== null) {
    const url = URL.parse(changesUrl);
    if (url?.protocol === "https:" && !url.username && !url.password) {
      details.push(
        el("p", {}, el("a", { href: changesUrl }, "Compare versions")),
      );
    }
  }

  const warning = el("section", {}, ...details);
  if (
    !before ||
    !after ||
    !server?.trim() ||
    !name.trim() ||
    previousVersion === currentVersion ||
    !notice.changedFields.includes("annotations")
  )
    return warning;

  const [prior, current] = await Promise.all([
    verifiedAnnotations(before, notice, previousVersion),
    verifiedAnnotations(after, notice, currentVersion),
  ]).catch(() => [null, null]);
  if (!prior || !current) return warning;

  const rows = changeRows(prior, current);
  if (!rows.length) return warning;
  return el(
    "section",
    {},
    ...details,
    el("h4", {}, "Annotation changes"),
    el("ul", {}, ...rows),
  );
}

import {
  toolFingerprint,
  type JsonValue,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const excerptLimit = 240;
const excerptContext = 60;

function dataProperty(source: object, key: PropertyKey) {
  const property = Object.getOwnPropertyDescriptor(source, key);
  if (property && !Object.hasOwn(property, "value"))
    throw new TypeError("Tool evidence must not contain accessors");
  return property;
}

function copyJson(value: unknown, ancestors = new Set<object>()): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (typeof value !== "object" || ancestors.has(value))
    throw new TypeError("Invalid tool evidence");
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (!array && prototype !== Object.prototype && prototype !== null)
    throw new TypeError("Invalid tool evidence");
  ancestors.add(value);
  const copy: JsonValue = array ? [] : Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError("Invalid tool evidence");
    const property = dataProperty(value, key);
    if (!property || (!array && !property.enumerable))
      throw new TypeError("Invalid tool evidence");
    Object.defineProperty(copy, key, {
      ...property,
      value: copyJson(property.value, ancestors),
    });
  }
  ancestors.delete(value);
  return copy;
}

async function verifiedDescription(
  definition: ToolDefinition,
  notice: UpdateNotice,
  version: string,
): Promise<string | undefined | null> {
  if (
    typeof definition !== "object" ||
    definition === null ||
    Array.isArray(definition)
  )
    return null;
  const server = dataProperty(definition, "server");
  if (!server || server.value !== notice.server) return null;
  const snapshot: ToolDefinition = {};
  for (const field of [
    "name",
    "description",
    "inputSchema",
    "outputSchema",
    "annotations",
  ] as const) {
    const property = dataProperty(definition, field);
    if (!property) continue;
    if (property.value !== undefined)
      snapshot[field] = copyJson(property.value);
  }
  if (snapshot.name !== notice.name) return null;
  if ((await toolFingerprint(snapshot)) !== version) return null;
  const description = snapshot.description;
  return description === undefined || typeof description === "string"
    ? description
    : null;
}

function difference(before: string, after: string) {
  const oldPoints = [...before];
  const newPoints = [...after];
  let start = 0;
  while (
    start < oldPoints.length &&
    start < newPoints.length &&
    oldPoints[start] === newPoints[start]
  )
    start += 1;
  let oldEnd = oldPoints.length;
  let newEnd = newPoints.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldPoints[oldEnd - 1] === newPoints[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  return { oldPoints, newPoints, start, oldEnd, newEnd };
}

function excerpt(points: string[], start: number, end: number): string {
  if (points.length <= excerptLimit) return points.join("");
  let from = Math.max(0, start - excerptContext);
  let to = Math.min(points.length, end + excerptContext);
  if (to - from > excerptLimit) to = from + excerptLimit;
  if (to - from < excerptLimit) from = Math.max(0, to - excerptLimit);
  return `${from > 0 ? "…" : ""}${points.slice(from, to).join("")}${to < points.length ? "…" : ""}`;
}

function quoted(value: string): string {
  return JSON.stringify(value).replace(
    /[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function fallback(notice: UpdateNotice): ViewElement {
  return el(
    "section",
    {},
    el("p", {}, notice.text),
    el("p", {}, "Description comparison unavailable."),
  );
}

/** Show changed description text only when both server-scoped definitions match the warning. */
export async function toolDescriptionTextChangesSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  if (notice?.kind !== "tool") return null;
  const details = el(
    "p",
    {},
    "Previous version: ",
    el("code", {}, notice.previousVersion),
    ". Current version: ",
    el("code", {}, notice.currentVersion),
    ".",
  );
  if (
    !before ||
    !after ||
    !notice.server ||
    !notice.name ||
    notice.previousVersion === notice.currentVersion ||
    !fingerprintPattern.test(notice.previousVersion) ||
    !fingerprintPattern.test(notice.currentVersion) ||
    !notice.changedFields.includes("description")
  )
    return el(
      "section",
      {},
      el("p", {}, notice.text),
      details,
      el("p", {}, "Description comparison unavailable."),
    );

  let oldDescription: string | undefined | null;
  let newDescription: string | undefined | null;
  try {
    [oldDescription, newDescription] = await Promise.all([
      verifiedDescription(before, notice, notice.previousVersion),
      verifiedDescription(after, notice, notice.currentVersion),
    ]);
  } catch {
    oldDescription = null;
    newDescription = null;
  }
  if (oldDescription === null || newDescription === null)
    return el(
      "section",
      {},
      el("p", {}, notice.text),
      details,
      el("p", {}, "Description comparison unavailable."),
    );

  const sections = [el("p", {}, notice.text), details];
  if (oldDescription === undefined || newDescription === undefined) {
    sections.push(
      el(
        "pre",
        {},
        `Old description: ${oldDescription === undefined ? "(missing)" : quoted(oldDescription)}\nNew description: ${newDescription === undefined ? "(missing)" : quoted(newDescription)}`,
      ),
    );
  } else {
    const change = difference(oldDescription, newDescription);
    sections.push(
      el(
        "pre",
        {},
        `Old description: ${quoted(excerpt(change.oldPoints, change.start, change.oldEnd))}\nNew description: ${quoted(excerpt(change.newPoints, change.start, change.newEnd))}`,
      ),
    );
  }
  return el("section", {}, ...sections);
}

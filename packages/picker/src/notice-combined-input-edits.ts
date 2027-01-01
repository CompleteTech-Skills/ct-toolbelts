import type { ToolDefinition } from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";
import { toolInputRangeChangesSection } from "./notice-input-range-changes.ts";
import { toolEnumChangesSection } from "./notice-tool-enum-changes.ts";

function safeChangesLink(urlString: string | null): ViewElement | null {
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

function isLinkRow(node: ViewNode): boolean {
  return (
    typeof node !== "string" &&
    node.tag === "p" &&
    node.children.length === 1 &&
    typeof node.children[0] !== "string" &&
    node.children[0].tag === "a"
  );
}

function record(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

// Compare JSON structurally so object key order alone does not create a warning.
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => sameJson(value, b[index]))
    );
  }
  const left = record(a);
  const right = record(b);
  if (left === null || right === null) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]),
    )
  );
}

// Only remove differences known to be displayed by the two detail sections.
// Everything else retains the warning, including equivalent but differently
// expressed bounds and reordered enum choices.
function hasUnshownChanges(
  before: ToolDefinition,
  after: ToolDefinition,
  notice: UpdateNotice,
): boolean {
  if (notice.changedFields.some((field) => field !== "inputSchema"))
    return true;
  for (const field of [
    "name",
    "description",
    "outputSchema",
    "annotations",
  ] as const) {
    if (!sameJson(before[field], after[field])) return true;
  }
  const prior = record(before.inputSchema);
  const current = record(after.inputSchema);
  if (prior === null || current === null) return true;
  const priorProperties = record(prior.properties);
  const currentProperties = record(current.properties);
  if (priorProperties === null || currentProperties === null) return true;
  const { properties: _priorProperties, ...priorRest } = prior;
  const { properties: _currentProperties, ...currentRest } = current;
  if (!sameJson(priorRest, currentRest)) return true;
  const names = new Set([
    ...Object.keys(priorProperties),
    ...Object.keys(currentProperties),
  ]);
  for (const name of names) {
    if (
      !Object.hasOwn(priorProperties, name) ||
      !Object.hasOwn(currentProperties, name)
    )
      return true;
    const left = record(priorProperties[name]);
    const right = record(currentProperties[name]);
    if (left === null || right === null) {
      if (!sameJson(priorProperties[name], currentProperties[name]))
        return true;
      continue;
    }
    const remainingLeft = { ...left };
    const remainingRight = { ...right };
    if (
      (left.type === "integer" || left.type === "number") &&
      left.type === right.type
    ) {
      for (const [inclusive, exclusive] of [
        ["minimum", "exclusiveMinimum"],
        ["maximum", "exclusiveMaximum"],
      ]) {
        // The simple numeric form always corresponds to the rendered endpoint.
        if (
          !Object.hasOwn(left, exclusive) &&
          !Object.hasOwn(right, exclusive) &&
          (!Object.hasOwn(left, inclusive) ||
            typeof left[inclusive] === "number") &&
          (!Object.hasOwn(right, inclusive) ||
            typeof right[inclusive] === "number")
        ) {
          delete remainingLeft[inclusive];
          delete remainingRight[inclusive];
        }
        if (
          !Object.hasOwn(left, inclusive) &&
          !Object.hasOwn(right, inclusive) &&
          (!Object.hasOwn(left, exclusive) ||
            typeof left[exclusive] === "number") &&
          (!Object.hasOwn(right, exclusive) ||
            typeof right[exclusive] === "number")
        ) {
          delete remainingLeft[exclusive];
          delete remainingRight[exclusive];
        }
      }
    }
    const leftEnum = left.enum;
    const rightEnum = right.enum;
    if (
      left.type === "string" &&
      right.type === "string" &&
      Object.keys(left).every((key) => key === "type" || key === "enum") &&
      Object.keys(right).every((key) => key === "type" || key === "enum") &&
      Array.isArray(leftEnum) &&
      Array.isArray(rightEnum) &&
      leftEnum.every((value) => typeof value === "string") &&
      rightEnum.every((value) => typeof value === "string") &&
      new Set(leftEnum).size === leftEnum.length &&
      new Set(rightEnum).size === rightEnum.length &&
      sameJson(
        leftEnum.filter((value) => rightEnum.includes(value)),
        rightEnum.filter((value) => leftEnum.includes(value)),
      )
    ) {
      delete remainingLeft.enum;
      delete remainingRight.enum;
    }
    if (!sameJson(remainingLeft, remainingRight)) return true;
  }
  return false;
}

function warningDetail(notice: UpdateNotice): string {
  const identity =
    notice.server === null || notice.server === undefined
      ? notice.name
      : `${notice.name} on server ${notice.server}`;
  const prefix = `${identity} changed from `;
  const separator = notice.text.startsWith(prefix)
    ? notice.text.indexOf(". ", prefix.length)
    : -1;
  const detail =
    separator !== -1 ? notice.text.slice(separator + 2) : notice.text;
  const fields = `Changed fields: ${notice.changedFields.join(", ")}.`;
  if (detail.trim().length > 0) {
    return notice.changedFields.length > 0 && !detail.includes(fields)
      ? `${detail} ${fields}`
      : detail;
  }
  return notice.changedFields.length > 0
    ? fields
    : "No comparison is available.";
}

/** Render one tool update with numeric range and string choice details together. */
export async function noticeCombinedInputEditsSection(
  notice: UpdateNotice,
  before: ToolDefinition,
  after: ToolDefinition,
): Promise<ViewElement | null> {
  const ranges = await toolInputRangeChangesSection(notice, before, after);
  const enums = await toolEnumChangesSection(notice, before, after);
  if (ranges === null || enums === null) return null;

  const identity =
    notice.server === null || notice.server === undefined
      ? notice.name
      : `${notice.name} on server ${notice.server}`;
  const details: ViewNode[] = [
    el("h3", {}, `tool: ${identity}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, notice.previousVersion),
      "; current version: ",
      el("code", {}, notice.currentVersion),
      ".",
    ),
  ];
  const link = safeChangesLink(notice.changesUrl);
  if (link !== null) details.push(el("p", {}, link));

  let warningAdded = false;
  if (ranges.tag === "section") {
    details.push(...ranges.children.filter((child) => !isLinkRow(child)));
    if (hasUnshownChanges(before, after, notice)) {
      details.push(el("p", {}, warningDetail(notice)));
      warningAdded = true;
    }
  } else {
    details.push(el("p", {}, warningDetail(notice)));
    warningAdded = true;
  }
  const enumDetails = enums.children.find(
    (child): child is ViewElement =>
      typeof child !== "string" && child.tag === "section",
  );
  if (enumDetails !== undefined) {
    details.push(enumDetails);
  } else if (!warningAdded) {
    details.push(el("p", {}, warningDetail(notice)));
  }
  return el("section", {}, ...details);
}

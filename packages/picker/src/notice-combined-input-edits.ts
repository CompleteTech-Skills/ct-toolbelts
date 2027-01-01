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

function hasNumericBound(value: unknown): boolean {
  const property = record(value);
  return (
    property !== null &&
    ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"].some((key) =>
      Object.hasOwn(property, key),
    )
  );
}

function hasUnsupportedNumericComparison(
  before: ToolDefinition,
  after: ToolDefinition,
): boolean {
  const priorSchema = record(before.inputSchema);
  const currentSchema = record(after.inputSchema);
  const priorProperties = record(priorSchema?.properties);
  const currentProperties = record(currentSchema?.properties);
  if (priorProperties === null || currentProperties === null) return false;

  return [
    ...new Set([
      ...Object.keys(priorProperties),
      ...Object.keys(currentProperties),
    ]),
  ].some((name) => {
    if (
      !Object.hasOwn(priorProperties, name) ||
      !Object.hasOwn(currentProperties, name)
    ) {
      const property = record(
        Object.hasOwn(priorProperties, name)
          ? priorProperties[name]
          : currentProperties[name],
      );
      return (
        property !== null &&
        (property.type === "number" || property.type === "integer") &&
        hasNumericBound(property)
      );
    }
    const prior = record(priorProperties[name]);
    const current = record(currentProperties[name]);
    if (prior === null || current === null || prior.type === current.type) {
      return false;
    }
    const priorNumeric = prior.type === "integer" || prior.type === "number";
    const currentNumeric =
      current.type === "integer" || current.type === "number";
    return (
      (priorNumeric || currentNumeric) &&
      (hasNumericBound(prior) || hasNumericBound(current))
    );
  });
}

function warningDetail(notice: UpdateNotice): string {
  const identity =
    notice.server === null || notice.server === undefined
      ? notice.name
      : `${notice.name} on server ${notice.server}`;
  const prefix = `${identity} changed from `;
  if (notice.text.startsWith(prefix)) {
    const separator = notice.text.indexOf(". ", prefix.length);
    if (separator !== -1) return notice.text.slice(separator + 2);
  }
  if (notice.text.trim().length > 0) return notice.text;
  return notice.changedFields.length > 0
    ? `Changed fields: ${notice.changedFields.join(", ")}.`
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
    if (hasUnsupportedNumericComparison(before, after)) {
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

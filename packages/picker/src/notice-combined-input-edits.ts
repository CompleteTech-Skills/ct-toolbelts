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

  if (ranges.tag === "section") {
    details.push(...ranges.children.filter((child) => !isLinkRow(child)));
  } else {
    details.push(notice.text);
  }
  details.push(...enums.children.slice(2).filter((child) => !isLinkRow(child)));
  return el("section", {}, ...details);
}

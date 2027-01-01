import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type PickerVisibleLabelProblem = {
  readonly rule: "label-in-name";
  readonly control: string;
  readonly source: "aria-label" | "aria-labelledby";
  readonly visibleText: string;
  readonly accessibleName: string;
};

function attribute(node: ViewElement, name: string): string | undefined {
  const value = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
  return value === true ? "" : value;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function foldCase(text: string): string {
  // As in filter-recovery-examples, fold each code point independently so
  // a suffix cannot change how the last letter of a label (e.g. Σ) folds.
  return text
    .normalize("NFD")
    .replace(/\p{Changes_When_Casefolded}/gu, (ch) => {
      if (/\p{Script=Cherokee}/u.test(ch)) return ch.toUpperCase();
      return ch.toLowerCase().toUpperCase().toLowerCase();
    })
    .normalize("NFC");
}

function isVisuallyHidden(node: ViewElement): boolean {
  if (attribute(node, "hidden") !== undefined) return true;
  if (
    node.tag.toLowerCase() === "input" &&
    attribute(node, "type")?.toLowerCase() === "hidden"
  ) {
    return true;
  }
  const style = attribute(node, "style") ?? "";
  return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?:;|$)/i.test(
    style,
  );
}

// A single-select uses the last explicit selection. Only a drop-down
// defaults to the first enabled option when there is no explicit selection.
function selectedOptionIndexes(select: ViewElement): Set<number> {
  const multiple = attribute(select, "multiple") !== undefined;
  const size = Number.parseInt(attribute(select, "size") ?? "", 10) || 1;
  const selected = new Set<number>();
  for (const [index, child] of select.children.entries()) {
    if (typeof child === "string" || child.tag.toLowerCase() !== "option")
      continue;
    if (attribute(child, "selected") !== undefined) {
      if (!multiple) selected.clear();
      selected.add(index);
    } else if (
      !multiple &&
      size <= 1 &&
      selected.size === 0 &&
      attribute(child, "disabled") === undefined
    ) {
      selected.add(index);
    }
  }
  return selected;
}

const textInputTypes = new Set(["", "text", "search", "email", "tel", "url"]);

function referencedText(
  node: ViewElement,
  tag: string,
  content: string,
  directReference = false,
): string {
  // aria-label wins on a directly referenced target. Embedded controls
  // contribute their value while their containing label is being collected.
  if (directReference) {
    const label = attribute(node, "aria-label")?.trim();
    if (label) return label;
  }
  // Embedded controls contribute their value before their own aria-label.
  if (tag === "select") return content;
  if (
    tag === "input" &&
    textInputTypes.has(attribute(node, "type")?.toLowerCase() ?? "")
  ) {
    return attribute(node, "value") ?? "";
  }
  // Honor aria-label even on self-references, without chaining aria-labelledby.
  const label = attribute(node, "aria-label")?.trim();
  if (label) return label;
  if (tag === "option") return attribute(node, "label")?.trim() || content;
  return content;
}

// Blocks, table cells, embedded controls and explicit breaks separate words.
const textBoundaries = new Set([
  "br",
  "hr",
  "div",
  "section",
  "p",
  "pre",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "form",
  "fieldset",
  "legend",
  "input",
  "select",
  "option",
]);

/**
 * Check WCAG 2.5.3 against explicit names in the static picker tree.
 * This covers text and ID references only. Screen reader behavior needs
 * separate verification.
 */
export function auditPickerVisibleLabels(
  view: PickerView,
): PickerVisibleLabelProblem[] {
  const controls: {
    node: ViewElement;
    control: string;
    visibleText: string;
  }[] = [];
  const alternativeById = new Map<string, string | undefined>();

  // Keep whitespace across inline element boundaries until the label is complete.
  function collect(
    nodes: readonly ViewNode[],
    path: string,
    ancestorExcluded: boolean,
    parent?: ViewElement,
  ): { visible: string; accessible: string } {
    const parentTag = parent?.tag.toLowerCase();
    const selection =
      parent && parentTag === "select"
        ? selectedOptionIndexes(parent)
        : undefined;
    let visible = "";
    let accessible = "";
    for (const [index, node] of nodes.entries()) {
      if (typeof node === "string") {
        if (selection) continue;
        visible += node;
        accessible += node;
        continue;
      }
      const tag = node.tag.toLowerCase();
      const id = attribute(node, "id");
      const location = `${path}[${index}]`;
      const visuallyHidden = isVisuallyHidden(node);
      const ariaHidden =
        attribute(node, "aria-hidden")?.trim().toLowerCase() === "true";
      const excluded = ancestorExcluded || visuallyHidden || ariaHidden;
      const content = collect(
        node.children,
        `${location}.children`,
        excluded,
        node,
      );
      const alternative = referencedText(node, tag, content.accessible);
      if (id) {
        const directAlternative = referencedText(
          node,
          tag,
          content.accessible,
          true,
        );
        alternativeById.set(
          id,
          excluded || alternativeById.has(id) ? undefined : directAlternative,
        );
      }
      // Unselected options can still be referenced independently by ID.
      if (visuallyHidden || (selection && !selection.has(index))) continue;
      const space = textBoundaries.has(tag) ? " " : "";
      // Only the picker's new-window cue is decorative. Keep visible units.
      const label =
        parentTag === "a" && tag === "span" && ariaHidden
          ? content.visible.replace(/^(\s*)↗(\s*)$/u, "$1$2")
          : content.visible;
      visible += space + label + space;
      if (excluded) continue;
      accessible += space + alternative + space;
      if (
        tag === "button" ||
        (tag === "a" && attribute(node, "href") !== undefined)
      ) {
        controls.push({
          node,
          control: id ? `${tag}#${id}` : `${tag} at ${location}`,
          visibleText: normalize(content.visible),
        });
      }
    }
    return { visible, accessible };
  }
  collect(view.body, "body", false);

  const problems: PickerVisibleLabelProblem[] = [];
  for (const { node, control, visibleText } of controls) {
    if (!visibleText) continue;
    const references = attribute(node, "aria-labelledby")?.trim();
    let accessibleName: string;
    if (references) {
      const ids = new Set(references.split(/\s+/));
      const parts = Array.from(ids, (id) => alternativeById.get(id));
      // Leave missing, ambiguous and hidden targets to the reference audit.
      if (parts.includes(undefined)) continue;
      accessibleName = normalize(parts.join(" "));
    } else {
      accessibleName = normalize(attribute(node, "aria-label") ?? "");
    }
    if (
      accessibleName &&
      !foldCase(accessibleName).includes(foldCase(visibleText))
    ) {
      problems.push({
        rule: "label-in-name",
        control,
        source: references ? "aria-labelledby" : "aria-label",
        visibleText,
        accessibleName,
      });
    }
  }
  return problems;
}

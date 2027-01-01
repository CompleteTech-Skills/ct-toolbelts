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

function isVisuallyHidden(node: ViewElement): boolean {
  if (attribute(node, "hidden") !== undefined) return true;
  const style = attribute(node, "style") ?? "";
  return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?:;|$)/i.test(
    style,
  );
}

// The picker's blocks, table cells and explicit breaks separate adjacent words.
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
  ): { visible: string; accessible: string } {
    let visible = "";
    let accessible = "";
    for (const [index, node] of nodes.entries()) {
      if (typeof node === "string") {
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
      const content = collect(node.children, `${location}.children`, excluded);

      // A labelled-by traversal honors aria-label, including on self-references,
      // but never follows a second aria-labelledby.
      const alternative =
        attribute(node, "aria-label")?.trim() || content.accessible;
      if (id) {
        alternativeById.set(
          id,
          excluded || alternativeById.has(id) ? undefined : alternative,
        );
      }
      if (visuallyHidden) continue;
      const space = textBoundaries.has(tag) ? " " : "";
      // Strip a standalone aria-hidden icon (such as ↗), preserving its spacing.
      const label = ariaHidden
        ? content.visible.replace(
            /^(\s*)\p{Other_Symbol}\uFE0F?(\s*)$/u,
            "$1$2",
          )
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
      !accessibleName.toLowerCase().includes(visibleText.toLowerCase())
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

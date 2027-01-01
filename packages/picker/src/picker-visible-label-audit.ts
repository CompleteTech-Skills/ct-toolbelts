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
  const textById = new Map<string, string | undefined>();

  // Keep whitespace across inline element boundaries until the label is complete.
  function collect(
    nodes: readonly ViewNode[],
    path: string,
    parentHidden: boolean,
  ): string {
    let text = "";
    for (const [index, node] of nodes.entries()) {
      if (typeof node === "string") {
        text += node;
        continue;
      }
      const tag = node.tag.toLowerCase();
      const id = attribute(node, "id");
      const location = `${path}[${index}]`;
      const hidden =
        parentHidden ||
        attribute(node, "hidden") !== undefined ||
        attribute(node, "aria-hidden")?.trim().toLowerCase() === "true";
      const content = collect(node.children, `${location}.children`, hidden);
      if (id) {
        textById.set(id, hidden || textById.has(id) ? undefined : content);
      }
      if (hidden) continue;
      text += tag === "br" ? " " : content;
      if (
        tag === "button" ||
        (tag === "a" && attribute(node, "href") !== undefined)
      ) {
        controls.push({
          node,
          control: id ? `${tag}#${id}` : `${tag} at ${location}`,
          visibleText: normalize(content),
        });
      }
    }
    return text;
  }
  collect(view.body, "body", false);

  const problems: PickerVisibleLabelProblem[] = [];
  for (const { node, control, visibleText } of controls) {
    if (!visibleText) continue;
    const references = attribute(node, "aria-labelledby")?.trim();
    let accessibleName: string;
    if (references) {
      const parts = references.split(/\s+/).map((id) => textById.get(id));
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

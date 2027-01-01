import type { ViewElement, ViewNode } from "./picker-view.ts";

export type PickerAccessibleNameCycleProblem = {
  rule: "unreachable-visible-caption";
  control: string;
  visibleText: string;
  accessibleName: string;
};

type LocatedElement = { node: ViewElement; path: string; hidden: boolean };

const controlTags = new Set(["a", "button", "input", "select"]);

function attribute(node: ViewElement, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function isHidden(node: ViewElement): boolean {
  if (Object.keys(node.attrs).some((key) => key.toLowerCase() === "hidden"))
    return true;
  const style = (attribute(node, "style") ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return (
    /(?:^|;)display:none(?:;|$)/.test(style) ||
    /(?:^|;)visibility:hidden(?:;|$)/.test(style)
  );
}

function collect(nodes: readonly ViewNode[]): LocatedElement[] {
  const elements: LocatedElement[] = [];
  const visit = (
    items: readonly ViewNode[],
    parentPath: string,
    hiddenAncestor: boolean,
  ): void => {
    let number = 0;
    for (const item of items) {
      if (typeof item === "string") continue;
      number += 1;
      const tag = item.tag.toLowerCase();
      const id = attribute(item, "id");
      const path = `${parentPath}/${tag}${id === undefined ? `[${number}]` : `#${id}`}`;
      const hidden = hiddenAncestor || isHidden(item);
      elements.push({ node: item, path, hidden });
      visit(item.children, path, hidden);
    }
  };
  visit(nodes, "view", false);
  return elements;
}

function normalize(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function tokens(value: string): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}

/** Audit visible captions against computed aria-labelledby names in a picker tree. */
export function pickerAccessibleNameCycleAudit(
  nodes: readonly ViewNode[],
): PickerAccessibleNameCycleProblem[] {
  const elements = collect(nodes);
  const byId = new Map<string, LocatedElement[]>();
  for (const element of elements) {
    const id = attribute(element.node, "id");
    if (id !== undefined) byId.set(id, [...(byId.get(id) ?? []), element]);
  }

  const textOf = (
    node: ViewElement,
    direct: boolean,
    active: ReadonlySet<ViewElement>,
  ): string => {
    const labelledBy = attribute(node, "aria-labelledby");
    if (labelledBy !== undefined && !active.has(node)) {
      const next = new Set(active);
      next.add(node);
      const parts = tokens(labelledBy).flatMap((id) => {
        const targets = byId.get(id) ?? [];
        return targets.length === 1
          ? [textOf(targets[0]!.node, true, next)]
          : [];
      });
      const combined = normalize(parts.join(" "));
      if (combined) return combined;
    }

    const label = attribute(node, "aria-label")?.trim();
    if (label) return label;
    return normalize(collectText(node.children, direct));
  };

  const collectText = (
    children: readonly ViewNode[],
    includeHidden: boolean,
    visibleCaption = false,
  ): string => {
    let text = "";
    for (const child of children) {
      if (typeof child === "string") {
        text += child;
      } else if (includeHidden || !isHidden(child)) {
        const ariaHidden =
          (attribute(child, "aria-hidden") ?? "").trim().toLowerCase() ===
          "true";
        if (includeHidden || visibleCaption || !ariaHidden)
          text += collectText(child.children, includeHidden, visibleCaption);
      }
    }
    return text;
  };

  const problems: PickerAccessibleNameCycleProblem[] = [];
  for (const element of elements) {
    const tag = element.node.tag.toLowerCase();
    if (!controlTags.has(tag) || element.hidden) continue;
    const labelledBy = attribute(element.node, "aria-labelledby");
    if (labelledBy === undefined) continue;
    const visibleText = normalize(
      collectText(element.node.children, false, true),
    );
    if (!visibleText) continue;
    const accessibleName = textOf(element.node, false, new Set());
    if (!accessibleName.toLowerCase().includes(visibleText.toLowerCase())) {
      const id = attribute(element.node, "id");
      problems.push({
        rule: "unreachable-visible-caption",
        control:
          id === undefined ? `${tag} at ${element.path}` : `${tag}#${id}`,
        visibleText,
        accessibleName,
      });
    }
  }
  return problems;
}

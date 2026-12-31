import type { ViewElement, ViewNode } from "./picker-view.ts";

export type PickerLabelInNameSource = "aria-labelledby" | "aria-label" | "text";

export type PickerLabelInNameControl = {
  location: string;
  tag: "a" | "button";
  visibleText: string;
  accessibleName: string;
  source: PickerLabelInNameSource;
};

export type PickerLabelInNameProblem = {
  rule: "label-in-name";
  location: string;
  tag: "a" | "button";
  visibleText: string;
  accessibleName: string;
  source: PickerLabelInNameSource;
  message: string;
};

export type PickerLabelInNameAudit = {
  controls: PickerLabelInNameControl[];
  problems: PickerLabelInNameProblem[];
};

type LocatedElement = {
  node: ViewElement;
  path: string;
  hiddenByAncestor: boolean;
};

function attribute(node: ViewElement, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function hasAttribute(node: ViewElement, name: string): boolean {
  return Object.keys(node.attrs).some((key) => key.toLowerCase() === name);
}

function isHidden(node: ViewElement): boolean {
  if (hasAttribute(node, "hidden")) {
    return true;
  }
  if ((attribute(node, "aria-hidden") ?? "").trim().toLowerCase() === "true") {
    return true;
  }
  const style = (attribute(node, "style") ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return (
    /(?:^|;)display:none(?:;|$)/.test(style) ||
    /(?:^|;)visibility:hidden(?:;|$)/.test(style)
  );
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function visibleText(nodes: readonly ViewNode[]): string {
  let text = "";
  for (const node of nodes) {
    if (typeof node === "string") {
      text += node;
    } else if (!isHidden(node)) {
      text +=
        node.tag.toLowerCase() === "br" ? " " : visibleText(node.children);
    }
  }
  return text;
}

function collect(nodes: readonly ViewNode[]): LocatedElement[] {
  const result: LocatedElement[] = [];
  const visit = (
    items: readonly ViewNode[],
    parentPath: string,
    hiddenByAncestor: boolean,
  ): void => {
    let elementNumber = 0;
    for (const item of items) {
      if (typeof item === "string") continue;
      elementNumber += 1;
      const tag = item.tag.toLowerCase();
      const id = attribute(item, "id");
      const path = `${parentPath}/${tag}${id === undefined ? `[${elementNumber}]` : `#${id}`}`;
      result.push({ node: item, path, hiddenByAncestor });
      visit(item.children, path, hiddenByAncestor || isHidden(item));
    }
  };
  visit(nodes, "view", false);
  return result;
}

function controlLocation(
  tag: "a" | "button",
  id: string | undefined,
  path: string,
): string {
  return id === undefined ? `${tag} at ${path}` : `${tag}#${id} at ${path}`;
}

function normalizedAriaLabel(node: ViewElement): string {
  return normalizeText(attribute(node, "aria-label") ?? "");
}

function resolveAccessibleName(
  node: ViewElement,
  visibleLabel: string,
  byId: ReadonlyMap<string, readonly LocatedElement[]>,
): { name: string; source: PickerLabelInNameSource } | null {
  const labelledBy = attribute(node, "aria-labelledby");
  if (labelledBy !== undefined) {
    const ids = labelledBy.trim().split(/\s+/).filter(Boolean);
    if (ids.length === 0 || new Set(ids).size !== ids.length) {
      return null;
    }
    const parts: string[] = [];
    for (const id of ids) {
      const matches = byId.get(id) ?? [];
      if (matches.length !== 1) {
        return null;
      }
      const target = matches[0]!;
      if (target.hiddenByAncestor || isHidden(target.node)) {
        return null;
      }
      // A reference can point to the control itself. Do not follow aria-labelledby again.
      const part =
        normalizedAriaLabel(target.node) ||
        normalizeText(visibleText(target.node.children));
      if (part === "") {
        return null;
      }
      parts.push(part);
    }
    return { name: parts.join(" "), source: "aria-labelledby" };
  }

  const ariaLabel = normalizedAriaLabel(node);
  if (ariaLabel !== "") {
    return { name: ariaLabel, source: "aria-label" };
  }

  return { name: visibleLabel, source: "text" };
}

/**
 * Audit visible button and link text against accessible names determinable from
 * supported ViewNode markup. This offline check does not replace browser or
 * assistive technology testing.
 */
export function pickerLabelInNameAudit(
  nodes: readonly ViewNode[],
): PickerLabelInNameAudit {
  const elements = collect(nodes);
  const byId = new Map<string, LocatedElement[]>();
  for (const element of elements) {
    const id = attribute(element.node, "id");
    if (id !== undefined) {
      byId.set(id, [...(byId.get(id) ?? []), element]);
    }
  }

  const controls: PickerLabelInNameControl[] = [];
  const problems: PickerLabelInNameProblem[] = [];

  for (const element of elements) {
    const tag = element.node.tag.toLowerCase();
    if (tag !== "button" && tag !== "a") continue;
    if (tag === "a" && attribute(element.node, "href") === undefined) continue;
    if (element.hiddenByAncestor || isHidden(element.node)) continue;

    const visibleLabel = normalizeText(visibleText(element.node.children));
    if (visibleLabel === "") continue;

    const resolved = resolveAccessibleName(element.node, visibleLabel, byId);
    if (resolved === null) continue;

    const location = controlLocation(
      tag,
      attribute(element.node, "id"),
      element.path,
    );
    const control: PickerLabelInNameControl = {
      location,
      tag,
      visibleText: visibleLabel,
      accessibleName: resolved.name,
      source: resolved.source,
    };
    controls.push(control);

    if (!resolved.name.toLowerCase().includes(visibleLabel.toLowerCase())) {
      problems.push({
        ...control,
        rule: "label-in-name",
        message: `${location} visible text "${visibleLabel}" is not included in its ${resolved.source} accessible name "${resolved.name}".`,
      });
    }
  }

  return { controls, problems };
}

/** Return only label-in-name mismatches for auditable button and link nodes. */
export function pickerLabelInNameProblems(
  nodes: readonly ViewNode[],
): PickerLabelInNameProblem[] {
  return pickerLabelInNameAudit(nodes).problems;
}

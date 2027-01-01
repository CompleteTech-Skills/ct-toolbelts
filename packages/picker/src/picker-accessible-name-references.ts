import type { ViewElement, ViewNode } from "./picker-view.ts";

export type PickerAccessibleNameReferenceProblem = {
  rule: "reference" | "name" | "unsupported";
  message: string;
};

export type PickerAccessibleNameReferenceName = {
  control: string;
  name: string;
};

type LocatedElement = {
  node: ViewElement;
  path: string;
  hiddenByAncestor: boolean;
};

const controlTags = new Set(["a", "button", "input", "select"]);

function attribute(node: ViewElement, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry && typeof entry[1] === "string" ? entry[1] : undefined;
}

function isHidden(node: ViewElement): boolean {
  if (Object.keys(node.attrs).some((key) => key.toLowerCase() === "hidden")) {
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

function visibleText(nodes: readonly ViewNode[]): string {
  let text = "";
  for (const node of nodes) {
    if (typeof node === "string") text += node;
    else if (!isHidden(node)) text += visibleText(node.children);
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

function controlLocation(node: ViewElement, path: string): string {
  const tag = node.tag.toLowerCase();
  const id = attribute(node, "id");
  return id === undefined ? `${tag} at ${path}` : `${tag}#${id}`;
}

function references(value: string): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}

/** Resolve labelled-by names on picker controls and report structural failures. */
export function pickerAccessibleNameReferenceAudit(
  nodes: readonly ViewNode[],
): {
  names: PickerAccessibleNameReferenceName[];
  problems: PickerAccessibleNameReferenceProblem[];
} {
  const elements = collect(nodes);
  const byId = new Map<string, LocatedElement[]>();
  for (const element of elements) {
    const id = attribute(element.node, "id");
    if (id !== undefined) byId.set(id, [...(byId.get(id) ?? []), element]);
  }

  const names: PickerAccessibleNameReferenceName[] = [];
  const problems: PickerAccessibleNameReferenceProblem[] = [];
  for (const element of elements) {
    const tag = element.node.tag.toLowerCase();
    if (!controlTags.has(tag)) continue;
    const labelledBy = attribute(element.node, "aria-labelledby");
    if (labelledBy === undefined) continue;

    const location = controlLocation(element.node, element.path);
    const ids = references(labelledBy);
    let valid = true;
    let nameEvaluable = true;
    if (ids.length === 0) {
      problems.push({
        rule: "unsupported",
        message: `${location} has an empty aria-labelledby attribute; this check needs one or more id references.`,
      });
      valid = false;
    }

    const labelParts: string[] = [];
    for (const id of ids) {
      const matches = byId.get(id) ?? [];
      if (matches.length === 0) {
        problems.push({
          rule: "reference",
          message: `${location} aria-labelledby refers to missing id "${id}".`,
        });
        valid = false;
        continue;
      }
      if (matches.length > 1) {
        problems.push({
          rule: "reference",
          message: `${location} aria-labelledby refers to ambiguous id "${id}" (${matches.length} matching nodes).`,
        });
        valid = false;
        continue;
      }
      const target = matches[0]!.node;
      if (matches[0]!.hiddenByAncestor || isHidden(target)) {
        problems.push({
          rule: "unsupported",
          message: `${location} aria-labelledby references hidden id "${id}"; hidden referenced text is not evaluated by this check.`,
        });
        valid = false;
        nameEvaluable = false;
        continue;
      }
      labelParts.push(visibleText(target.children));
    }

    const name = labelParts.join(" ").replace(/\s+/g, " ").trim();
    if (nameEvaluable && name === "") {
      problems.push({
        rule: "name",
        message: `${location} has an empty combined aria-labelledby name.`,
      });
      valid = false;
    }
    if (valid) names.push({ control: location, name });
  }
  return { names, problems };
}

/** Return only structural problems for picker controls named by ID references. */
export function pickerAccessibleNameReferenceProblems(
  nodes: readonly ViewNode[],
): PickerAccessibleNameReferenceProblem[] {
  return pickerAccessibleNameReferenceAudit(nodes).problems;
}

import type { PickerView, ViewElement, ViewNode } from "./picker-view.ts";

export type PickerFieldsetLegendAuditIssue = {
  view: string;
  controlGroup: string;
  reason: "missing-group-name" | "empty-group-name";
};

type NamedPickerView = { name: string; view: PickerView };

function attribute(node: ViewElement, name: string): string | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry !== undefined && typeof entry[1] === "string"
    ? entry[1]
    : undefined;
}

function textOf(nodes: readonly ViewNode[]): string {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("")
    .trim();
}

function collect(
  nodes: readonly ViewNode[],
  ancestors: readonly ViewElement[] = [],
  elements: ViewElement[] = [],
  paths = new Map<ViewElement, readonly ViewElement[]>(),
): {
  elements: ViewElement[];
  paths: Map<ViewElement, readonly ViewElement[]>;
} {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    elements.push(node);
    paths.set(node, ancestors);
    collect(node.children, [...ancestors, node], elements, paths);
  }
  return { elements, paths };
}

function fieldsetNameStatus(
  fieldset: ViewElement,
  elements: readonly ViewElement[],
): "named" | "empty" | "missing" {
  const ariaLabel = attribute(fieldset, "aria-label");
  if (ariaLabel !== undefined) return ariaLabel.trim() ? "named" : "empty";

  const labelledBy = attribute(fieldset, "aria-labelledby");
  if (labelledBy !== undefined) {
    const ids = new Set(labelledBy.trim().split(/\s+/).filter(Boolean));
    const labelText = elements
      .filter((node) => {
        const id = attribute(node, "id");
        return id !== undefined && ids.has(id);
      })
      .map((node) => textOf(node.children))
      .join("")
      .trim();
    return labelText ? "named" : "empty";
  }

  const firstLegend = fieldset.children.find(
    (child) =>
      typeof child !== "string" && child.tag.toLowerCase() === "legend",
  );
  if (firstLegend === undefined || typeof firstLegend === "string") {
    return "missing";
  }
  return textOf(firstLegend.children) ? "named" : "empty";
}

/**
 * Find repeated radio groups without a meaningful shared fieldset name.
 * This checks static PickerView text and references; it does not compute the
 * complete browser accessible name or certify behavior with a screen reader.
 */
export function auditPickerFieldsetLegends(
  views: readonly NamedPickerView[],
): PickerFieldsetLegendAuditIssue[] {
  const issues: PickerFieldsetLegendAuditIssue[] = [];

  for (const { name, view } of views) {
    const { elements, paths } = collect(view.body);
    const groups = new Map<
      ViewElement | undefined,
      Map<string, ViewElement[]>
    >();
    for (const node of elements) {
      if (
        node.tag.toLowerCase() !== "input" ||
        (attribute(node, "type") ?? "").toLowerCase() !== "radio"
      ) {
        continue;
      }
      const groupName = attribute(node, "name");
      if (groupName === undefined || groupName.trim() === "") continue;
      const ancestors = paths.get(node) ?? [];
      const form = [...ancestors]
        .reverse()
        .find((ancestor) => ancestor.tag.toLowerCase() === "form");
      const formGroups = groups.get(form) ?? new Map<string, ViewElement[]>();
      formGroups.set(groupName, [...(formGroups.get(groupName) ?? []), node]);
      groups.set(form, formGroups);
    }

    for (const formGroups of groups.values()) {
      for (const [groupName, controls] of formGroups) {
        if (controls.length < 2) continue;
        const fieldsetPaths = controls.map((control) =>
          (paths.get(control) ?? []).filter(
            (ancestor) => ancestor.tag.toLowerCase() === "fieldset",
          ),
        );
        const sharedFieldsets =
          fieldsetPaths[0]?.filter((fieldset) =>
            fieldsetPaths.every((path) => path.includes(fieldset)),
          ) ?? [];
        if (
          sharedFieldsets.some(
            (fieldset) => fieldsetNameStatus(fieldset, elements) === "named",
          )
        ) {
          continue;
        }
        const hasEmptyName = sharedFieldsets.some(
          (fieldset) => fieldsetNameStatus(fieldset, elements) === "empty",
        );
        issues.push({
          view: name,
          controlGroup: groupName,
          reason: hasEmptyName ? "empty-group-name" : "missing-group-name",
        });
      }
    }
  }

  return issues;
}

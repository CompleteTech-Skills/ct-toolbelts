import type { ViewElement, ViewNode } from "./picker-view.ts";

export type PickerLiveRegionBusyProblem = {
  region: string;
  busyAncestor: string;
};

function attribute(node: ViewElement, name: string): string | true | undefined {
  const entry = Object.entries(node.attrs).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry?.[1];
}

function isBusy(node: ViewElement): boolean {
  const value = attribute(node, "aria-busy");
  return (
    value === true ||
    (typeof value === "string" && value.trim().toLowerCase() === "true")
  );
}

function liveRole(node: ViewElement): string | undefined {
  const value = attribute(node, "role");
  if (typeof value !== "string") return undefined;
  const role = value.trim().toLowerCase();
  return role === "status" || role === "alert" ? role : undefined;
}

function describe(node: ViewElement, role?: string): string {
  const tag = node.tag.toLowerCase();
  const id = attribute(node, "id");
  return `${tag}${typeof id === "string" && id !== "" ? `#${id}` : ""}${role === undefined ? "" : ` [role="${role}"]`}`;
}

/** Find status and alert nodes that are in an active aria-busy subtree. */
export function pickerLiveRegionBusyAncestry(
  nodes: readonly ViewNode[],
): PickerLiveRegionBusyProblem[] {
  const problems: PickerLiveRegionBusyProblem[] = [];

  function visit(node: ViewNode, busyAncestors: readonly ViewElement[]): void {
    if (typeof node === "string") return;

    const busy = isBusy(node);
    const activeBusyAncestors = busy ? [...busyAncestors, node] : busyAncestors;
    const role = liveRole(node);
    if (role !== undefined) {
      for (const ancestor of activeBusyAncestors) {
        problems.push({
          region: describe(node, role),
          busyAncestor: `${describe(ancestor)} [aria-busy="true"]`,
        });
      }
    }

    for (const child of node.children) visit(child, activeBusyAncestors);
  }

  for (const node of nodes) visit(node, []);
  return problems;
}

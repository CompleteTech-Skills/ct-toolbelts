import { isAbsolute } from "node:path";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";
import { comparePinnedBeltScopes } from "../../core/src/pin-scope-comparison.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type PinTwoProject = { name: string; path: string };

export type PinTwoProjectInspectorInput = {
  pins: readonly SavedPin[];
  agent: PinAgent;
  leftProject: PinTwoProject;
  rightProject: PinTwoProject;
  inventory: readonly string[];
  selectedBelt: string;
};

function projectLabel(project: PinTwoProject): string {
  return `${project.name} (${project.path})`;
}

function reasonText(scopes: readonly { project: string | null }[]): string {
  const hasGlobal = scopes.some((scope) => scope.project === null);
  const hasProject = scopes.some((scope) => scope.project !== null);
  if (hasGlobal && hasProject) return "Every-session pin and project pin";
  if (hasGlobal) return "Every-session pin";
  return "Project pin";
}

function beltList(title: string, belts: readonly string[]): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, title),
    belts.length === 0
      ? el("p", {}, "None")
      : el("ul", {}, ...belts.map((belt) => el("li", {}, belt))),
  );
}

/** Build a read-only comparison from supplied pins and inventory. */
export function comparePinnedBeltScopesView(
  input: PinTwoProjectInspectorInput,
): PickerView {
  if (
    !input ||
    typeof input !== "object" ||
    !Array.isArray(input.pins) ||
    !Array.isArray(input.inventory) ||
    typeof input.selectedBelt !== "string" ||
    !input.leftProject ||
    !input.rightProject ||
    typeof input.leftProject.name !== "string" ||
    typeof input.rightProject.name !== "string" ||
    typeof input.leftProject.path !== "string" ||
    typeof input.rightProject.path !== "string" ||
    !isAbsolute(input.leftProject.path) ||
    !isAbsolute(input.rightProject.path)
  ) {
    throw new TypeError("Two-project pin comparison input is invalid");
  }
  if (input.inventory.some((belt) => typeof belt !== "string")) {
    throw new TypeError("Belt inventory is invalid");
  }

  const comparison = comparePinnedBeltScopes(
    input.pins,
    input.agent,
    input.leftProject.path,
    input.rightProject.path,
  );
  const known = new Set(input.inventory);
  const common = comparison.common.filter(({ belt }) => known.has(belt));
  const leftOnly = comparison.leftOnly.filter(({ belt }) => known.has(belt));
  const rightOnly = comparison.rightOnly.filter(({ belt }) => known.has(belt));
  const inspected = common.find(({ belt }) => belt === input.selectedBelt);
  const body: ViewNode[] = [
    el("p", {}, `Agent: ${input.agent}`),
    el("p", {}, `Left: ${projectLabel(input.leftProject)}`),
    el("p", {}, `Right: ${projectLabel(input.rightProject)}`),
    actionForm(
      "pin-two-project-swap",
      {
        leftName: input.rightProject.name,
        leftPath: input.rightProject.path,
        rightName: input.leftProject.name,
        rightPath: input.leftProject.path,
        selectedBelt: input.selectedBelt,
      },
      el("button", { type: "submit" }, "Swap projects"),
    ),
    beltList(
      "Common belts",
      common.map(({ belt }) => belt),
    ),
    beltList(
      "Left only",
      leftOnly.map(({ belt }) => belt),
    ),
    beltList(
      "Right only",
      rightOnly.map(({ belt }) => belt),
    ),
    el("h2", {}, `Inspecting belt: ${input.selectedBelt}`),
  ];

  if (inspected === undefined) {
    body.push(
      el("p", {}, "This belt is not common in the supplied inventory."),
    );
  } else {
    body.push(
      el(
        "p",
        {},
        `${projectLabel(input.leftProject)}: ${reasonText(inspected.leftScopes)}`,
      ),
      el(
        "p",
        {},
        `${projectLabel(input.rightProject)}: ${reasonText(inspected.rightScopes)}`,
      ),
    );
  }
  return {
    title: "Compare pinned belts across projects",
    body,
    announcement: null,
  };
}

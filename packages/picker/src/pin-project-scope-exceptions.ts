import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";
import {
  previewPinEffectiveScope,
  type PinEffectiveScope,
} from "./pin-effective-scope.ts";
import { createPinProjectDirectory } from "./pin-project-directory.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type PinProjectScopeExceptionsInput = {
  pins: readonly SavedPin[];
  agent: PinAgent;
  belt: string;
};

export type PinProjectScopeException = {
  project: string;
  remainsPinned: boolean;
  remainingScopes: PinEffectiveScope["remainingScopes"];
  currentBelts: string[];
  nextSessionBelts: string[];
};

export type PinProjectScopeExceptionsPreview = {
  agent: PinAgent;
  belt: string;
  hasEverySessionPin: boolean;
  keptProjects: PinProjectScopeException[];
  droppedProjects: PinProjectScopeException[];
  everySessionNextSessionBelts: string[];
  effectElsewhere: string;
  unaffectedAgents: SavedPin[];
  view: PickerView;
};

function buildEffectElsewhere(
  agent: PinAgent,
  belt: string,
  hasEverySessionPin: boolean,
  keptCount: number,
  droppedCount: number,
): string {
  if (!hasEverySessionPin) {
    return `No every-session pin for ${belt} in ${agent} is present in the supplied rows. Projectless sessions and unlisted projects are unchanged.`;
  }
  const keptSummary =
    keptCount === 0
      ? "No explicit project pins keep it."
      : `${keptCount} explicit project pin${keptCount === 1 ? " keeps" : "s keep"} it.`;
  const droppedSummary =
    droppedCount === 0
      ? ""
      : ` ${droppedCount} other listed project${droppedCount === 1 ? " loses" : "s lose"} it.`;
  return `${keptSummary}${droppedSummary} Projectless sessions and any project without an explicit project pin for ${belt} in ${agent} will no longer have it pinned. Pins for other agents are unchanged.`;
}

function buildReadOnlyView(
  preview: Omit<PinProjectScopeExceptionsPreview, "view">,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Read-only preview for removing the every-session pin for ${preview.belt} (${preview.agent}). No pin has been removed.`,
    ),
    el("h2", {}, "Projects that keep this belt"),
  ];

  if (preview.keptProjects.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No explicit project pins keep this belt for the selected agent.",
      ),
    );
  } else {
    body.push(
      el(
        "ul",
        {},
        ...preview.keptProjects.map((entry) =>
          el("li", {}, el("code", {}, entry.project)),
        ),
      ),
    );
  }

  if (preview.droppedProjects.length > 0) {
    body.push(el("h2", {}, "Other listed projects without this belt"));
    body.push(
      el(
        "ul",
        {},
        ...preview.droppedProjects.map((entry) =>
          el("li", {}, el("code", {}, entry.project)),
        ),
      ),
    );
  }

  body.push(el("h2", {}, "Effect elsewhere"));
  body.push(el("p", {}, preview.effectElsewhere));

  return {
    title: "Project pin exceptions preview",
    body,
    announcement: "Read-only preview. No pin has been removed.",
  };
}

/**
 * Preview which explicit project pins would still apply for the selected agent
 * if an every-session pin were removed. Operates only on supplied SavedPin rows
 * and returns a read-only preview with no removal action.
 */
export async function previewPinProjectScopeExceptions(
  input: PinProjectScopeExceptionsInput,
): Promise<PinProjectScopeExceptionsPreview> {
  const snapshot: SavedPin[] = input.pins.map((pin) => ({ ...pin }));
  const directory = createPinProjectDirectory(snapshot, input.agent);
  const hasEverySessionPin = directory.everySession.some(
    (entry) => entry.agent === input.agent && entry.belts.includes(input.belt),
  );
  const removing: SavedPin = {
    belt: input.belt,
    agent: input.agent,
    project: null,
  };

  const keptProjects: PinProjectScopeException[] = [];
  const droppedProjects: PinProjectScopeException[] = [];

  for (const group of directory.projects) {
    if (group.scope.kind !== "project") continue;
    const project = group.scope.project;
    const effective = await previewPinEffectiveScope({
      pins: snapshot,
      agent: input.agent,
      project,
      removing,
    });
    const beltScope = effective.belts.find((item) => item.belt === input.belt);
    const remainsPinned = effective.nextSessionBelts.includes(input.belt);
    const entry: PinProjectScopeException = {
      project,
      remainsPinned,
      remainingScopes: beltScope ? beltScope.remainingScopes : [],
      currentBelts: effective.currentBelts,
      nextSessionBelts: effective.nextSessionBelts,
    };
    if (remainsPinned) {
      keptProjects.push(entry);
    } else {
      droppedProjects.push(entry);
    }
  }

  const everySessionPreview = await previewPinEffectiveScope({
    pins: snapshot,
    agent: input.agent,
    project: null,
    removing,
  });

  const effectElsewhere = buildEffectElsewhere(
    input.agent,
    input.belt,
    hasEverySessionPin,
    keptProjects.length,
    droppedProjects.length,
  );

  const partial: Omit<PinProjectScopeExceptionsPreview, "view"> = {
    agent: input.agent,
    belt: input.belt,
    hasEverySessionPin,
    keptProjects,
    droppedProjects,
    everySessionNextSessionBelts: everySessionPreview.nextSessionBelts,
    effectElsewhere,
    unaffectedAgents: everySessionPreview.unaffectedAgents,
  };

  return {
    ...partial,
    view: buildReadOnlyView(partial),
  };
}

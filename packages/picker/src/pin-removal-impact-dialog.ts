import { resolve } from "node:path";
import type { PinAgent, PinStore, SavedPin } from "../../core/src/pin-store.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type PickerView,
} from "./picker-view.ts";
import { previewPinRemovalProjectImpact } from "./pin-removal-project-impact.ts";
import type { PinCoverageProject } from "./pin-coverage-project-intersection.ts";

export type PinRemovalImpactDialogInput = {
  store: Pick<PinStore, "list">;
  belt: string;
  agents: readonly PinAgent[];
  projects: readonly PinCoverageProject[];
  removals: readonly SavedPin[];
  originPin: SavedPin;
  onRemove(selection: SavedPin): Promise<void>;
  onCancel(
    origin: SavedPin,
  ): Promise<{ title: string; main: string; announcement: string | null }>;
};

export type PinRemovalImpactDialog = {
  page(): Promise<string>;
  revision: string;
  actions: Readonly<
    Record<
      string,
      (
        values: Readonly<Record<string, readonly string[]>>,
      ) => Promise<{ title: string; main: string; announcement: string | null }>
    >
  >;
};

function pinKey(pin: SavedPin): string {
  return JSON.stringify([
    pin.belt,
    pin.agent,
    pin.project === null ? null : resolve(pin.project),
  ]);
}

function signature(pins: readonly SavedPin[]): string {
  return JSON.stringify(pins.map(pinKey).sort());
}

function one(
  values: Readonly<Record<string, readonly string[]>>,
  key: string,
): string | undefined {
  const entries = values[key];
  return Array.isArray(entries) && entries.length === 1
    ? entries[0]
    : undefined;
}

function view(
  input: PinRemovalImpactDialogInput,
  revision: string,
  currentPins: readonly SavedPin[],
  impact: Awaited<ReturnType<typeof previewPinRemovalProjectImpact>>,
  message: string | null = null,
): PickerView {
  const body = [
    el(
      "p",
      {},
      `Review the impact of removing ${input.belt} before submitting the removal.`,
    ),
  ];
  if (message !== null)
    body.push(el("p", { class: "error", role: "alert" }, message));
  body.push(el("p", {}, `Preview revision: ${revision}`));
  for (const agentImpact of impact.agents) {
    body.push(el("h2", {}, agentImpact.agent));
    for (const project of agentImpact.projects) {
      const sources = [
        project.afterSource === "every-session" ||
        project.afterSource === "every-session-and-project-pins"
          ? "every-session pin"
          : null,
        project.afterProjectPin ? `project pin for ${project.path}` : null,
      ].filter((source) => source !== null);
      const outcome = project.after
        ? `Still applies from ${sources.join(" and ")}`
        : "Loses effective coverage";
      body.push(el("p", {}, `${project.name} — ${outcome}`));
    }
  }
  for (const step of impact.removalPreview.steps) {
    const label =
      step.selection.project === null ? "every-session pin" : "project pin";
    body.push(
      el(
        "p",
        {},
        step.removed
          ? `Proposed ${label}: ${step.selection.agent} (${step.selection.project ?? "every session"})`
          : `Already removed: ${label} for ${step.selection.agent} (${step.selection.project ?? "every session"})`,
      ),
    );
  }
  const originExists = currentPins.some(
    (pin) => pinKey(pin) === pinKey(input.originPin),
  );
  if (originExists) {
    body.push(
      actionForm(
        "pin-removal-confirm",
        { revision },
        el("button", { type: "submit" }, "Submit removal"),
      ),
    );
  } else {
    body.push(
      el("p", {}, "This pin is already removed; no removal is available."),
    );
  }
  body.push(
    actionForm(
      "pin-removal-cancel",
      {},
      el("button", { type: "submit" }, "Cancel and return to pin"),
    ),
  );
  return { title: "Review pin removal impact", body, announcement: message };
}

/** Review effective pin coverage in memory before a caller submits a removal. */
export async function createPinRemovalImpactDialog(
  input: PinRemovalImpactDialogInput,
): Promise<PinRemovalImpactDialog> {
  const initialPins = await input.store.list();
  const normalizedInput: PinRemovalImpactDialogInput = {
    ...input,
    agents: [...input.agents],
    projects: input.projects.map((project) => ({
      ...project,
      path: resolve(project.path),
    })),
    removals: input.removals.map((pin) => ({
      ...pin,
      project: pin.project === null ? null : resolve(pin.project),
    })),
    originPin: {
      ...input.originPin,
      project:
        input.originPin.project === null
          ? null
          : resolve(input.originPin.project),
    },
  };
  let currentPins = initialPins;
  let revision = signature(currentPins);
  let impact = await previewPinRemovalProjectImpact({
    ...normalizedInput,
    removals: normalizedInput.removals,
  });

  async function refresh(message: string | null = null) {
    return renderUpdate(
      view(normalizedInput, revision, currentPins, impact, message),
    );
  }

  return {
    get revision() {
      return revision;
    },
    page: async () =>
      renderPage(view(normalizedInput, revision, currentPins, impact)),
    actions: {
      "pin-removal-cancel": async () =>
        normalizedInput.onCancel(normalizedInput.originPin),
      "pin-removal-confirm": async (values) => {
        let latest: SavedPin[];
        try {
          latest = await normalizedInput.store.list();
        } catch {
          return refresh(
            "Could not read saved pins; no removal was submitted. Reopen the preview to continue.",
          );
        }
        const latestRevision = signature(latest);
        if (
          one(values, "revision") !== revision ||
          latestRevision !== revision
        ) {
          currentPins = latest;
          revision = latestRevision;
          impact = await previewPinRemovalProjectImpact({
            ...normalizedInput,
            removals: normalizedInput.removals,
          });
          return refresh(
            "The pin set changed. Here is the revised impact; review it before submitting again.",
          );
        }
        const selection = normalizedInput.originPin;
        if (!currentPins.some((pin) => pinKey(pin) === pinKey(selection))) {
          return refresh(
            "That pin was already removed. The revised impact is shown; no removal was submitted.",
          );
        }
        await normalizedInput.onRemove({ ...selection });
        return {
          title: "Review pin removal impact",
          main: "Removal submitted.",
          announcement: "Removal submitted.",
        };
      },
    },
  };
}

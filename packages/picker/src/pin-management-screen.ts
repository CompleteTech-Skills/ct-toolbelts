import { isAbsolute, resolve } from "node:path";
import type { PinAgent, PinStore, SavedPin } from "../../core/src/pin-store.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  PICKER_SCRIPT,
  PICKER_STYLE,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  explainPinRemovalAfter,
  explainPinRemovalPreview,
} from "./pin-screen-overlap.ts";

const agents: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

export type PinManagementContext = {
  belt: string;
  madeIn: PinAgent;
  project: string | null;
};

function one(values: ActionValues, key: string): string | undefined {
  const entries = values[key];
  return Array.isArray(entries) && entries.length === 1
    ? entries[0]
    : undefined;
}

function pinKey(pin: SavedPin): string {
  return JSON.stringify([pin.belt, pin.agent, pin.project]);
}

function sameProject(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  if (process.platform === "win32") {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function pinScopeLabel(pin: SavedPin, currentProject: string | null): string {
  if (pin.project === null) return "every session";
  if (currentProject !== null && sameProject(pin.project, currentProject)) {
    return `this project (${pin.project})`;
  }
  return `other project (${pin.project})`;
}

function pinButtonScopeLabel(
  pin: SavedPin,
  currentProject: string | null,
): string {
  if (pin.project === null) return "every session";
  if (currentProject !== null && sameProject(pin.project, currentProject)) {
    return "this project";
  }
  return `other project: ${pin.project}`;
}

function pinLabel(pin: SavedPin, currentProject: string | null): string {
  return `${pin.belt} — ${pin.agent} — ${pinScopeLabel(pin, currentProject)}`;
}

const PINS_UNAVAILABLE_MESSAGE =
  "Saved pins are unavailable right now. This does not mean there are no pins. Reopen the screen to read the current list.";

function pinView(
  context: PinManagementContext,
  pins: readonly SavedPin[] | null,
  message: string | null = null,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Choose where to pin ${context.belt} and which agents may use it.`,
    ),
  ];
  if (message !== null) body.push(el("p", { class: "error" }, message));

  const controls: ViewNode[] = [
    el("p", {}, `Originating agent: ${context.madeIn}`),
    el(
      "fieldset",
      {},
      el("legend", {}, "Scope"),
      ...(context.project === null
        ? [
            el(
              "p",
              {},
              "Project scope is unavailable. Choose every session, or cancel.",
            ),
            el(
              "label",
              {},
              el("input", {
                type: "radio",
                name: "scope",
                value: "project",
                disabled: true,
              }),
              " This project (unavailable)",
            ),
          ]
        : [
            el(
              "label",
              {},
              el("input", {
                type: "radio",
                name: "scope",
                value: "project",
                checked: true,
              }),
              ` This project (${context.project})`,
            ),
          ]),
      el(
        "label",
        {},
        el("input", {
          type: "radio",
          name: "scope",
          value: "every-session",
          ...(context.project === null ? { checked: true } : {}),
        }),
        " Every session",
      ),
    ),
    el(
      "fieldset",
      {},
      el("legend", {}, "Agents"),
      ...agents.map((agent) =>
        el(
          "label",
          {},
          el("input", {
            type: "checkbox",
            name: "alsoIn",
            value: agent,
            ...(agent === context.madeIn
              ? { checked: true, disabled: true }
              : {}),
          }),
          ` ${agent}${agent === context.madeIn ? " (originating agent)" : ""}`,
        ),
      ),
    ),
    el("button", { type: "submit" }, "Save pin"),
  ];
  body.push(actionForm("pin-save", {}, ...controls));

  body.push(el("h2", {}, "Existing pins"));
  if (pins === null) {
    body.push(
      el("p", { class: "error", role: "alert" }, PINS_UNAVAILABLE_MESSAGE),
    );
  } else if (pins.length === 0) {
    body.push(el("p", {}, "No pins saved."));
  } else {
    for (const pin of pins) {
      const label = pinLabel(pin, context.project);
      const preview = explainPinRemovalPreview(pins, pin, context);
      body.push(
        actionForm(
          "pin-remove",
          { pin: pinKey(pin) },
          el("span", {}, label),
          el("span", { class: "pin-overlap" }, ` (${preview.summary})`),
          el(
            "button",
            { type: "submit", "aria-label": `Unpin ${label}` },
            `Unpin ${pin.belt} for ${pin.agent} (${pinButtonScopeLabel(pin, context.project)})`,
          ),
        ),
      );
    }
  }
  body.push(
    actionForm("pin-cancel", {}, el("button", { type: "submit" }, "Cancel")),
  );
  const announcement =
    pins === null
      ? message === null
        ? PINS_UNAVAILABLE_MESSAGE
        : `${message} ${PINS_UNAVAILABLE_MESSAGE}`
      : message;
  return { title: "Manage pinned belts", body, announcement };
}

export function createPinManagementScreen(
  store: PinStore,
  context: PinManagementContext,
): PickerHandlers {
  if (!context || typeof context !== "object") {
    throw new TypeError("Pin management context is invalid");
  }
  const { belt, madeIn, project } = context;
  if (
    typeof belt !== "string" ||
    !agents.includes(madeIn) ||
    (project !== null &&
      (typeof project !== "string" ||
        project.includes("\0") ||
        !isAbsolute(project)))
  ) {
    throw new TypeError("Pin management context is invalid");
  }
  const boundContext: Readonly<PinManagementContext> = Object.freeze({
    belt,
    madeIn,
    project: project === null ? null : resolve(project),
  });

  async function view(message: string | null = null): Promise<PickerView> {
    let pins: readonly SavedPin[] | null;
    try {
      pins = await store.list();
    } catch {
      pins = null;
    }
    return pinView(boundContext, pins, message);
  }

  async function update(message: string | null = null) {
    return renderUpdate(await view(message));
  }

  return {
    page: async () => renderPage(await view()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      "pin-save": async (values) => {
        const scope = one(values, "scope");
        if (scope !== "project" && scope !== "every-session") {
          return update("Choose a pin scope.");
        }
        if (scope === "project" && boundContext.project === null) {
          return update("Project scope is unavailable; no pin was saved.");
        }
        const selected = values.alsoIn ?? [];
        if (
          !Array.isArray(selected) ||
          selected.some((agent) => !agents.includes(agent as PinAgent))
        ) {
          return update("The selected agents were invalid; no pin was saved.");
        }
        await store.pin({
          belt: boundContext.belt,
          project: scope === "project" ? boundContext.project : null,
          madeIn: boundContext.madeIn,
          alsoIn: selected as PinAgent[],
        });
        return update("Pin saved.");
      },
      "pin-remove": async (values) => {
        const submitted = one(values, "pin");
        if (submitted === undefined)
          return update("Choose one existing pin to remove.");
        let parsed: unknown;
        try {
          parsed = JSON.parse(submitted);
        } catch {
          return update("That pin is no longer available.");
        }
        let current: SavedPin[];
        try {
          current = await store.list();
        } catch {
          return renderUpdate(
            pinView(
              boundContext,
              null,
              "Could not read saved pins; no pin was removed.",
            ),
          );
        }
        const target = current.find((pin) => pinKey(pin) === submitted);
        if (!Array.isArray(parsed) || !target) {
          return update("That pin is no longer available.");
        }
        await store.unpin(target);
        let refreshed: SavedPin[] | null;
        try {
          refreshed = await store.list();
        } catch {
          refreshed = null;
        }
        const overlap = explainPinRemovalAfter(refreshed, target, boundContext);
        return renderUpdate(
          pinView(
            boundContext,
            refreshed,
            `Unpinned ${pinLabel(target, boundContext.project)}. ${overlap.summary}`,
          ),
        );
      },
      "pin-cancel": async () => ({
        title: "Manage pinned belts",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}

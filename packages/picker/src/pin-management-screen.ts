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
  listing: string | null = null,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Choose where to pin ${context.belt} and which agents may use it.`,
    ),
  ];
  if (message !== null) body.push(el("p", { class: "error" }, message));
  if (listing !== null) body.push(el("p", {}, listing));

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
      body.push(
        actionForm(
          "pin-remove",
          { pin: pinKey(pin) },
          el("span", {}, label),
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
  const status = pins === null ? PINS_UNAVAILABLE_MESSAGE : listing;
  const announcement = [message, status].filter(Boolean).join(" ") || null;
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

  async function readPins() {
    try {
      return await store.list();
    } catch {
      return null;
    }
  }

  async function update(message: string) {
    return renderUpdate(pinView(boundContext, await readPins(), message));
  }

  async function unconfirmed(
    action: "pin" | "unpin",
    target: SavedPin,
    alsoIn: readonly PinAgent[] = [],
  ) {
    const requested = [...new Set([target.agent, ...alsoIn])];
    const names = new Intl.ListFormat("en");
    const scope = pinButtonScopeLabel(target, boundContext.project);
    const message = `Could not confirm the request to ${action} ${target.belt} for ${names.format(requested)} (${scope}).`;
    const pins = await readPins();
    if (pins === null)
      return renderUpdate(pinView(boundContext, null, message));

    const listed: PinAgent[] = [];
    const missing: PinAgent[] = [];
    for (const agent of requested) {
      const present = pins.some(
        (pin) =>
          pin.belt === target.belt &&
          pin.agent === agent &&
          sameProject(pin.project, target.project),
      );
      (present ? listed : missing).push(agent);
    }
    const details: string[] = [];
    if (listed.length)
      details.push(`includes this pin for ${names.format(listed)}`);
    if (missing.length)
      details.push(`has no matching pin for ${names.format(missing)}`);
    const listing = `The latest list ${details.join(" and ")}.`;
    return renderUpdate(pinView(boundContext, pins, message, listing));
  }

  return {
    page: async () => renderPage(pinView(boundContext, await readPins())),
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
        const project = scope === "project" ? boundContext.project : null;
        const alsoIn = [...selected] as PinAgent[];
        try {
          await store.pin({ belt, project, madeIn, alsoIn });
        } catch {
          return unconfirmed("pin", { belt, project, agent: madeIn }, alsoIn);
        }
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
        const current = await readPins();
        if (current === null) {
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
        let confirmed: boolean;
        try {
          confirmed = await store.unpin(target);
        } catch {
          confirmed = false;
        }
        if (!confirmed) return unconfirmed("unpin", target);
        return update(`Unpinned ${pinLabel(target, boundContext.project)}.`);
      },
      "pin-cancel": async () => ({
        title: "Manage pinned belts",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}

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

function pinLabel(pin: SavedPin): string {
  return `${pin.belt} — ${pin.agent} — ${pin.project === null ? "every session" : `this project (${pin.project})`}`;
}

function pinView(
  context: PinManagementContext,
  pins: readonly SavedPin[],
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
  if (pins.length === 0) {
    body.push(el("p", {}, "No pins saved."));
  } else {
    for (const pin of pins) {
      body.push(
        actionForm(
          "pin-remove",
          { pin: pinKey(pin) },
          el("span", {}, pinLabel(pin)),
          el(
            "button",
            { type: "submit", "aria-label": `Unpin ${pinLabel(pin)}` },
            `Unpin ${pin.belt} for ${pin.agent} (${pin.project === null ? "every session" : "this project"})`,
          ),
        ),
      );
    }
  }
  body.push(
    actionForm("pin-cancel", {}, el("button", { type: "submit" }, "Cancel")),
  );
  return { title: "Manage pinned belts", body, announcement: message };
}

export function createPinManagementScreen(
  store: PinStore,
  context: PinManagementContext,
): PickerHandlers {
  if (
    !context ||
    typeof context !== "object" ||
    typeof context.belt !== "string"
  ) {
    throw new TypeError("Pin management context is invalid");
  }

  async function view(message: string | null = null): Promise<PickerView> {
    return pinView(context, await store.list(), message);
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
        if (scope === "project" && context.project === null) {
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
          belt: context.belt,
          project: scope === "project" ? context.project : null,
          madeIn: context.madeIn,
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
        const current = await store.list();
        const target = current.find((pin) => pinKey(pin) === submitted);
        if (!Array.isArray(parsed) || !target) {
          return update("That pin is no longer available.");
        }
        await store.unpin(target);
        return update(`Unpinned ${pinLabel(target)}.`);
      },
      "pin-cancel": async () => ({
        title: "Manage pinned belts",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}

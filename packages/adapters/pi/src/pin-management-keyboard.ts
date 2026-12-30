import { isAbsolute, resolve } from "node:path";
import type { PinAgent, SavedPin } from "../../../core/src/pin-store.ts";
import { previewPinEffectiveScope } from "../../../picker/src/pin-effective-scope.ts";
import type { PinManagementContext } from "../../../picker/src/pin-management-screen.ts";
import {
  createScreen,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

const AGENTS: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

export type PinManagementKeyboardIntent =
  | { type: "pin"; belt: string; agent: PinAgent; project: string | null }
  | { type: "unpin"; pin: SavedPin };

export type PinManagementKeyboard = {
  render(width: number): string[];
  handleInput(data: string): void;
};

function pinId(pin: SavedPin): string {
  return JSON.stringify([pin.belt, pin.agent, pin.project]);
}

function copyPin(pin: SavedPin): SavedPin {
  return { belt: pin.belt, agent: pin.agent, project: pin.project };
}

function projectLabel(project: string | null): string {
  return project === null ? "every session" : `project ${project}`;
}

export async function createPinManagementKeyboardScreen(
  context: PinManagementContext,
  pins: readonly SavedPin[],
  emit: (intent: PinManagementKeyboardIntent) => void,
  onClose: () => void = () => {},
): Promise<PinManagementKeyboard> {
  if (
    typeof context?.belt !== "string" ||
    !AGENTS.includes(context.madeIn) ||
    (context.project !== null &&
      (typeof context.project !== "string" ||
        context.project.includes("\0") ||
        !isAbsolute(context.project)))
  ) {
    throw new TypeError("Pin management context is invalid");
  }
  const boundContext: Readonly<PinManagementContext> = Object.freeze({
    belt: context.belt,
    madeIn: context.madeIn,
    project: context.project === null ? null : resolve(context.project),
  });
  const records = pins.map(copyPin);
  const previews = new Map<string, string>();
  for (const pin of records) {
    const preview = await previewPinEffectiveScope({
      pins: records,
      agent: pin.agent,
      project: pin.project ?? boundContext.project,
      removing: pin,
    });
    const beltPreview = preview.belts.find((belt) => belt.belt === pin.belt);
    previews.set(
      pinId(pin),
      beltPreview?.remainsPinned
        ? `After removal, still applies through ${beltPreview.remainingScopes
            .map((scope) => projectLabel(scope.project))
            .join(" and ")}.`
        : "After removal, this belt is no longer pinned for this agent.",
    );
  }

  let scope: "project" | "every-session" =
    boundContext.project === null ? "every-session" : "project";
  const selectedAgents = new Set<PinAgent>([boundContext.madeIn]);
  let selectedPinId: string | null = null;
  let closed = false;

  function makeView(): ScreenView {
    const rows: ScreenRow[] = [
      ...(boundContext.project === null
        ? []
        : [
            {
              id: "scope:project",
              text: `This project (${boundContext.project})`,
              selected: scope === "project",
            },
          ]),
      {
        id: "scope:every-session",
        text: "Every session",
        selected: scope === "every-session",
      },
      ...AGENTS.map((agent) => ({
        id: `agent:${agent}`,
        text: `Allow ${agent}${agent === boundContext.madeIn ? " (current agent, always included)" : ""}`,
        selected: selectedAgents.has(agent),
      })),
      ...records.map((pin) => ({
        id: `pin:${pinId(pin)}`,
        text: `Remove ${pin.belt} — ${pin.agent} — ${projectLabel(pin.project)}`,
        detail: previews.get(pinId(pin)),
        selected: selectedPinId === pinId(pin),
      })),
    ];
    return {
      title: `Manage pins for ${boundContext.belt}`,
      query: "",
      notices:
        boundContext.project === null
          ? ["Project targeting unavailable because there is no project."]
          : [],
      rows,
      actions: [
        { id: "save-pin", label: "Save pin", enabled: true, confirm: false },
        {
          id: "remove-pin",
          label: "Remove selected pin",
          enabled: selectedPinId !== null,
          confirm: true,
        },
      ],
    };
  }

  const screen = createScreen(makeView(), (event: ScreenEvent) => {
    if (event.type === "toggle") {
      if (event.rowId === "scope:project" && boundContext.project !== null) {
        scope = "project";
      } else if (event.rowId === "scope:every-session") {
        scope = "every-session";
      } else if (event.rowId.startsWith("agent:")) {
        const agent = event.rowId.slice("agent:".length) as PinAgent;
        if (AGENTS.includes(agent) && agent !== boundContext.madeIn) {
          if (selectedAgents.has(agent)) selectedAgents.delete(agent);
          else selectedAgents.add(agent);
        }
      } else if (event.rowId.startsWith("pin:")) {
        const id = event.rowId.slice("pin:".length);
        selectedPinId = selectedPinId === id ? null : id;
      }
      screen.update(makeView());
      return;
    }
    if (event.type === "close") {
      closed = true;
      onClose();
      return;
    }
    if (event.type !== "action") return;
    if (event.actionId === "save-pin") {
      for (const agent of AGENTS) {
        if (!selectedAgents.has(agent)) continue;
        emit({
          type: "pin",
          belt: boundContext.belt,
          agent,
          project: scope === "project" ? boundContext.project : null,
        });
      }
      return;
    }
    if (event.actionId === "remove-pin" && selectedPinId !== null) {
      const pin = records.find(
        (candidate) => pinId(candidate) === selectedPinId,
      );
      if (pin !== undefined) emit({ type: "unpin", pin: copyPin(pin) });
    }
  });

  return {
    render: (width) => screen.render(width),
    handleInput: (data) => {
      if (!closed) screen.handleInput(data);
    },
  };
}

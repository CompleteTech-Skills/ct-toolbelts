import { resolve } from "node:path";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";

export type PinReasonGroup = {
  belt: string;
  agent: PinAgent;
  everySession: Array<{ project: null }>;
  projects: Array<{ project: string }>;
};

function sameProject(left: string, right: string): boolean {
  const resolvedLeft = resolve(left);
  const resolvedRight = resolve(right);
  return process.platform === "win32"
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
}

/** Group current pin records that apply to one agent and project selection. */
export function groupPinReasons(
  pins: readonly SavedPin[],
  agent: PinAgent,
  project: string | null,
): PinReasonGroup[] {
  const groups = new Map<string, PinReasonGroup>();

  for (const pin of pins) {
    if (
      pin.agent !== agent ||
      (pin.project !== null &&
        (project === null || !sameProject(pin.project, project)))
    ) {
      continue;
    }

    let group = groups.get(pin.belt);
    if (group === undefined) {
      group = {
        belt: pin.belt,
        agent,
        everySession: [],
        projects: [],
      };
      groups.set(pin.belt, group);
    }

    if (pin.project === null) {
      group.everySession.push({ project: null });
    } else {
      group.projects.push({ project: pin.project });
    }
  }

  return [...groups.values()];
}

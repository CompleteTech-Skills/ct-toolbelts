import type { LibraryEntry } from "../../core/src/belt-library.ts";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";
import { presentPinProjectLabels } from "./pin-project-label-disambiguation.ts";

const agentOrder: readonly PinAgent[] = [
  "claude-code",
  "codex",
  "antigravity",
  "pi",
];

export type PinBeltCoverageProject = {
  project: string;
  label: string;
  coveredByEverySession: boolean;
};

export type PinBeltCoverageAgent = {
  agent: PinAgent;
  everySession: boolean;
  projects: PinBeltCoverageProject[];
};

export type PinBeltCoverageEntry = {
  /** Library entry ID, or `missing:<belt name>` when its record is unavailable. */
  id: string;
  name: string;
  version: string | null;
  missingLibraryRecord: boolean;
  agents: PinBeltCoverageAgent[];
};

export type PinBeltCoverageDirectory = {
  belts: PinBeltCoverageEntry[];
};

export type PinBeltCoverageDirectoryInput = {
  entries: readonly Pick<LibraryEntry, "id" | "name" | "version">[];
  pins: readonly SavedPin[];
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Build a read-only view of every stored pin for each supplied library belt. */
export function createPinBeltCoverageDirectory(
  input: PinBeltCoverageDirectoryInput,
): PinBeltCoverageDirectory {
  const labels = presentPinProjectLabels(input.pins);
  const labelByPin = new Map<SavedPin, string>();
  for (const row of labels) labelByPin.set(row.pin, row.scopeLabel);

  const entries: PinBeltCoverageEntry[] = input.entries.map((entry) => ({
    id: entry.id,
    name: entry.name,
    version: entry.version,
    missingLibraryRecord: false,
    agents: agentsForBelt(entry.name, input.pins, labelByPin),
  }));

  const knownNames = new Set(input.entries.map((entry) => entry.name));
  const missingNames = new Set(
    input.pins.map((pin) => pin.belt).filter((name) => !knownNames.has(name)),
  );
  for (const name of [...missingNames].sort(compareText)) {
    entries.push({
      id: `missing:${name}`,
      name,
      version: null,
      missingLibraryRecord: true,
      agents: agentsForBelt(name, input.pins, labelByPin),
    });
  }

  entries.sort(
    (left, right) =>
      compareText(left.name, right.name) || compareText(left.id, right.id),
  );
  return { belts: entries };
}

function agentsForBelt(
  belt: string,
  pins: readonly SavedPin[],
  labelByPin: ReadonlyMap<SavedPin, string>,
): PinBeltCoverageAgent[] {
  const byAgent = new Map<PinAgent, SavedPin[]>();
  for (const pin of pins) {
    if (pin.belt !== belt) continue;
    const scopes = byAgent.get(pin.agent) ?? [];
    scopes.push(pin);
    byAgent.set(pin.agent, scopes);
  }

  return [...byAgent]
    .sort(
      ([left], [right]) => agentOrder.indexOf(left) - agentOrder.indexOf(right),
    )
    .map(([agent, scopes]) => {
      const everySession = scopes.some((pin) => pin.project === null);
      return {
        agent,
        everySession,
        projects: scopes
          .filter((pin) => pin.project !== null)
          .map((pin) => ({
            project: pin.project!,
            label: labelByPin.get(pin) ?? `project: ${pin.project}`,
            coveredByEverySession: everySession,
          }))
          .sort((left, right) => compareText(left.project, right.project)),
      };
    });
}

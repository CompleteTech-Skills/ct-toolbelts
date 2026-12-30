import { join, parse, resolve, sep } from "node:path";
import type { SavedPin } from "../../core/src/pin-store.ts";

export type PinProjectLabelRow = {
  /** The original pin object, retained for actions that target this exact pin. */
  pin: SavedPin;
  agent: SavedPin["agent"];
  belt: string;
  scopeLabel: string;
  fullProjectPath: string | null;
};

function pathParts(project: string): string[] {
  const absolute = resolve(project);
  const root = parse(absolute).root;
  return [
    root,
    ...absolute
      .slice(root.length)
      .split(sep)
      .filter((part) => part.length > 0),
  ];
}

function comparisonKey(parts: readonly string[]): string {
  const key = parts.join(sep);
  return process.platform === "win32" ? key.toLowerCase() : key;
}

/** Build read-only pin rows with the shortest trailing project path unique in this list. */
export function presentPinProjectLabels(
  pins: readonly SavedPin[],
): PinProjectLabelRow[] {
  const projects = pins.flatMap((pin) =>
    pin.project === null
      ? []
      : [
          {
            pin,
            fullPath: resolve(pin.project),
            parts: pathParts(pin.project),
          },
        ],
  );
  const uniqueProjects = new Map<string, string[]>();
  for (const project of projects) {
    const key = comparisonKey(project.parts);
    if (!uniqueProjects.has(key)) uniqueProjects.set(key, project.parts);
  }

  const labels = new Map<string, string>();
  for (const [key, parts] of uniqueProjects) {
    let count = 1;
    while (
      count < parts.length &&
      [...uniqueProjects].some(
        ([otherKey, otherParts]) =>
          otherKey !== key &&
          otherParts.length >= count &&
          comparisonKey(otherParts.slice(-count)) ===
            comparisonKey(parts.slice(-count)),
      )
    ) {
      count += 1;
    }
    const suffix =
      count === parts.length ? join(...parts) : parts.slice(-count).join(sep);
    labels.set(key, `project: ${suffix}`);
  }

  return pins.map((pin) => {
    if (pin.project === null) {
      return {
        pin,
        agent: pin.agent,
        belt: pin.belt,
        scopeLabel: "every session",
        fullProjectPath: null,
      };
    }
    const fullProjectPath = resolve(pin.project);
    return {
      pin,
      agent: pin.agent,
      belt: pin.belt,
      scopeLabel: labels.get(comparisonKey(pathParts(pin.project)))!,
      fullProjectPath,
    };
  });
}

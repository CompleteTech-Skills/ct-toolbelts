import { resolve } from "node:path";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";

export type PinRemovalContext = {
  readonly agent: PinAgent;
  readonly project: string | null;
};

export type PinRemovalEffectivePreviewInput = {
  readonly pins: readonly SavedPin[];
  readonly removing: SavedPin;
  readonly contexts: readonly PinRemovalContext[];
};

export type PinRemovalContextPreview = PinRemovalContext & {
  readonly currentBelts: readonly string[];
  readonly nextSessionBelts: readonly string[];
  readonly noLongerStarts: readonly string[];
};

export type PinRemovalEffectivePreview = {
  readonly remainingPins: readonly SavedPin[];
  readonly unaffectedAgentPins: readonly SavedPin[];
  readonly contexts: readonly PinRemovalContextPreview[];
};

function sameProject(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  const normalizedLeft = resolve(left);
  const normalizedRight = resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function samePin(left: SavedPin, right: SavedPin): boolean {
  return (
    left.belt === right.belt &&
    left.agent === right.agent &&
    sameProject(left.project, right.project)
  );
}

function beltsFor(
  pins: readonly SavedPin[],
  context: PinRemovalContext,
): string[] {
  const seen = new Set<string>();
  const belts: string[] = [];
  for (const pin of pins) {
    if (pin.agent !== context.agent) continue;
    if (pin.project !== null && !sameProject(pin.project, context.project)) {
      continue;
    }
    if (!seen.has(pin.belt)) {
      seen.add(pin.belt);
      belts.push(pin.belt);
    }
  }
  return belts;
}

/** Previews the effect of removing one saved row without mutating pins or delivering belts. */
export function previewPinRemovalEffective(
  input: PinRemovalEffectivePreviewInput,
): PinRemovalEffectivePreview {
  let removed = false;
  const remainingPins: SavedPin[] = [];
  for (const pin of input.pins) {
    if (!removed && samePin(pin, input.removing)) {
      removed = true;
      continue;
    }
    remainingPins.push({ ...pin });
  }

  const contexts = input.contexts.map((context) => {
    const currentBelts = beltsFor(input.pins, context);
    const nextSessionBelts = beltsFor(remainingPins, context);
    const next = new Set(nextSessionBelts);
    return {
      agent: context.agent,
      project: context.project,
      currentBelts,
      nextSessionBelts,
      noLongerStarts: currentBelts.filter((belt) => !next.has(belt)),
    };
  });

  return {
    remainingPins,
    unaffectedAgentPins: remainingPins
      .filter((pin) => pin.agent !== input.removing.agent)
      .map((pin) => ({ ...pin })),
    contexts,
  };
}

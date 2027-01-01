import { resolve } from "node:path";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";
import { previewPinRemovalEffective } from "./pin-removal-effective-preview.ts";

export type PinOverlapScope = "project" | "every-session";

export type PinOverlapContext = {
  readonly madeIn: PinAgent;
  readonly project: string | null;
};

export type PinRemovalOverlapStatus =
  "still-starts" | "stops-starting" | "not-applicable" | "unknown";

export type PinRemovalOverlap = {
  readonly status: PinRemovalOverlapStatus;
  readonly belt: string;
  readonly stillStarts: boolean | null;
  readonly remainingScopes: readonly PinOverlapScope[];
  readonly summary: string;
};

function sameProject(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  const normalizedLeft = resolve(left);
  const normalizedRight = resolve(right);
  return process.platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function contextWhere(context: PinOverlapContext): string {
  return context.project === null
    ? " in a session with no active project"
    : ` in this project (${resolve(context.project)})`;
}

function formatScopes(
  scopes: readonly PinOverlapScope[],
  project: string | null,
): string {
  const labels = scopes.map((scope) =>
    scope === "every-session"
      ? "every session"
      : project === null
        ? "this project"
        : `this project (${resolve(project)})`,
  );
  if (labels.length === 1) return labels[0];
  return labels.join(" and ");
}

function pinAppliesToContext(
  pin: SavedPin,
  context: PinOverlapContext,
): boolean {
  if (pin.agent !== context.madeIn) return false;
  return pin.project === null || sameProject(pin.project, context.project);
}

function collectRemainingScopes(
  pins: readonly SavedPin[],
  belt: string,
  context: PinOverlapContext,
): PinOverlapScope[] {
  const scopes = new Set<PinOverlapScope>();
  for (const pin of pins) {
    if (pin.belt !== belt) continue;
    if (!pinAppliesToContext(pin, context)) continue;
    scopes.add(pin.project === null ? "every-session" : "project");
  }
  const ordered: PinOverlapScope[] = [];
  if (scopes.has("project")) ordered.push("project");
  if (scopes.has("every-session")) ordered.push("every-session");
  return ordered;
}

function describeOverlap(
  target: SavedPin,
  remainingPins: readonly SavedPin[],
  nextSessionBelts: readonly string[],
  context: PinOverlapContext,
): PinRemovalOverlap {
  const stillStarts = nextSessionBelts.includes(target.belt);
  const remainingScopes = collectRemainingScopes(
    remainingPins,
    target.belt,
    context,
  );
  const where = contextWhere(context);

  if (!pinAppliesToContext(target, context)) {
    const scopeText =
      remainingScopes.length > 0
        ? `; ${target.belt} will still start there via ${formatScopes(remainingScopes, context.project)}`
        : `; ${target.belt} does not start there`;
    return {
      status: "not-applicable",
      belt: target.belt,
      stillStarts,
      remainingScopes,
      summary: `Does not affect ${context.madeIn}${where}${scopeText}.`,
    };
  }

  if (stillStarts) {
    return {
      status: "still-starts",
      belt: target.belt,
      stillStarts: true,
      remainingScopes,
      summary: `${target.belt} will still start for ${context.madeIn}${where} via ${formatScopes(remainingScopes, context.project)}.`,
    };
  }

  return {
    status: "stops-starting",
    belt: target.belt,
    stillStarts: false,
    remainingScopes: [],
    summary: `${target.belt} will no longer start for ${context.madeIn}${where}.`,
  };
}

/** Previews whether removing one pin would leave its belt starting for the active agent and project. */
export function explainPinRemovalPreview(
  pins: readonly SavedPin[],
  removing: SavedPin,
  context: PinOverlapContext,
): PinRemovalOverlap {
  const preview = previewPinRemovalEffective({
    pins,
    removing,
    contexts: [{ agent: context.madeIn, project: context.project }],
  });
  const active = preview.contexts[0];
  return describeOverlap(
    removing,
    preview.remainingPins,
    active.nextSessionBelts,
    context,
  );
}

/** Explains the post-removal receipt using the refreshed pin list, or an explicit unknown state if reading failed. */
export function explainPinRemovalAfter(
  refreshedPins: readonly SavedPin[] | null,
  removed: SavedPin,
  context: PinOverlapContext,
): PinRemovalOverlap {
  if (refreshedPins === null) {
    return {
      status: "unknown",
      belt: removed.belt,
      stillStarts: null,
      remainingScopes: [],
      summary: `Whether ${removed.belt} will still start for ${context.madeIn}${contextWhere(context)} is unknown because saved pins could not be read.`,
    };
  }
  const nextSessionBelts = refreshedPins
    .filter((pin) => pinAppliesToContext(pin, context))
    .map((pin) => pin.belt);
  return describeOverlap(removed, refreshedPins, nextSessionBelts, context);
}

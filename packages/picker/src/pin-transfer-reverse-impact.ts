import { resolve } from "node:path";
import type { PinAgent, SavedPin } from "../../core/src/pin-store.ts";
import { previewPinEffectiveScope } from "./pin-effective-scope.ts";
import { presentPinProjectLabels } from "./pin-project-label-disambiguation.ts";

export type ReviewedPinTransfer = {
  readonly agent: PinAgent;
  readonly belt: string;
  readonly sourceProject: string;
  readonly destinationProject: string;
};

export type PinTransferReverseImpactInput = {
  readonly transfer: ReviewedPinTransfer;
  readonly currentPins: readonly SavedPin[];
};

export type ReverseDestinationStatus =
  "loses-coverage" | "remains-via-every-session" | "already-absent" | "no-op";

export type ReverseSourceStatus =
  | "restores-coverage"
  | "already-restored"
  | "covered-by-every-session"
  | "no-op";

export type ReverseProjectImpact<TStatus extends string> = {
  readonly agent: PinAgent;
  readonly project: string;
  readonly projectLabel: string;
  readonly status: TStatus;
  readonly coveredByEverySession: boolean;
  readonly beforeBelts: readonly string[];
  readonly afterBelts: readonly string[];
};

export type AffectedSessionPair = {
  readonly agent: PinAgent;
  readonly project: string;
  readonly projectLabel: string;
  readonly role: "source" | "destination";
  readonly change: "gains-belt" | "loses-belt";
  readonly belt: string;
};

export type PinTransferReverseImpact = {
  readonly transfer: ReviewedPinTransfer;
  readonly destinationPinPresent: boolean;
  readonly sourcePinRestored: boolean;
  readonly everySessionPinPresent: boolean;
  readonly isNoOpTransfer: boolean;
  readonly destination: ReverseProjectImpact<ReverseDestinationStatus>;
  readonly source: ReverseProjectImpact<ReverseSourceStatus>;
  readonly affectedPairs: readonly AffectedSessionPair[];
  readonly unaffectedAgentPins: readonly SavedPin[];
};

function sameProject(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function matchesProjectPin(
  pin: SavedPin,
  agent: PinAgent,
  belt: string,
  project: string,
): boolean {
  return (
    pin.agent === agent &&
    pin.belt === belt &&
    pin.project !== null &&
    sameProject(pin.project, project)
  );
}

function hasEverySessionCoverage(
  preview: Awaited<ReturnType<typeof previewPinEffectiveScope>>,
  belt: string,
): boolean {
  const entry = preview.belts.find((item) => item.belt === belt);
  return (
    entry?.remainingScopes.some((scope) => scope.kind === "every-session") ??
    false
  );
}

/**
 * Preview which sessions would change if a person reverses one previously reviewed
 * pin transfer against the current read-only pin snapshot.
 */
export async function previewPinTransferReverseImpact(
  input: PinTransferReverseImpactInput,
): Promise<PinTransferReverseImpact> {
  const sourceProject = resolve(input.transfer.sourceProject);
  const destinationProject = resolve(input.transfer.destinationProject);
  const { agent, belt } = input.transfer;
  const normalizedTransfer: ReviewedPinTransfer = {
    agent,
    belt,
    sourceProject,
    destinationProject,
  };

  const sourcePin: SavedPin = { belt, agent, project: sourceProject };
  const destinationPin: SavedPin = { belt, agent, project: destinationProject };
  const isNoOpTransfer = sameProject(sourceProject, destinationProject);

  const labelRows = presentPinProjectLabels([
    ...input.currentPins,
    sourcePin,
    destinationPin,
  ]);
  const sourceLabel =
    labelRows.find(
      (row) =>
        row.fullProjectPath !== null &&
        sameProject(row.fullProjectPath, sourceProject),
    )?.scopeLabel ?? `project: ${sourceProject}`;
  const destinationLabel =
    labelRows.find(
      (row) =>
        row.fullProjectPath !== null &&
        sameProject(row.fullProjectPath, destinationProject),
    )?.scopeLabel ?? `project: ${destinationProject}`;

  const destinationPinPresent = input.currentPins.some((pin) =>
    matchesProjectPin(pin, agent, belt, destinationProject),
  );
  const sourcePinRestored = input.currentPins.some((pin) =>
    matchesProjectPin(pin, agent, belt, sourceProject),
  );
  const everySessionPinPresent = input.currentPins.some(
    (pin) => pin.agent === agent && pin.belt === belt && pin.project === null,
  );

  // Use previewPinEffectiveScope on the current snapshot to inspect effective coverage.
  const destRemovalPreview = await previewPinEffectiveScope({
    pins: input.currentPins,
    agent,
    project: destinationProject,
    removing: destinationPin,
  });

  // For the source project, inspect current coverage without removing any real pin on source.
  const sourceBeforePreview = await previewPinEffectiveScope({
    pins: input.currentPins,
    agent,
    project: sourceProject,
    removing: isNoOpTransfer ? { belt, agent, project: null } : destinationPin,
  });

  const proposedPins: SavedPin[] = isNoOpTransfer
    ? input.currentPins.map((pin) => ({ ...pin }))
    : [
        ...input.currentPins
          .filter(
            (pin) => !matchesProjectPin(pin, agent, belt, destinationProject),
          )
          .map((pin) => ({ ...pin })),
        ...(sourcePinRestored ? [] : [sourcePin]),
      ];

  const sourceAfterPreview = await previewPinEffectiveScope({
    pins: proposedPins,
    agent,
    project: sourceProject,
    removing: { belt: `${belt}-nonexistent-probe`, agent, project: null },
  });

  const destinationCoveredByEverySession =
    everySessionPinPresent || hasEverySessionCoverage(destRemovalPreview, belt);
  const sourceCoveredByEverySession =
    everySessionPinPresent || hasEverySessionCoverage(sourceAfterPreview, belt);

  let destinationStatus: ReverseDestinationStatus;
  let destinationAfterBelts: readonly string[];
  if (isNoOpTransfer) {
    destinationStatus = "no-op";
    destinationAfterBelts = destRemovalPreview.currentBelts;
  } else if (!destinationPinPresent) {
    destinationStatus = "already-absent";
    destinationAfterBelts = destRemovalPreview.currentBelts;
  } else if (destinationCoveredByEverySession) {
    destinationStatus = "remains-via-every-session";
    destinationAfterBelts = destRemovalPreview.nextSessionBelts;
  } else {
    destinationStatus = "loses-coverage";
    destinationAfterBelts = destRemovalPreview.nextSessionBelts;
  }

  let sourceStatus: ReverseSourceStatus;
  let sourceAfterBelts: readonly string[];
  if (isNoOpTransfer) {
    sourceStatus = "no-op";
    sourceAfterBelts = sourceBeforePreview.currentBelts;
  } else if (sourcePinRestored) {
    sourceStatus = "already-restored";
    sourceAfterBelts = sourceAfterPreview.currentBelts;
  } else if (sourceCoveredByEverySession) {
    sourceStatus = "covered-by-every-session";
    sourceAfterBelts = sourceAfterPreview.currentBelts;
  } else {
    sourceStatus = "restores-coverage";
    sourceAfterBelts = sourceAfterPreview.currentBelts;
  }

  const affectedPairs: AffectedSessionPair[] = [];
  if (destinationStatus === "loses-coverage") {
    affectedPairs.push({
      agent,
      project: destinationProject,
      projectLabel: destinationLabel,
      role: "destination",
      change: "loses-belt",
      belt,
    });
  }
  if (sourceStatus === "restores-coverage") {
    affectedPairs.push({
      agent,
      project: sourceProject,
      projectLabel: sourceLabel,
      role: "source",
      change: "gains-belt",
      belt,
    });
  }

  const unaffectedAgentPins = isNoOpTransfer
    ? input.currentPins
        .filter((pin) => pin.agent !== agent)
        .map((pin) => ({ ...pin }))
    : destRemovalPreview.unaffectedAgents;

  return {
    transfer: normalizedTransfer,
    destinationPinPresent,
    sourcePinRestored,
    everySessionPinPresent,
    isNoOpTransfer,
    destination: {
      agent,
      project: destinationProject,
      projectLabel: destinationLabel,
      status: destinationStatus,
      coveredByEverySession: destinationCoveredByEverySession,
      beforeBelts: destRemovalPreview.currentBelts,
      afterBelts: destinationAfterBelts,
    },
    source: {
      agent,
      project: sourceProject,
      projectLabel: sourceLabel,
      status: sourceStatus,
      coveredByEverySession: sourceCoveredByEverySession,
      beforeBelts: sourceBeforePreview.currentBelts,
      afterBelts: sourceAfterBelts,
    },
    affectedPairs,
    unaffectedAgentPins,
  };
}

/** Render plain picker text describing the reverse-transfer preview. */
export function renderPinTransferReverseImpact(
  impact: PinTransferReverseImpact,
): string[] {
  const { transfer, destination, source, affectedPairs } = impact;
  const lines: string[] = [
    `Reverse transfer preview: belt "${transfer.belt}" for agent ${transfer.agent}`,
    `Original transfer: ${source.projectLabel} -> ${destination.projectLabel}`,
  ];

  if (impact.isNoOpTransfer) {
    lines.push(
      "No sessions would change: source and destination are the same project.",
    );
  } else if (affectedPairs.length === 0) {
    lines.push("No sessions would change.");
  } else {
    lines.push("Sessions that would change:");
    for (const pair of affectedPairs) {
      const action =
        pair.change === "loses-belt" ? "would stop starting" : "would start";
      lines.push(
        `- ${pair.agent} in ${pair.projectLabel} (${pair.role}): ${action} "${pair.belt}"`,
      );
    }
  }

  switch (destination.status) {
    case "already-absent":
      lines.push(
        `Destination (${destination.projectLabel}): pin is already absent.`,
      );
      break;
    case "remains-via-every-session":
      lines.push(
        `Destination (${destination.projectLabel}): remains covered by an every-session pin.`,
      );
      break;
    case "loses-coverage":
      lines.push(
        `Destination (${destination.projectLabel}): removing the transferred pin stops "${transfer.belt}" there.`,
      );
      break;
    case "no-op":
      break;
  }

  switch (source.status) {
    case "already-restored":
      lines.push(
        source.coveredByEverySession
          ? `Source (${source.projectLabel}): original project pin is already restored (and also covered by an every-session pin).`
          : `Source (${source.projectLabel}): original project pin is already restored.`,
      );
      break;
    case "covered-by-every-session":
      lines.push(
        `Source (${source.projectLabel}): already covered by an every-session pin; restoring the project pin does not change sessions.`,
      );
      break;
    case "restores-coverage":
      lines.push(
        `Source (${source.projectLabel}): restoring the original pin starts "${transfer.belt}" there again.`,
      );
      break;
    case "no-op":
      break;
  }

  lines.push(
    "Only this belt and agent pair are compared; unrelated intervening edits are left unchanged.",
  );

  return lines;
}

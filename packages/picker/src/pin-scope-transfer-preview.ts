import { resolve } from "node:path";
import {
  openPinStore,
  type PinAgent,
  type SavedPin,
} from "../../core/src/pin-store.ts";

export type PinScopeTransferPreviewInput = {
  pins: readonly SavedPin[];
  agent: PinAgent;
  belt: string;
  sourceProject: string;
  destinationProject: string;
};

export type PinScopeTransferPreview = {
  sourcePinFound: boolean;
  destinationPinAlreadyExists: boolean;
  remainsAtSourceViaEverySession: boolean;
  sourceBefore: string[];
  destinationBefore: string[];
  sourceAfter: string[];
  destinationAfter: string[];
};

function memoryStore(pins: readonly SavedPin[]) {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

function sameProject(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

/** Compare the effective sessions before and after moving one project pin in memory. */
export async function previewPinScopeTransfer(
  input: PinScopeTransferPreviewInput,
): Promise<PinScopeTransferPreview> {
  const store = memoryStore(input.pins);
  const sourceBefore = await store.forSession(input.agent, input.sourceProject);
  const destinationBefore = await store.forSession(
    input.agent,
    input.destinationProject,
  );
  const existingPins = await store.list();
  const sourcePinFound = existingPins.some(
    (pin) =>
      pin.agent === input.agent &&
      pin.belt === input.belt &&
      pin.project !== null &&
      sameProject(pin.project, input.sourceProject),
  );
  const destinationPinAlreadyExists = existingPins.some(
    (pin) =>
      pin.agent === input.agent &&
      pin.belt === input.belt &&
      pin.project !== null &&
      sameProject(pin.project, input.destinationProject),
  );

  if (sourcePinFound) {
    await store.unpin({
      belt: input.belt,
      agent: input.agent,
      project: input.sourceProject,
    });
    await store.pin({
      belt: input.belt,
      madeIn: input.agent,
      project: input.destinationProject,
    });
  }

  const sourceAfter = await store.forSession(input.agent, input.sourceProject);
  const destinationAfter = await store.forSession(
    input.agent,
    input.destinationProject,
  );
  const remainsAtSourceViaEverySession =
    sourcePinFound &&
    sourceAfter.includes(input.belt) &&
    existingPins.some(
      (pin) =>
        pin.agent === input.agent &&
        pin.belt === input.belt &&
        pin.project === null,
    );

  return {
    sourcePinFound,
    destinationPinAlreadyExists,
    remainsAtSourceViaEverySession,
    sourceBefore,
    destinationBefore,
    sourceAfter,
    destinationAfter,
  };
}

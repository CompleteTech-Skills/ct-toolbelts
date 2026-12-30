import { pinBelt } from "./adapter-contract.ts";
import type { Pin, PinDelivery } from "./adapter-contract.ts";
import type { PickerOpenResult } from "./adapter-picker-outcomes.ts";

export type PinDuringPickerObservation = {
  readonly pickerCalls: readonly {
    readonly url: string;
    readonly outcome: PickerOpenResult | "pending" | "rejected";
  }[];
  readonly deliveries: readonly {
    readonly pin: Pin;
    readonly destination: PinDelivery;
    readonly outcome: "stored" | "refused" | "pending";
  }[];
  readonly storedPins: readonly Pin[];
  readonly folderWrites: number;
};

/** Check the injected observations from a pin started while the picker is open. */
export function pinDuringPickerProblems(
  expected: Pin,
  observation: PinDuringPickerObservation,
  result: Awaited<ReturnType<typeof pinBelt>> | undefined,
): string[] {
  const problems: string[] = [];
  if (observation.pickerCalls.length !== 1) {
    problems.push("picker did not receive exactly one open request");
  }
  if (observation.folderWrites !== 0) {
    problems.push("pinning wrote to an agent folder");
  }
  if (result?.by === "server") {
    const matching = observation.storedPins.filter(
      (pin) =>
        pin.belt === expected.belt &&
        pin.agent === expected.agent &&
        pin.project === expected.project,
    );
    if (matching.length !== 1) {
      problems.push("successful pin was not stored exactly once on the server");
    }
    const storedDeliveries = observation.deliveries.filter(
      (delivery) => delivery.outcome === "stored",
    );
    if (storedDeliveries.length !== 1) {
      problems.push("successful pin did not complete exactly one delivery");
    }
  }
  if (result?.by === "unavailable" && observation.deliveries.length > 0) {
    problems.push("unavailable pin unexpectedly started delivery");
  }
  return problems;
}

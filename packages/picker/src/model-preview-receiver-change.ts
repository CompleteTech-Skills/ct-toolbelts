import type { ModelScreen } from "./decision-model-view.ts";
import { el } from "./picker-view.ts";
import type { PickerView, ViewNode } from "./picker-view.ts";

export type ModelOptionVisibility = "public" | "private";

export type ModelPreviewSnapshotOptions = {
  /**
   * Optional visibility aligned by index with `current.example.options`.
   * When omitted and `current.allowPrivate` is false, example options are hidden
   * because their privacy cannot be verified.
   */
  currentOptionVisibility?: readonly ModelOptionVisibility[];
};

export type ReceiverComparison = {
  receiverChanged: boolean;
  idChanged: boolean;
  nameChanged: boolean;
  hostChanged: boolean;
  hostedChanged: boolean;
  onChanged: boolean;
  sameNameDifferentDestination: boolean;
  previousStatus: "hosted" | "local";
  currentStatus: "hosted" | "local";
  previousState: "on" | "off";
  currentState: "on" | "off";
};

function hostingLabel(hosted: boolean): "hosted" | "local" {
  return hosted ? "hosted" : "local";
}

function powerLabel(on: boolean): "on" | "off" {
  return on ? "on" : "off";
}

function recipientSummary(s: ModelScreen): string {
  const status = hostingLabel(s.hosted);
  return `${s.receiver.name} (${s.receiver.host}) — ${status}`;
}

function privateOmissionText(count: number): string {
  if (count === 0) return "No private items omitted from this example.";
  return `${count} private item${count === 1 ? "" : "s"} omitted from this example.`;
}

function privateExplanation(
  current: ModelScreen,
  omittedCount: number | null,
  visibilityKnown: boolean,
): string[] {
  const lines: string[] = [];
  if (current.allowPrivate) {
    lines.push(
      current.on
        ? "Private skills and belts are included in this preview."
        : "Private skills and belts would be included if the decision model is turned on.",
    );
  } else {
    lines.push(
      visibilityKnown
        ? "Private skills and belts are excluded from this preview."
        : "Option privacy is unknown; example options are not shown.",
    );
    if (omittedCount !== null) {
      lines.push(privateOmissionText(omittedCount));
    }
  }
  lines.push("File contents, keys and the conversation are never added.");
  return lines;
}

/** Compare two consecutive synthetic ModelScreen snapshots without side effects. */
export function compareModelPreviewReceivers(
  previous: ModelScreen,
  current: ModelScreen,
): ReceiverComparison {
  const idChanged = previous.receiver.id !== current.receiver.id;
  const nameChanged = previous.receiver.name !== current.receiver.name;
  const hostChanged = previous.receiver.host !== current.receiver.host;
  const hostedChanged = previous.hosted !== current.hosted;
  const onChanged = previous.on !== current.on;
  const destinationChanged = idChanged || hostChanged || hostedChanged;
  const receiverChanged = destinationChanged || nameChanged;

  return {
    receiverChanged,
    idChanged,
    nameChanged,
    hostChanged,
    hostedChanged,
    onChanged,
    sameNameDifferentDestination: destinationChanged && !nameChanged,
    previousStatus: hostingLabel(previous.hosted),
    currentStatus: hostingLabel(current.hosted),
    previousState: powerLabel(previous.on),
    currentState: powerLabel(current.on),
  };
}

function changeHeadline(comparison: ReceiverComparison): string {
  if (!comparison.receiverChanged) {
    return "Recipient is unchanged since the previous preview.";
  }
  if (comparison.sameNameDifferentDestination) {
    return "Recipient changed: the previous preview described a different destination even though the display name is unchanged.";
  }
  if (
    !comparison.idChanged &&
    !comparison.hostChanged &&
    !comparison.hostedChanged
  ) {
    return "Recipient display name changed; the destination is unchanged.";
  }
  return "Recipient changed: the previous preview described a different destination.";
}

function hostingTransitionNote(
  previous: ModelScreen,
  current: ModelScreen,
  comparison: ReceiverComparison,
): string {
  if (comparison.hostedChanged) {
    if (!previous.hosted && current.hosted) {
      return current.on
        ? "Destination switched from local to hosted. The job description and short list leave this computer."
        : "Destination switched from local to hosted. While off, no data leaves this computer; if turned on, the job description and short list would leave this computer.";
    }
    return "Destination switched from hosted to local. The model runs on this computer.";
  }
  if (current.hosted) {
    return current.on
      ? "The job description and short list leave this computer."
      : "This destination is hosted, but the model is off and no data leaves this computer.";
  }
  return "The model runs on this computer.";
}

function stateTransitionNote(comparison: ReceiverComparison): string {
  if (comparison.onChanged && comparison.currentState === "off") {
    return "Decision model returned to Off. No data leaves this computer while off.";
  }
  if (comparison.onChanged && comparison.currentState === "on") {
    return "Decision model changed from Off to On.";
  }
  return comparison.currentState === "off"
    ? "Decision model: Off. No data leaves this computer while off."
    : "Decision model: On.";
}

/**
 * Build a read-only picker view comparing consecutive synthetic ModelScreen snapshots.
 * Performs no consent writes, credential reads, network requests or model calls.
 */
export function modelPreviewReceiverChangeView(
  previous: ModelScreen,
  current: ModelScreen,
  options?: ModelPreviewSnapshotOptions,
): PickerView {
  const comparison = compareModelPreviewReceivers(previous, current);
  const visibility = options?.currentOptionVisibility;
  if (
    visibility !== undefined &&
    visibility.length !== current.example.options.length
  ) {
    throw new RangeError(
      "currentOptionVisibility length must match current.example.options length",
    );
  }

  let omittedCount: number | null = null;
  const visibleOptions = current.example.options.filter((_option, index) => {
    if (current.allowPrivate) return true;
    if (visibility === undefined) return false;
    return visibility[index] === "public";
  });

  if (!current.allowPrivate && visibility !== undefined) {
    omittedCount = current.example.options.length - visibleOptions.length;
  }

  const changeSection = el(
    "section",
    {},
    el("h2", {}, "Recipient comparison"),
    el("p", {}, changeHeadline(comparison)),
    el(
      "dl",
      {},
      el("dt", {}, "Previous recipient"),
      el("dd", {}, recipientSummary(previous)),
      el("dt", {}, "Current recipient"),
      el("dd", {}, recipientSummary(current)),
    ),
    el("p", {}, hostingTransitionNote(previous, current, comparison)),
    el("p", {}, stateTransitionNote(comparison)),
  );

  const optionNodes: ViewNode[] =
    visibleOptions.length === 0
      ? [el("p", {}, "No options shown in this example.")]
      : [
          el(
            "ul",
            {},
            ...visibleOptions.map((option) =>
              el(
                "li",
                {},
                `${option.kind}: ${option.name}${option.description === undefined ? "" : ` — ${option.description}`}`,
              ),
            ),
          ),
        ];

  const exampleSection = el(
    "section",
    {},
    el("h2", {}, "Current example and private data"),
    el("p", {}, current.example.job),
    ...optionNodes,
    ...privateExplanation(current, omittedCount, visibility !== undefined).map(
      (line) => el("p", {}, line),
    ),
  );

  const announcementParts = [
    comparison.receiverChanged
      ? comparison.sameNameDifferentDestination
        ? `Recipient changed to ${recipientSummary(current)}; previous preview described a different destination even though the display name is unchanged`
        : !comparison.idChanged &&
            !comparison.hostChanged &&
            !comparison.hostedChanged
          ? `Recipient display name changed to ${current.receiver.name}; destination is unchanged`
          : `Recipient changed from ${recipientSummary(previous)} to ${recipientSummary(current)}`
      : `Recipient unchanged: ${recipientSummary(current)}`,
    comparison.onChanged && comparison.currentState === "off"
      ? "Decision model returned to off"
      : `Decision model is ${comparison.currentState}`,
    current.allowPrivate
      ? "Private skills and belts included"
      : omittedCount === null
        ? "Option privacy is unknown; example options are not shown"
        : `Private skills and belts excluded; ${privateOmissionText(omittedCount)}`,
  ];

  return {
    title: "Decision model recipient review",
    body: [changeSection, exampleSection],
    announcement: announcementParts.join(". "),
  };
}

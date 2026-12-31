/** Read-only destination preview for answering a BeltUpdateOffer. */

import { createHash } from "node:crypto";
import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import type { Belt } from "../../core/src/belt-reader.ts";
import type {
  BeltUpdateLibrary,
  BeltUpdateOffer,
  BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  type UpdateBeltSubmitOptions,
} from "./update-belt-screen.ts";

export const PREVIEW_DESTINATION_CHOICE = "preview";

const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const SAVE_AS_NEW_ORIGIN = "saved" as const;
const SAVE_AS_NEW_VERSION = "1.0.0" as const;
const SUBMIT_CHECK_NOTE =
  "This preview does not write to the library. Final conflict checks run when you submit.";

export type LibraryEntrySummary = Pick<
  LibraryEntry,
  "id" | "origin" | "storedAt" | "name" | "version"
>;

export type UpdateOriginalDestination = {
  readonly id: string;
  readonly name: string;
  readonly origin: BeltOrigin;
  readonly version: string;
  readonly storedAt: string;
};

export type UpdateInPlaceDestination = {
  readonly action: "update";
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly id: string;
  readonly name: string;
  readonly origin: BeltOrigin;
  readonly currentVersion: string;
  readonly version: string;
  readonly replacesOriginal: boolean;
  readonly leavesOriginalUnchanged: boolean;
};

export type SaveAsNewNameStatus =
  "empty" | "invalid" | "same-as-original" | "collision" | "available";

export type SaveAsNewDestination = {
  readonly action: "save-as-new";
  readonly proposedName: string;
  readonly status: SaveAsNewNameStatus;
  readonly problem: string | null;
  readonly origin: "saved";
  readonly version: "1.0.0";
  readonly destinationId: string | null;
  readonly replacesOriginal: false;
  readonly leavesOriginalUnchanged: true;
  readonly collision: LibraryEntrySummary | null;
  readonly sameNameOtherOrigin: readonly LibraryEntrySummary[];
  readonly canSubmit: boolean;
};

export type UpdateWritePreview = {
  readonly readOnly: true;
  readonly original: UpdateOriginalDestination;
  readonly inPlace: UpdateInPlaceDestination;
  readonly saveAsNew: SaveAsNewDestination;
  readonly unchangedOnSaveAsNew: string;
  readonly note: string;
};

export type UpdateWritePreviewViewState = {
  name?: string;
  message?: string;
  requiresFreshOffer?: boolean;
};

export type UpdateWritePreviewSubmitOptions = UpdateBeltSubmitOptions & {
  listEntries?: () => Promise<readonly LibraryEntrySummary[]>;
};

export type UpdateWritePreviewSubmission = {
  result: BeltUpdateResult | { status: "preview" };
  preview: UpdateWritePreview;
  view: PickerView;
  requiresFreshOffer: boolean;
};

function beltId(origin: BeltOrigin, name: string): string {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function summarizeEntry(entry: LibraryEntrySummary): LibraryEntrySummary {
  return {
    id: entry.id,
    origin: entry.origin,
    storedAt: entry.storedAt,
    name: entry.name,
    version: entry.version,
  };
}

function one(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function messageFor(result: BeltUpdateResult): string {
  if (result.status === "updated") {
    return `Belt updated to version ${result.entry.version}.`;
  }
  if (result.status === "saved") {
    return `Belt saved as "${result.entry.name}".`;
  }
  if (result.status === "changed") {
    return "The original belt changed during review. Request a fresh update offer before retrying.";
  }
  if (result.status === "name-taken") {
    return "That belt name is already taken.";
  }
  if (result.status === "invalid") {
    const details = result.problems
      .map((problem) => {
        if (typeof problem === "string") return problem;
        if (problem && typeof problem === "object") {
          const record = problem as Record<string, unknown>;
          const message =
            typeof record.message === "string" ? record.message : "";
          const fix = typeof record.fix === "string" ? record.fix : "";
          return [message, fix].filter(Boolean).join(" ");
        }
        return String(problem);
      })
      .join(" ");
    return details || "The belt could not be saved.";
  }
  return "Nothing was saved.";
}

function evaluateSaveAsNew(
  offer: BeltUpdateOffer,
  entries: readonly LibraryEntrySummary[],
  proposedName: string,
): SaveAsNewDestination {
  const base = {
    action: "save-as-new" as const,
    proposedName,
    origin: SAVE_AS_NEW_ORIGIN,
    version: SAVE_AS_NEW_VERSION,
    replacesOriginal: false as const,
    leavesOriginalUnchanged: true as const,
  };

  if (proposedName.length === 0) {
    return {
      ...base,
      status: "empty",
      problem: "Enter a new belt name to preview the save-as-new destination.",
      destinationId: null,
      collision: null,
      sameNameOtherOrigin: [],
      canSubmit: false,
    };
  }

  if (!VALID_NAME.test(proposedName)) {
    return {
      ...base,
      status: "invalid",
      problem:
        "Invalid belt name. Use 1 to 64 letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
      destinationId: null,
      collision: null,
      sameNameOtherOrigin: [],
      canSubmit: false,
    };
  }

  const destinationId = beltId(SAVE_AS_NEW_ORIGIN, proposedName);
  const matchingSameOrigin = entries.find(
    (entry) =>
      entry.id === destinationId ||
      (entry.origin === SAVE_AS_NEW_ORIGIN && entry.name === proposedName),
  );
  const sameNameOtherOrigin = entries
    .filter(
      (entry) =>
        entry.origin !== SAVE_AS_NEW_ORIGIN && entry.name === proposedName,
    )
    .map(summarizeEntry);

  if (proposedName === offer.entry.name) {
    return {
      ...base,
      status: "same-as-original",
      problem: "New belt name must differ from the original.",
      destinationId,
      collision: matchingSameOrigin ? summarizeEntry(matchingSameOrigin) : null,
      sameNameOtherOrigin,
      canSubmit: false,
    };
  }

  if (matchingSameOrigin) {
    return {
      ...base,
      status: "collision",
      problem: `Destination collision: a ${SAVE_AS_NEW_ORIGIN} belt named "${proposedName}" (version ${matchingSameOrigin.version}) already exists.`,
      destinationId,
      collision: summarizeEntry(matchingSameOrigin),
      sameNameOtherOrigin,
      canSubmit: false,
    };
  }

  return {
    ...base,
    status: "available",
    problem: null,
    destinationId,
    collision: null,
    sameNameOtherOrigin,
    canSubmit: true,
  };
}

/** Build a read-only comparison of the update and save-as-new destinations. */
export function buildUpdateWritePreview(
  offer: BeltUpdateOffer,
  entries: readonly LibraryEntrySummary[],
  proposedName = "",
): UpdateWritePreview {
  const original: UpdateOriginalDestination = {
    id: offer.entry.id,
    name: offer.entry.name,
    origin: offer.entry.origin,
    version: offer.entry.version,
    storedAt: offer.entry.storedAt,
  };
  const unavailableReason = offer.updateUnavailableReason ?? null;
  const available =
    unavailableReason === null && offer.choices.includes("update");

  const inPlace: UpdateInPlaceDestination = {
    action: "update",
    available,
    unavailableReason,
    id: offer.entry.id,
    name: offer.entry.name,
    origin: offer.entry.origin,
    currentVersion: offer.entry.version,
    version: offer.nextVersion,
    replacesOriginal: available,
    leavesOriginalUnchanged: !available,
  };

  const saveAsNew = evaluateSaveAsNew(offer, entries, proposedName);

  return {
    readOnly: true,
    original,
    inPlace,
    saveAsNew,
    unchangedOnSaveAsNew: `Saving as new leaves the original ${original.origin} belt "${original.name}" (version ${original.version}) unchanged.`,
    note: SUBMIT_CHECK_NOTE,
  };
}

function saveAsNewDestinationText(save: SaveAsNewDestination): ViewNode[] {
  if (save.status === "empty") {
    return [
      "Not entered yet (will save to origin ",
      el("code", {}, save.origin),
      " at version ",
      el("code", {}, save.version),
      ").",
    ];
  }
  return [
    el("code", {}, save.proposedName),
    " (origin: ",
    el("code", {}, save.origin),
    ", version: ",
    el("code", {}, save.version),
    ")",
  ];
}

function saveAsNewStatusText(save: SaveAsNewDestination): ViewNode[] {
  if (save.status === "empty") {
    return ["Enter a new name to check for destination collisions."];
  }
  if (save.status === "invalid") {
    return [
      el("strong", {}, "Invalid name: "),
      save.problem ?? "Invalid belt name.",
    ];
  }
  if (save.status === "same-as-original") {
    return [
      el("strong", {}, "Invalid name: "),
      save.problem ?? "New belt name must differ from the original.",
    ];
  }
  if (save.status === "collision" && save.collision) {
    return [
      el("strong", {}, "Collision: "),
      `a ${save.collision.origin} belt named "${save.collision.name}" (version ${save.collision.version}) already occupies this destination.`,
    ];
  }
  return [
    el("strong", {}, "Available: "),
    "no saved belt currently uses this name.",
  ];
}

/** Render destination comparison nodes suitable for embedding in a picker view. */
export function updateWritePreviewNodes(
  preview: UpdateWritePreview,
): ViewNode[] {
  const { original, inPlace, saveAsNew } = preview;
  const rows: ViewNode[] = [
    el(
      "tr",
      {},
      el("th", { scope: "row" }, "Original belt"),
      el("td", {}, el("code", {}, original.name)),
      el("td", {}, original.origin),
      el("td", {}, original.version),
      el("td", {}, "Current entry in library"),
    ),
    el(
      "tr",
      {},
      el("th", { scope: "row" }, "Update in place"),
      el("td", {}, el("code", {}, inPlace.name)),
      el("td", {}, inPlace.origin),
      el("td", {}, inPlace.available ? inPlace.version : "Unavailable"),
      el(
        "td",
        {},
        inPlace.available
          ? `Replaces original ${original.origin} belt "${original.name}" (${original.version} -> ${inPlace.version}).`
          : (inPlace.unavailableReason ??
              "In-place update is unavailable; original stays unchanged."),
      ),
    ),
    el(
      "tr",
      {},
      el("th", { scope: "row" }, "Save as new"),
      el(
        "td",
        {},
        saveAsNew.proposedName.length > 0
          ? el("code", {}, saveAsNew.proposedName)
          : "Not entered",
      ),
      el("td", {}, saveAsNew.origin),
      el("td", {}, saveAsNew.version),
      el(
        "td",
        {},
        ...saveAsNewStatusText(saveAsNew),
        " Leaves original unchanged.",
      ),
    ),
  ];

  const notes: ViewNode[] = [];
  if (saveAsNew.sameNameOtherOrigin.length > 0) {
    notes.push(
      el(
        "p",
        {},
        el("strong", {}, "Same name in another origin (not a collision): "),
        ...saveAsNew.sameNameOtherOrigin.flatMap((entry, index) => [
          ...(index > 0 ? [", "] : []),
          entry.origin,
          " belt ",
          el("code", {}, entry.name),
          ` (version ${entry.version})`,
        ]),
        `. Saving as new writes to origin "${saveAsNew.origin}", so it does not overwrite that entry.`,
      ),
    );
  }

  return [
    el(
      "section",
      { "aria-label": "Destination comparison" },
      el("h3", {}, "Compare destinations"),
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Option"),
            el("th", { scope: "col" }, "Name"),
            el("th", { scope: "col" }, "Origin"),
            el("th", { scope: "col" }, "Version"),
            el("th", { scope: "col" }, "Effect and status"),
          ),
        ),
        el("tbody", {}, ...rows),
      ),
      el(
        "dl",
        {},
        el("dt", {}, "Original belt"),
        el(
          "dd",
          {},
          el("code", {}, original.name),
          ` (${original.origin}, version ${original.version})`,
        ),
        el("dt", {}, "Save-as-new destination"),
        el("dd", {}, ...saveAsNewDestinationText(saveAsNew)),
      ),
      el("p", {}, preview.unchangedOnSaveAsNew),
      ...notes,
      el("p", {}, preview.note),
    ),
  ];
}

/** Render the update offer screen together with a live destination write preview. */
export function updateWritePreviewView(
  offer: BeltUpdateOffer,
  entries: readonly LibraryEntrySummary[],
  state: UpdateWritePreviewViewState = {},
): PickerView {
  const name = state.name ?? "";
  const requiresFreshOffer = state.requiresFreshOffer === true;
  const preview = buildUpdateWritePreview(offer, entries, name);
  const children: ViewNode[] = [el("h2", {}, "Update belt?")];

  if (offer.gained.length > 0) {
    children.push(el("p", {}, "Gained: ", offer.gained.join(", ")));
  }

  if (state.message !== undefined && state.message.length > 0) {
    children.push(el("p", { class: "error", role: "status" }, state.message));
  }

  children.push(
    ...updateWritePreviewNodes(preview),
    el(
      "label",
      {},
      "New belt name",
      el("input", {
        type: "text",
        name: "name",
        value: name,
        maxlength: "64",
        required: true,
      }),
    ),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: PREVIEW_DESTINATION_CHOICE,
        formnovalidate: true,
      },
      "Refresh preview",
    ),
    el(
      "button",
      { type: "submit", name: "choice", value: "save-as-new" },
      "Save as new",
    ),
    ...(offer.choices.includes("update")
      ? [
          el(
            "button",
            {
              type: "submit",
              name: "choice",
              value: "update",
              formnovalidate: true,
              ...(requiresFreshOffer ? { disabled: true } : {}),
            },
            "Update belt",
          ),
        ]
      : []),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "not-now",
        formnovalidate: true,
      },
      "Not now",
    ),
  );

  const announcement =
    state.message ??
    (preview.saveAsNew.status === "collision"
      ? (preview.saveAsNew.problem ?? null)
      : null);

  return {
    title: "Update belt",
    body: [actionForm(UPDATE_BELT_ACTION, {}, ...children)],
    announcement,
  };
}

/**
 * Refresh the write preview without writing, or submit through submitUpdateBelt
 * so all existing submit-time conflict checks stay enforced.
 */
export async function submitUpdateWithPreview(
  offer: BeltUpdateOffer,
  belt: Belt,
  values: ActionValues,
  entries: readonly LibraryEntrySummary[],
  library: BeltUpdateLibrary,
  options: UpdateWritePreviewSubmitOptions = {},
): Promise<UpdateWritePreviewSubmission> {
  const enteredName = one(values, "name") ?? "";
  const action = one(values, "action");
  const choice = one(values, "choice");

  if (action === UPDATE_BELT_ACTION && choice === PREVIEW_DESTINATION_CHOICE) {
    const currentEntries = options.listEntries
      ? await options.listEntries()
      : entries;
    const preview = buildUpdateWritePreview(offer, currentEntries, enteredName);
    const requiresFreshOffer = options.requiresFreshOffer === true;
    const previewMessage =
      preview.saveAsNew.problem ??
      `Preview refreshed for "${preview.saveAsNew.proposedName}".`;
    return {
      result: { status: "preview" },
      preview,
      requiresFreshOffer,
      view: updateWritePreviewView(offer, currentEntries, {
        name: enteredName,
        message: previewMessage,
        requiresFreshOffer,
      }),
    };
  }

  const submission = await submitUpdateBelt(offer, belt, values, library, {
    requiresFreshOffer: options.requiresFreshOffer,
  });
  const latestEntries = options.listEntries
    ? await options.listEntries()
    : entries;
  const shouldKeepName =
    submission.result.status === "changed" ||
    (choice === "save-as-new" && submission.result.status !== "saved");
  const displayName = shouldKeepName ? enteredName : "";
  const preview = buildUpdateWritePreview(offer, latestEntries, displayName);

  return {
    result: submission.result,
    preview,
    requiresFreshOffer: submission.requiresFreshOffer,
    view: updateWritePreviewView(offer, latestEntries, {
      name: displayName,
      message: messageFor(submission.result),
      requiresFreshOffer: submission.requiresFreshOffer,
    }),
  };
}

/** Read-only destination preview for answering a BeltUpdateOffer. */

import { createHash } from "node:crypto";
import {
  LibraryClaimReadError,
  type BeltOrigin,
  type DetailedLibraryListing,
  type LibraryEntry,
} from "../../core/src/belt-library.ts";
import { readBelt, type Belt } from "../../core/src/belt-reader.ts";
import type { LibraryIndividualReader } from "../../core/src/library-individual-read-reconciliation.ts";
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
  updateBeltItemSections,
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

type PreviewListing =
  | DetailedLibraryListing
  | {
      readonly entries: readonly LibraryEntrySummary[];
      readonly unreadable: readonly string[] | undefined;
    };

type PreviewSource = PreviewListing | readonly LibraryEntrySummary[];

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
  readonly currentVersion: string | null;
  readonly version: string;
  readonly replacesOriginal: boolean;
  readonly leavesOriginalUnchanged: boolean;
};

export type SaveAsNewNameStatus =
  | "empty"
  | "invalid"
  | "same-as-original"
  | "collision"
  | "unavailable"
  | "available";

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
  readonly requiresFreshOffer: boolean;
  /** The original as reviewed, even when the library has since changed. */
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
  /** Completed writes and cancellations retire the offer and return a confirmation instead. */
  preview: UpdateWritePreview | null;
  refreshWarning: string | null;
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

type PreviewState = {
  requiresFreshOffer?: boolean;
  nameIssue?: "name-taken" | "unavailable";
};

function evaluateSaveAsNew(
  offer: BeltUpdateOffer,
  listing: PreviewListing,
  proposedName: string,
  nameIssue: PreviewState["nameIssue"],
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
  const { entries } = listing;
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

  if (matchingSameOrigin || nameIssue === "name-taken") {
    return {
      ...base,
      status: "collision",
      problem: matchingSameOrigin
        ? `Destination collision: a ${SAVE_AS_NEW_ORIGIN} belt named "${proposedName}" (version ${matchingSameOrigin.version}) already exists.`
        : "That name was taken at submission. Entry details are unavailable.",
      destinationId,
      collision: matchingSameOrigin ? summarizeEntry(matchingSameOrigin) : null,
      sameNameOtherOrigin,
      canSubmit: false,
    };
  }

  // Both listing formats omit unreadable files from entries. Detailed
  // listings also separate records whose belt failed validation.
  const file = `${destinationId}.json`;
  const unreadable =
    listing.unreadable?.some(
      (item) => (typeof item === "string" ? item : item.file) === file,
    ) ||
    ("rejected" in listing &&
      listing.rejected.some((item) => item.file === file));
  if (unreadable || !listing.unreadable || nameIssue === "unavailable") {
    return {
      ...base,
      status: "unavailable",
      problem: unreadable
        ? "The saved destination could not be read. Choose another name or refresh the preview."
        : "Could not check whether this name is available. Refresh the preview to check the saved destination.",
      destinationId,
      collision: null,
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

function differsFromReview(
  current: LibraryEntrySummary,
  reviewed: LibraryEntry,
): boolean {
  return (
    current.version !== reviewed.version ||
    current.storedAt !== reviewed.storedAt ||
    ("text" in current && current.text !== reviewed.text)
  );
}

/**
 * Pass the full result of list() or listDetailed() to check a new name.
 * Readable entries alone can establish collisions but cannot prove absence.
 */
export function buildUpdateWritePreview(
  offer: BeltUpdateOffer,
  source: PreviewSource,
  proposedName = "",
  state: PreviewState = {},
): UpdateWritePreview {
  const original: UpdateOriginalDestination = {
    id: offer.entry.id,
    name: offer.entry.name,
    origin: offer.entry.origin,
    version: offer.entry.version,
    storedAt: offer.entry.storedAt,
  };
  const listing =
    "unreadable" in source
      ? source
      : { entries: source, unreadable: undefined };
  const current = listing.entries.find((entry) => entry.id === original.id);
  const requiresFreshOffer =
    state.requiresFreshOffer === true ||
    !current ||
    differsFromReview(current, offer.entry);

  const mode = original.origin === "imported" ? "portable" : "local";
  const reviewed = readBelt(offer.entry.text, mode);
  function destinationProblem(
    name: string,
    version: string,
    origin: BeltOrigin,
  ): string | null {
    if (!reviewed.ok) return "The reviewed belt could not be read.";
    // Use the compact representation that submission falls back to at the size limit.
    const text = JSON.stringify({
      ...reviewed.belt,
      name,
      version,
      items: offer.items,
    });
    const result = readBelt(text, origin === "imported" ? "portable" : "local");
    return result.ok
      ? null
      : messageFor({ status: "invalid", problems: result.problems });
  }

  const unavailableReason = requiresFreshOffer
    ? "Request a fresh update offer before updating in place."
    : (offer.updateUnavailableReason ??
      (!("text" in current)
        ? "Refresh the preview to check the original belt before updating in place."
        : destinationProblem(
            original.name,
            offer.nextVersion,
            original.origin,
          )));
  const available =
    unavailableReason === null && offer.choices.includes("update");

  const inPlace: UpdateInPlaceDestination = {
    action: "update",
    available,
    unavailableReason,
    id: offer.entry.id,
    name: offer.entry.name,
    origin: offer.entry.origin,
    currentVersion: current?.version ?? null,
    version: offer.nextVersion,
    replacesOriginal: available,
    leavesOriginalUnchanged: !available,
  };

  let saveAsNew = evaluateSaveAsNew(
    offer,
    listing,
    proposedName,
    state.nameIssue,
  );
  if (saveAsNew.canSubmit) {
    const problem = destinationProblem(
      proposedName,
      saveAsNew.version,
      saveAsNew.origin,
    );
    if (problem) {
      saveAsNew = {
        ...saveAsNew,
        status: "unavailable",
        problem,
        canSubmit: false,
      };
    }
  }

  return {
    readOnly: true,
    requiresFreshOffer,
    original,
    inPlace,
    saveAsNew,
    unchangedOnSaveAsNew: requiresFreshOffer
      ? `Saving as new does not write to the original ${original.origin} destination "${original.name}".`
      : `Saving as new leaves the original ${original.origin} belt "${original.name}" (version ${original.version}) unchanged.`,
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

function collisionText(entry: LibraryEntrySummary): ViewNode[] {
  return [
    el("strong", {}, "Collision: "),
    `a ${entry.origin} belt named "${entry.name}" (version ${entry.version}) already occupies this destination.`,
  ];
}

function saveAsNewStatusText(preview: UpdateWritePreview): ViewNode[] {
  const save = preview.saveAsNew;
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
      ...(save.collision && save.collision.id !== preview.original.id
        ? [" ", ...collisionText(save.collision)]
        : []),
    ];
  }
  if (save.status === "unavailable") {
    return [save.problem ?? "Name check unavailable."];
  }
  if (save.status === "collision") {
    if (!save.collision) {
      return [
        el("strong", {}, "Collision: "),
        save.problem ?? "Entry details unavailable.",
      ];
    }
    return collisionText(save.collision);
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
      el(
        "td",
        {},
        "Reviewed snapshot.",
        preview.requiresFreshOffer
          ? inPlace.currentVersion === null
            ? " Current library entry unavailable."
            : ` The library lists version ${inPlace.currentVersion}.`
          : "",
      ),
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
        ...saveAsNewStatusText(preview),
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
        el("dt", {}, "Original belt at review"),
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
  source: PreviewSource,
  state: UpdateWritePreviewViewState = {},
): PickerView {
  const preview = buildUpdateWritePreview(offer, source, state.name, state);
  return renderPreview(offer, preview, state.message);
}

function renderPreview(
  offer: BeltUpdateOffer,
  preview: UpdateWritePreview,
  message?: string,
): PickerView {
  const name = preview.saveAsNew.proposedName;
  const children: ViewNode[] = [el("h2", {}, "Update belt?")];

  if (offer.gained.length > 0) {
    children.push(el("p", {}, "Gained: ", offer.gained.join(", ")));
  }

  if (message) {
    children.push(el("p", { class: "error", role: "status" }, message));
  }

  children.push(
    ...updateWritePreviewNodes(preview),
    ...updateBeltItemSections(offer),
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
      {
        type: "submit",
        name: "choice",
        value: "save-as-new",
        ...(preview.saveAsNew.status === "unavailable"
          ? { disabled: true }
          : {}),
      },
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
              ...(!preview.inPlace.available ? { disabled: true } : {}),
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
    message ??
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
  _snapshot: PreviewSource,
  library: BeltUpdateLibrary & LibraryIndividualReader,
  options: UpdateWritePreviewSubmitOptions = {},
): Promise<UpdateWritePreviewSubmission> {
  const enteredName = one(values, "name") ?? "";
  const action = one(values, "action");
  const choice = one(values, "choice");

  const refreshing =
    action === UPDATE_BELT_ACTION && choice === PREVIEW_DESTINATION_CHOICE;
  let result: UpdateWritePreviewSubmission["result"] = { status: "preview" };
  let requiresFreshOffer = options.requiresFreshOffer === true;
  let refreshWarning: string | null = null;
  const state: PreviewState = {};
  if (!refreshing) {
    try {
      ({ result, requiresFreshOffer } = await submitUpdateBelt(
        offer,
        belt,
        values,
        library,
        { requiresFreshOffer },
      ));
    } catch (error) {
      if (
        choice !== "save-as-new" ||
        !(error instanceof LibraryClaimReadError)
      ) {
        throw error;
      }
      result = {
        status: "invalid",
        problems: ["The belt could not be saved under this name."],
      };
      state.nameIssue = "unavailable";
      refreshWarning = "The saved destination could not be read.";
    }
  }

  function addWarning(warning: string) {
    refreshWarning = refreshWarning ? `${refreshWarning} ${warning}` : warning;
  }

  // A read after submission cannot change the outcome of the write.
  let listing: readonly LibraryEntrySummary[] | undefined;
  if (result.status !== "not-saved" && options.listEntries) {
    try {
      listing = await options.listEntries();
    } catch {
      addWarning(
        "The full destination comparison is unavailable because the library listing could not be refreshed.",
      );
    }
  }

  if (
    result.status === "updated" ||
    result.status === "saved" ||
    result.status === "not-saved"
  ) {
    const message = messageFor(result);
    if (listing && result.status !== "not-saved") {
      const current = listing.find((entry) => entry.id === result.entry.id);
      if (current?.version !== result.entry.version) {
        refreshWarning =
          "The refreshed library listing does not show the written version.";
      }
    }
    return {
      result,
      requiresFreshOffer,
      preview: null,
      refreshWarning,
      view: {
        title: "Update belt",
        body: [
          el("p", { role: "status" }, message),
          ...(refreshWarning ? [el("p", {}, refreshWarning)] : []),
        ],
        announcement: message,
      },
    };
  }

  const keepName =
    refreshing || result.status === "changed" || choice === "save-as-new";
  const name = keepName ? enteredName : "";
  const latest: LibraryEntrySummary[] = [];
  state.requiresFreshOffer = requiresFreshOffer;
  if (result.status === "name-taken" && choice === "save-as-new") {
    state.nameIssue = "name-taken";
  }

  // A listing may lag behind a write or omit unreadable files. Only the
  // reviewed ID and the two IDs for the proposed name affect this comparison.
  async function refreshEntry(
    id: string,
    description: string,
  ): Promise<boolean> {
    try {
      const entry = await library.readOrThrow(id);
      if (entry) latest.push(entry);
      return true;
    } catch {
      addWarning(`The ${description} could not be refreshed.`);
      return false;
    }
  }

  // A change already observed in the listing also retires this offer.
  const original = listing?.find((entry) => entry.id === offer.entry.id);
  if (original && differsFromReview(original, offer.entry)) {
    state.requiresFreshOffer = true;
  }
  await refreshEntry(offer.entry.id, "original library entry");

  if (VALID_NAME.test(name)) {
    const savedId = beltId(SAVE_AS_NEW_ORIGIN, name);
    // Keep put's failure even if the claimant disappears before refresh.
    if (
      savedId !== offer.entry.id &&
      state.nameIssue !== "unavailable" &&
      !(await refreshEntry(savedId, "saved destination"))
    ) {
      state.nameIssue ??= "unavailable";
    }
    const importedId = beltId("imported", name);
    if (importedId !== offer.entry.id) {
      await refreshEntry(importedId, "same-name imported entry");
    }
  }

  const preview = buildUpdateWritePreview(
    offer,
    { entries: latest, unreadable: [] },
    name,
    state,
  );
  const message =
    result.status === "preview"
      ? (preview.saveAsNew.problem ?? `Preview refreshed for "${name}".`)
      : messageFor(result);
  return {
    result,
    preview,
    refreshWarning,
    requiresFreshOffer: preview.requiresFreshOffer,
    view: renderPreview(
      offer,
      preview,
      refreshWarning ? `${message} ${refreshWarning}` : message,
    ),
  };
}

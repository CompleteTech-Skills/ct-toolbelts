/** Read-only choice screen for a same-name belt in the other library origin. */

import type { LibraryEntry } from "../../core/src/belt-library.ts";
import { createHash } from "node:crypto";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
  type LibraryRevisionSelection,
} from "../../core/src/library-revision-selection.ts";
import {
  actionForm,
  el,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  createLibraryOriginInspectionView,
  LIBRARY_ORIGIN_INSPECT_ACTION,
  LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION,
  libraryOriginInspectionRoute,
} from "./library-origin-inspection.ts";

export const LIBRARY_ORIGIN_SELECT_ACTION = "library-origin-select";
export const LIBRARY_ORIGIN_CANCEL_ACTION = "library-origin-cancel";

export type LibraryOriginSelectionResult =
  | { status: "selected"; entry: LibraryEntry; view: PickerView }
  | { status: "cancelled"; view: PickerView }
  | { status: "review"; view: PickerView };

function one(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function textDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function matchesDisplayedEntry(
  entry: LibraryEntry,
  displayed: Omit<LibraryEntry, "text"> & { textSha256: string },
): boolean {
  return (
    entry.id === displayed.id &&
    entry.origin === displayed.origin &&
    entry.storedAt === displayed.storedAt &&
    entry.name === displayed.name &&
    entry.version === displayed.version &&
    textDigest(entry.text) === displayed.textSha256
  );
}

function originName(origin: LibraryEntry["origin"]): string {
  return origin === "saved" ? "Saved copy" : "Imported copy";
}

function entryDetails(entry: LibraryEntry): ViewNode {
  return el(
    "p",
    {},
    `${originName(entry.origin)}: `,
    el("strong", {}, entry.name),
    `, version ${entry.version}`,
  );
}

function viewFor(
  selected: LibraryEntry,
  result: LibraryRevisionSelection,
  message: string | null = null,
  choices: readonly LibraryEntry[] = [],
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      result.status === "alternative"
        ? "The selected copy is no longer available. Choose whether to use the other copy."
        : "Review the current library state before choosing a copy.",
    ),
    el("h2", {}, "Original selection"),
    entryDetails(selected),
  ];
  if (message !== null) body.push(el("p", { class: "error" }, message));

  if (result.status === "alternative") {
    const candidate = result.alternative;
    body.push(
      el("h2", {}, "Available copy"),
      entryDetails(candidate),
      libraryOriginInspectionRoute(selected),
      libraryOriginInspectionRoute(candidate),
      actionForm(
        LIBRARY_ORIGIN_SELECT_ACTION,
        {
          originalMissing: "yes",
          candidateId: candidate.id,
          candidateOrigin: candidate.origin,
          candidateStoredAt: candidate.storedAt,
          candidateName: candidate.name,
          candidateVersion: candidate.version,
          candidateTextSha256: textDigest(candidate.text),
        },
        el("button", { type: "submit" }, `Use ${originName(candidate.origin)}`),
      ),
    );
  } else if (result.status === "unchanged" || result.status === "revised") {
    body.push(
      el(
        "p",
        {},
        result.status === "revised"
          ? "The original copy is available again and has changed."
          : "The original copy is available again.",
      ),
      entryDetails(result.entry),
      libraryOriginInspectionRoute(result.entry),
    );
  } else if (result.status === "incomplete") {
    body.push(
      el(
        "p",
        { class: "error" },
        result.reason === "read-failed"
          ? "The library could not be read. Refresh before choosing a copy."
          : "Some library records could not be read. Refresh before choosing a copy.",
      ),
    );
  } else {
    body.push(
      el("p", { class: "error" }, "Neither copy is currently available."),
    );
  }
  if (choices.length > 0 && result.status !== "incomplete") {
    body.push(el("h2", {}, "Same-name choices"));
    for (const choice of choices) {
      body.push(
        entryDetails(choice),
        libraryOriginInspectionRoute(choice),
        actionForm(
          LIBRARY_ORIGIN_SELECT_ACTION,
          {
            originalMissing: result.status === "alternative" ? "yes" : "no",
            candidateId: choice.id,
            candidateOrigin: choice.origin,
            candidateStoredAt: choice.storedAt,
            candidateName: choice.name,
            candidateVersion: choice.version,
            candidateTextSha256: textDigest(choice.text),
          },
          el(
            "button",
            { type: "submit" },
            `Choose ${originName(choice.origin)}`,
          ),
        ),
      );
    }
  }
  body.push(
    actionForm(
      LIBRARY_ORIGIN_CANCEL_ACTION,
      {},
      el("button", { type: "submit" }, "Cancel"),
    ),
  );
  return { title: "Choose a library copy", body, announcement: message };
}

function update(view: PickerView) {
  return renderUpdate(view);
}

/** Build a form screen that rechecks the exact displayed entry before returning it. */
export function createLibraryOriginSelectionScreen(
  selected: LibraryEntry,
  library: LibraryRevisionReader,
): PickerHandlers & {
  submit(values: ActionValues): Promise<LibraryOriginSelectionResult>;
} {
  if (!selected || typeof selected !== "object") {
    throw new TypeError("A selected library entry is required");
  }
  if (!library || typeof library.list !== "function") {
    throw new TypeError("A library reader is required");
  }

  async function snapshot() {
    try {
      const listing = await library.list();
      const latest = await reconcileLibraryRevisionSelection(selected, {
        list: async () => listing,
      });
      return {
        latest,
        choices: listing.entries.filter(
          (entry) => entry.name === selected.name,
        ),
      };
    } catch {
      const latest: LibraryRevisionSelection = {
        status: "incomplete",
        reason: "read-failed",
        unreadable: [],
      };
      return { latest, choices: [] };
    }
  }

  async function currentView(
    message: string | null = null,
  ): Promise<PickerView> {
    const { latest, choices } = await snapshot();
    return viewFor(selected, latest, message, choices);
  }

  let inspectionSnapshot: readonly LibraryEntry[] | null = null;

  async function submit(
    values: ActionValues,
  ): Promise<LibraryOriginSelectionResult> {
    const action = one(values, "action");
    if (action === LIBRARY_ORIGIN_CANCEL_ACTION) {
      return {
        status: "cancelled",
        view: {
          title: "Choose a library copy",
          body: ["No copy selected."],
          announcement: "No copy selected.",
        },
      };
    }
    const { latest, choices } = await snapshot();
    const displayed: Omit<LibraryEntry, "text"> & { textSha256: string } = {
      id: one(values, "candidateId") ?? "",
      origin: one(values, "candidateOrigin") === "saved" ? "saved" : "imported",
      storedAt: one(values, "candidateStoredAt") ?? "",
      name: one(values, "candidateName") ?? "",
      version: one(values, "candidateVersion") ?? "",
      textSha256: one(values, "candidateTextSha256") ?? "",
    };
    const checkedChoice =
      latest.status === "incomplete"
        ? undefined
        : choices.find((entry) => entry.id === displayed.id);
    const originalMissing = one(values, "originalMissing");
    if (
      action === LIBRARY_ORIGIN_SELECT_ACTION &&
      (originalMissing === "no" ||
        (originalMissing === "yes" && latest.status === "alternative")) &&
      checkedChoice &&
      matchesDisplayedEntry(checkedChoice, displayed)
    ) {
      const view: PickerView = {
        title: "Library copy selected",
        body: [entryDetails(checkedChoice)],
        announcement: `Selected ${originName(checkedChoice.origin)}.`,
      };
      return { status: "selected", entry: checkedChoice, view };
    }
    const message =
      latest.status === "incomplete"
        ? "The library could not be fully checked. No copy was selected."
        : "The library changed during review. Check the current copy and submit again.";
    return {
      status: "review",
      view: viewFor(selected, latest, message, choices),
    };
  }

  async function action(values: ActionValues) {
    const name = one(values, "name") ?? selected.name;
    if (one(values, "action") === LIBRARY_ORIGIN_INSPECT_ACTION) {
      try {
        const listing = await library.list();
        inspectionSnapshot = listing.entries.filter(
          (entry) => entry.name === name,
        );
      } catch {
        inspectionSnapshot = [];
      }
      return update(await createLibraryOriginInspectionView(library, name));
    }
    if (one(values, "action") === LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION) {
      let message: string | null = null;
      try {
        const listing = await library.list();
        const now = listing.entries.filter((entry) => entry.name === name);
        const changed =
          inspectionSnapshot === null ||
          listing.unreadable.length > 0 ||
          now.length !== inspectionSnapshot.length ||
          inspectionSnapshot.some((before) => {
            const after = now.find((entry) => entry.origin === before.origin);
            return (
              !after ||
              after.id !== before.id ||
              after.storedAt !== before.storedAt ||
              after.version !== before.version ||
              after.text !== before.text
            );
          });
        if (changed) {
          message = listing.unreadable.length
            ? "A library copy became unreadable during inspection. Choices were refreshed."
            : "A library copy was replaced or changed during inspection. Choices were refreshed.";
        }
      } catch {
        message =
          "The library became unreadable during inspection. Refresh the choices.";
      }
      inspectionSnapshot = null;
      return update(await currentView(message));
    }
    return update((await submit(values)).view);
  }

  return {
    page: async () => renderPage(await currentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    submit,
    actions: {
      [LIBRARY_ORIGIN_SELECT_ACTION]: action,
      [LIBRARY_ORIGIN_CANCEL_ACTION]: action,
      [LIBRARY_ORIGIN_INSPECT_ACTION]: action,
      [LIBRARY_ORIGIN_INSPECTION_RETURN_ACTION]: action,
    },
  };
}

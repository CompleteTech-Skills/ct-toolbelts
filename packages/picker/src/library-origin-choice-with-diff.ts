import { createHash } from "node:crypto";
import type { LibraryEntry } from "../../core/src/belt-library.ts";
import type { LibraryRevisionReader } from "../../core/src/library-revision-selection.ts";
import {
  createLibraryOriginSelectionScreen,
  LIBRARY_ORIGIN_SELECT_ACTION,
} from "./library-origin-selection-screen.ts";
import {
  compareSameLabelLibraryCopiesForPicker,
  type LibrarySameLabelCopyComparison,
} from "./library-same-label-copy-picker.ts";
import {
  actionForm,
  el,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";

export const LIBRARY_ORIGIN_CHOICE_ACTION = "library-origin-choice";
export const LIBRARY_ORIGIN_CHOICE_BACK_ACTION = "library-origin-choice-back";

export type LibraryOriginChoiceResult =
  | { status: "selected"; entry: LibraryEntry; view: PickerView }
  | { status: "review"; view: PickerView }
  | { status: "cancelled"; view: PickerView };

function one(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function digest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Compare same-label copies and bind each selection to its reviewed record. */
export function createLibraryOriginChoiceWithDiff(
  name: string,
  library: LibraryRevisionReader,
): PickerHandlers & {
  submit(values: ActionValues): Promise<LibraryOriginChoiceResult>;
} {
  if (!name) throw new TypeError("A library belt name is required");
  if (!library || typeof library.list !== "function") {
    throw new TypeError("A library reader is required");
  }

  async function comparison(): Promise<{
    result: LibrarySameLabelCopyComparison;
    entries: readonly LibraryEntry[];
    unreadable: readonly string[];
  }> {
    const listing = await library.list();
    const entries = listing.entries.filter((entry) => entry.name === name);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const result = await compareSameLabelLibraryCopiesForPicker(
      { get: async (id) => byId.get(id) },
      name,
    );
    return { result, entries, unreadable: listing.unreadable };
  }

  async function currentView(message?: string): Promise<PickerView> {
    try {
      const snapshot = await comparison();
      const body = [...snapshot.result.view.body];
      if (message) body.unshift(el("p", { class: "error" }, message));
      if (snapshot.unreadable.length > 0) {
        body.unshift(
          el(
            "p",
            { class: "error" },
            "Some library records are unreadable. Refresh the comparison before choosing.",
          ),
        );
      }
      for (const origin of ["saved", "imported"] as const) {
        const entry = snapshot.entries.find(
          (candidate) => candidate.origin === origin,
        );
        if (!entry) continue;
        body.push(
          actionForm(
            LIBRARY_ORIGIN_CHOICE_ACTION,
            {
              candidateId: entry.id,
              candidateOrigin: entry.origin,
              candidateStoredAt: entry.storedAt,
              candidateName: entry.name,
              candidateVersion: entry.version,
              candidateTextSha256: digest(entry.text),
            },
            el(
              "button",
              { type: "submit" },
              `Choose ${origin} copy (${entry.name} ${entry.version})`,
            ),
          ),
        );
      }
      body.push(
        actionForm(
          LIBRARY_ORIGIN_CHOICE_BACK_ACTION,
          {},
          el("button", { type: "submit" }, "Back to copy comparison"),
        ),
      );
      return { ...snapshot.result.view, body };
    } catch {
      return {
        title: `Compare copies: ${name}`,
        body: [
          el(
            "p",
            { class: "error" },
            "The library could not be read. Refresh the comparison before choosing.",
          ),
        ],
        announcement: "The library could not be read.",
      };
    }
  }

  async function submit(
    values: ActionValues,
  ): Promise<LibraryOriginChoiceResult> {
    const action = one(values, "action");
    if (action === LIBRARY_ORIGIN_CHOICE_BACK_ACTION) {
      return { status: "cancelled", view: await currentView() };
    }

    try {
      const snapshot = await comparison();
      const id = one(values, "candidateId");
      const candidate = snapshot.entries.find((entry) => entry.id === id);
      const valid =
        action === LIBRARY_ORIGIN_CHOICE_ACTION &&
        snapshot.unreadable.length === 0 &&
        candidate !== undefined &&
        candidate.origin === one(values, "candidateOrigin") &&
        candidate.storedAt === one(values, "candidateStoredAt") &&
        candidate.name === one(values, "candidateName") &&
        candidate.version === one(values, "candidateVersion") &&
        digest(candidate.text) === one(values, "candidateTextSha256");
      if (valid) {
        const confirmed = await createLibraryOriginSelectionScreen(
          candidate,
          library,
        ).submit({
          action: [LIBRARY_ORIGIN_SELECT_ACTION],
          originalMissing: ["no"],
          candidateId: [candidate.id],
          candidateOrigin: [candidate.origin],
          candidateStoredAt: [candidate.storedAt],
          candidateName: [candidate.name],
          candidateVersion: [candidate.version],
          candidateTextSha256: [digest(candidate.text)],
        });
        if (confirmed.status === "selected") return confirmed;
        return {
          status: "review",
          view: await currentView(
            "A library copy changed during review. The comparison has been refreshed; review it before choosing.",
          ),
        };
      }
      return {
        status: "review",
        view: await currentView(
          "A library copy changed during review. The comparison has been refreshed; review it before choosing.",
        ),
      };
    } catch {
      return {
        status: "review",
        view: await currentView(
          "The library could not be checked. Refresh the comparison before choosing.",
        ),
      };
    }
  }

  async function action(values: ActionValues) {
    return renderUpdate((await submit(values)).view);
  }

  return {
    page: async () => renderPage(await currentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    submit,
    actions: {
      [LIBRARY_ORIGIN_CHOICE_ACTION]: action,
      [LIBRARY_ORIGIN_CHOICE_BACK_ACTION]: action,
    },
  };
}

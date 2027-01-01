/** Companion controller connecting origin selection with metadata delta review. */

import { createHash } from "node:crypto";
import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
  compareLibraryOriginMetadataDelta,
  type LibraryMetadataDelta,
  type LibraryOriginMetadataDelta,
} from "../../core/src/library-origin-metadata-delta.ts";
import type { LibraryRevisionReader } from "../../core/src/library-revision-selection.ts";
import {
  createLibraryOriginSelectionScreen,
  LIBRARY_ORIGIN_CANCEL_ACTION,
  LIBRARY_ORIGIN_SELECT_ACTION,
} from "./library-origin-selection-screen.ts";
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

export const LIBRARY_ORIGIN_INSPECT_DIFF_ACTION = "library-origin-inspect-diff";
export const LIBRARY_ORIGIN_BACK_ACTION = "library-origin-back";
export { LIBRARY_ORIGIN_CANCEL_ACTION, LIBRARY_ORIGIN_SELECT_ACTION };

export type LibraryOriginPairSnapshot = {
  savedId: string;
  savedOrigin: "saved";
  savedStoredAt: string;
  savedName: string;
  savedVersion: string;
  savedTextSha256: string;
  importedId: string;
  importedOrigin: "imported";
  importedStoredAt: string;
  importedName: string;
  importedVersion: string;
  importedTextSha256: string;
};

export type LibraryOriginDifferenceChooserResult =
  | {
      status: "inspecting";
      delta: LibraryOriginMetadataDelta;
      pair: LibraryOriginPairSnapshot;
      view: PickerView;
    }
  | {
      status: "review";
      invalidated: boolean;
      reason: string | null;
      pair: LibraryOriginPairSnapshot | null;
      view: PickerView;
    }
  | {
      status: "selected";
      entry: LibraryEntry;
      origin: LibraryEntry["origin"];
      textSha256: string;
      view: PickerView;
    }
  | {
      status: "cancelled";
      view: PickerView;
    };

type EntryFingerprint = {
  id: string;
  origin: LibraryEntry["origin"];
  storedAt: string;
  name: string;
  version: string;
  textSha256: string;
};

type PairReadState =
  | {
      status: "pair";
      saved: LibraryEntry;
      imported: LibraryEntry;
      pair: LibraryOriginPairSnapshot;
    }
  | {
      status: "incomplete";
      reason: "read-failed" | "unreadable-records";
      unreadable: readonly string[];
    }
  | {
      status: "single-or-missing";
      entries: readonly LibraryEntry[];
    };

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

function originLabel(origin: LibraryEntry["origin"]): string {
  return origin === "saved" ? "Saved copy" : "Imported copy";
}

function snapshotPair(
  saved: LibraryEntry,
  imported: LibraryEntry,
): LibraryOriginPairSnapshot {
  return {
    savedId: saved.id,
    savedOrigin: "saved",
    savedStoredAt: saved.storedAt,
    savedName: saved.name,
    savedVersion: saved.version,
    savedTextSha256: textDigest(saved.text),
    importedId: imported.id,
    importedOrigin: "imported",
    importedStoredAt: imported.storedAt,
    importedName: imported.name,
    importedVersion: imported.version,
    importedTextSha256: textDigest(imported.text),
  };
}

function pairHidden(pair: LibraryOriginPairSnapshot): Record<string, string> {
  return {
    savedId: pair.savedId,
    savedOrigin: pair.savedOrigin,
    savedStoredAt: pair.savedStoredAt,
    savedName: pair.savedName,
    savedVersion: pair.savedVersion,
    savedTextSha256: pair.savedTextSha256,
    importedId: pair.importedId,
    importedOrigin: pair.importedOrigin,
    importedStoredAt: pair.importedStoredAt,
    importedName: pair.importedName,
    importedVersion: pair.importedVersion,
    importedTextSha256: pair.importedTextSha256,
  };
}

function candidateHidden(entry: LibraryEntry): Record<string, string> {
  return {
    candidateId: entry.id,
    candidateOrigin: entry.origin,
    candidateStoredAt: entry.storedAt,
    candidateName: entry.name,
    candidateVersion: entry.version,
    candidateTextSha256: textDigest(entry.text),
  };
}

function parseSubmittedPair(
  values: ActionValues,
): LibraryOriginPairSnapshot | null {
  const savedId = one(values, "savedId");
  const savedOrigin = one(values, "savedOrigin");
  const savedStoredAt = one(values, "savedStoredAt");
  const savedName = one(values, "savedName");
  const savedVersion = one(values, "savedVersion");
  const savedTextSha256 = one(values, "savedTextSha256");
  const importedId = one(values, "importedId");
  const importedOrigin = one(values, "importedOrigin");
  const importedStoredAt = one(values, "importedStoredAt");
  const importedName = one(values, "importedName");
  const importedVersion = one(values, "importedVersion");
  const importedTextSha256 = one(values, "importedTextSha256");
  if (
    savedId === null ||
    savedOrigin !== "saved" ||
    savedStoredAt === null ||
    savedName === null ||
    savedVersion === null ||
    savedTextSha256 === null ||
    importedId === null ||
    importedOrigin !== "imported" ||
    importedStoredAt === null ||
    importedName === null ||
    importedVersion === null ||
    importedTextSha256 === null
  ) {
    return null;
  }
  return {
    savedId,
    savedOrigin,
    savedStoredAt,
    savedName,
    savedVersion,
    savedTextSha256,
    importedId,
    importedOrigin,
    importedStoredAt,
    importedName,
    importedVersion,
    importedTextSha256,
  };
}

function parseSubmittedCandidate(
  values: ActionValues,
): EntryFingerprint | null {
  const id = one(values, "candidateId");
  const origin = one(values, "candidateOrigin");
  const storedAt = one(values, "candidateStoredAt");
  const name = one(values, "candidateName");
  const version = one(values, "candidateVersion");
  const textSha256 = one(values, "candidateTextSha256");
  if (
    id === null ||
    (origin !== "saved" && origin !== "imported") ||
    storedAt === null ||
    name === null ||
    version === null ||
    textSha256 === null
  ) {
    return null;
  }
  return { id, origin, storedAt, name, version, textSha256 };
}

function matchesPair(
  current: LibraryOriginPairSnapshot,
  submitted: LibraryOriginPairSnapshot,
): boolean {
  return (
    current.savedId === submitted.savedId &&
    current.savedOrigin === submitted.savedOrigin &&
    current.savedStoredAt === submitted.savedStoredAt &&
    current.savedName === submitted.savedName &&
    current.savedVersion === submitted.savedVersion &&
    current.savedTextSha256 === submitted.savedTextSha256 &&
    current.importedId === submitted.importedId &&
    current.importedOrigin === submitted.importedOrigin &&
    current.importedStoredAt === submitted.importedStoredAt &&
    current.importedName === submitted.importedName &&
    current.importedVersion === submitted.importedVersion &&
    current.importedTextSha256 === submitted.importedTextSha256
  );
}

function matchesEntry(
  entry: LibraryEntry,
  fingerprint: EntryFingerprint,
): boolean {
  return (
    entry.id === fingerprint.id &&
    entry.origin === fingerprint.origin &&
    entry.storedAt === fingerprint.storedAt &&
    entry.name === fingerprint.name &&
    entry.version === fingerprint.version &&
    textDigest(entry.text) === fingerprint.textSha256
  );
}

function hasAnyPairKey(values: ActionValues): boolean {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return false;
  }
  return (
    Object.hasOwn(values, "savedId") || Object.hasOwn(values, "importedId")
  );
}

async function readPairState(
  name: string,
  library: LibraryRevisionReader,
): Promise<PairReadState> {
  let listing: Awaited<ReturnType<LibraryRevisionReader["list"]>>;
  try {
    listing = await library.list();
  } catch {
    return { status: "incomplete", reason: "read-failed", unreadable: [] };
  }
  if (listing.unreadable.length > 0) {
    return {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: [...listing.unreadable],
    };
  }
  const sameName = listing.entries.filter((entry) => entry.name === name);
  const saved = sameName.find((entry) => entry.origin === "saved");
  const imported = sameName.find((entry) => entry.origin === "imported");
  if (saved && imported) {
    return {
      status: "pair",
      saved,
      imported,
      pair: snapshotPair(saved, imported),
    };
  }
  return { status: "single-or-missing", entries: sameName };
}

function entrySummary(entry: LibraryEntry): ViewNode {
  return el(
    "p",
    {},
    `${originLabel(entry.origin)}: `,
    el("strong", {}, entry.name),
    `, version ${entry.version}`,
  );
}

function formatValue(value: unknown): string {
  if (value === undefined) return "(absent)";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function renderDeltaRow(difference: LibraryMetadataDelta): ViewNode {
  const details: ViewNode[] = [
    el("strong", {}, difference.field),
    ` (${difference.kind}): `,
  ];
  if (difference.kind === "added") {
    details.push(`imported ${formatValue(difference.imported)}`);
  } else if (difference.kind === "removed") {
    details.push(`saved ${formatValue(difference.saved)}`);
  } else {
    details.push(
      `saved ${formatValue(difference.saved)} vs imported ${formatValue(difference.imported)}`,
    );
  }
  if (difference.added && difference.added.length > 0) {
    details.push(`; added: ${difference.added.join(", ")}`);
  }
  if (difference.removed && difference.removed.length > 0) {
    details.push(`; removed: ${difference.removed.join(", ")}`);
  }
  return el("li", {}, ...details);
}

function cancelForm(): ViewNode {
  return actionForm(
    LIBRARY_ORIGIN_CANCEL_ACTION,
    {},
    el("button", { type: "submit" }, "Cancel"),
  );
}

function renderIncompleteView(
  reason: "read-failed" | "unreadable-records",
  message: string | null = null,
): PickerView {
  const text =
    message ??
    (reason === "read-failed"
      ? "The library could not be read. Refresh before inspecting or choosing a copy."
      : "Some library records could not be read. Refresh before inspecting or choosing a copy.");
  return {
    title: "Compare library copies",
    body: [el("p", { class: "error" }, text), cancelForm()],
    announcement: text,
  };
}

function renderReviewView(
  saved: LibraryEntry,
  imported: LibraryEntry,
  pair: LibraryOriginPairSnapshot,
  message: string | null = null,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Both saved and imported copies share this name. Inspect metadata differences before choosing a copy.",
    ),
  ];
  if (message !== null) {
    body.push(el("p", { class: "error" }, message));
  }
  body.push(
    el("h2", {}, "Copies to compare"),
    entrySummary(saved),
    entrySummary(imported),
    actionForm(
      LIBRARY_ORIGIN_INSPECT_DIFF_ACTION,
      pairHidden(pair),
      el("button", { type: "submit" }, "Inspect metadata differences"),
    ),
    cancelForm(),
  );
  return {
    title: "Compare library copies",
    body,
    announcement: message,
  };
}

function renderComparisonView(
  delta: LibraryOriginMetadataDelta,
  pair: LibraryOriginPairSnapshot,
): PickerView {
  const body: ViewNode[] = [
    el("h2", {}, "Reviewed pair"),
    entrySummary(delta.saved),
    entrySummary(delta.imported),
  ];

  if (delta.status === "unreadable") {
    body.push(
      el(
        "p",
        { class: "error" },
        "One or both copies have unreadable content. No copy can be selected.",
      ),
    );
    if (delta.problems.saved.length > 0) {
      body.push(
        el("h3", {}, "Saved copy problems"),
        el(
          "ul",
          {},
          ...delta.problems.saved.map((problem) => el("li", {}, problem)),
        ),
      );
    }
    if (delta.problems.imported.length > 0) {
      body.push(
        el("h3", {}, "Imported copy problems"),
        el(
          "ul",
          {},
          ...delta.problems.imported.map((problem) => el("li", {}, problem)),
        ),
      );
    }
  } else {
    if (delta.status === "same") {
      body.push(el("p", {}, "Parsed metadata is identical for both copies."));
    } else if (delta.status === "ambiguous") {
      body.push(
        el(
          "p",
          { class: "error" },
          "Ambiguous skill commit differences detected. Review carefully before choosing.",
        ),
        el(
          "ul",
          {},
          ...delta.ambiguousSkills.map((location) => el("li", {}, location)),
        ),
      );
    }
    if (delta.differences.length > 0) {
      body.push(
        el("h3", {}, "Metadata differences"),
        el("ul", {}, ...delta.differences.map(renderDeltaRow)),
      );
    }
    const baseHidden = pairHidden(pair);
    body.push(
      actionForm(
        LIBRARY_ORIGIN_SELECT_ACTION,
        { ...baseHidden, ...candidateHidden(delta.saved) },
        el("button", { type: "submit" }, "Use Saved copy"),
      ),
      actionForm(
        LIBRARY_ORIGIN_SELECT_ACTION,
        { ...baseHidden, ...candidateHidden(delta.imported) },
        el("button", { type: "submit" }, "Use Imported copy"),
      ),
    );
  }

  body.push(
    actionForm(
      LIBRARY_ORIGIN_BACK_ACTION,
      pairHidden(pair),
      el("button", { type: "submit" }, "Back"),
    ),
    cancelForm(),
  );

  return {
    title: "Metadata differences",
    body,
    announcement:
      delta.status === "unreadable"
        ? "One or both copies have unreadable content."
        : delta.status === "ambiguous"
          ? "Ambiguous skill differences found."
          : delta.status === "same"
            ? "Parsed metadata is identical."
            : `${delta.differences.length} metadata difference${delta.differences.length === 1 ? "" : "s"} found.`,
  };
}

/** Build a companion controller that lets readers inspect metadata deltas before choosing. */
export function createLibraryOriginDifferenceChooser(
  selected: LibraryEntry,
  library: LibraryRevisionReader,
): PickerHandlers & {
  submit(values: ActionValues): Promise<LibraryOriginDifferenceChooserResult>;
} {
  if (!selected || typeof selected !== "object") {
    throw new TypeError("A selected library entry is required");
  }
  if (!library || typeof library.list !== "function") {
    throw new TypeError("A library reader is required");
  }

  const selectionScreen = createLibraryOriginSelectionScreen(selected, library);

  async function page(): Promise<string> {
    const state = await readPairState(selected.name, library);
    if (state.status === "incomplete") {
      return renderPage(renderIncompleteView(state.reason));
    }
    if (state.status === "pair") {
      return renderPage(
        renderReviewView(state.saved, state.imported, state.pair),
      );
    }
    return selectionScreen.page();
  }

  async function submit(
    values: ActionValues,
  ): Promise<LibraryOriginDifferenceChooserResult> {
    const action = one(values, "action");
    if (action === LIBRARY_ORIGIN_CANCEL_ACTION) {
      const cancelled = await selectionScreen.submit(values);
      return { status: "cancelled", view: cancelled.view };
    }

    if (action === LIBRARY_ORIGIN_SELECT_ACTION && !hasAnyPairKey(values)) {
      const fallback = await selectionScreen.submit(values);
      if (fallback.status === "selected") {
        return {
          status: "selected",
          entry: fallback.entry,
          origin: fallback.entry.origin,
          textSha256: textDigest(fallback.entry.text),
          view: fallback.view,
        };
      }
      if (fallback.status === "cancelled") {
        return { status: "cancelled", view: fallback.view };
      }
      return {
        status: "review",
        invalidated: true,
        reason: fallback.view.announcement,
        pair: null,
        view: fallback.view,
      };
    }

    const submittedPair = parseSubmittedPair(values);
    const state = await readPairState(selected.name, library);

    if (state.status === "incomplete") {
      const reason =
        state.reason === "read-failed"
          ? "The library could not be read. Comparison invalidated; refresh before choosing a copy."
          : "Some library records could not be read. Comparison invalidated; refresh before choosing a copy.";
      return {
        status: "review",
        invalidated: true,
        reason,
        pair: null,
        view: renderIncompleteView(state.reason, reason),
      };
    }

    if (state.status !== "pair") {
      const reason =
        "One or both copies are no longer available. Comparison invalidated.";
      return {
        status: "review",
        invalidated: true,
        reason,
        pair: null,
        view: {
          title: "Compare library copies",
          body: [el("p", { class: "error" }, reason), cancelForm()],
          announcement: reason,
        },
      };
    }

    if (!submittedPair || !matchesPair(state.pair, submittedPair)) {
      const reason =
        "One or both copies changed during review (even if the version label stayed the same). Inspect metadata differences again.";
      return {
        status: "review",
        invalidated: true,
        reason,
        pair: state.pair,
        view: renderReviewView(state.saved, state.imported, state.pair, reason),
      };
    }

    if (action === LIBRARY_ORIGIN_BACK_ACTION) {
      return {
        status: "review",
        invalidated: false,
        reason: null,
        pair: state.pair,
        view: renderReviewView(state.saved, state.imported, state.pair),
      };
    }

    if (action === LIBRARY_ORIGIN_INSPECT_DIFF_ACTION) {
      const delta = compareLibraryOriginMetadataDelta(
        state.saved,
        state.imported,
      );
      return {
        status: "inspecting",
        delta,
        pair: state.pair,
        view: renderComparisonView(delta, state.pair),
      };
    }

    if (action === LIBRARY_ORIGIN_SELECT_ACTION) {
      const candidate = parseSubmittedCandidate(values);
      const delta = compareLibraryOriginMetadataDelta(
        state.saved,
        state.imported,
      );
      if (delta.status === "unreadable") {
        const reason =
          "One or both copies have unreadable content. No copy was selected.";
        return {
          status: "review",
          invalidated: true,
          reason,
          pair: state.pair,
          view: renderReviewView(
            state.saved,
            state.imported,
            state.pair,
            reason,
          ),
        };
      }
      const chosen =
        candidate && matchesEntry(state.saved, candidate)
          ? state.saved
          : candidate && matchesEntry(state.imported, candidate)
            ? state.imported
            : null;
      if (!chosen) {
        const reason =
          "The chosen copy did not match the reviewed pair. No copy was selected.";
        return {
          status: "review",
          invalidated: true,
          reason,
          pair: state.pair,
          view: renderReviewView(
            state.saved,
            state.imported,
            state.pair,
            reason,
          ),
        };
      }

      // Reuse library-origin-selection-screen to finalize the exact reviewed entry.
      const opposite = chosen.origin === "saved" ? state.imported : state.saved;
      const singleEntryReader: LibraryRevisionReader = {
        async list() {
          return { entries: [chosen], unreadable: [] };
        },
      };
      const verified = await createLibraryOriginSelectionScreen(
        opposite,
        singleEntryReader,
      ).submit(values);
      if (verified.status === "selected") {
        return {
          status: "selected",
          entry: verified.entry,
          origin: verified.entry.origin,
          textSha256: textDigest(verified.entry.text),
          view: verified.view,
        };
      }
      const reason =
        "The chosen copy could not be verified against the reviewed pair.";
      return {
        status: "review",
        invalidated: true,
        reason,
        pair: state.pair,
        view: renderReviewView(state.saved, state.imported, state.pair, reason),
      };
    }

    return {
      status: "review",
      invalidated: true,
      reason: "Unknown action. Inspect metadata differences again.",
      pair: state.pair,
      view: renderReviewView(
        state.saved,
        state.imported,
        state.pair,
        "Unknown action. Inspect metadata differences again.",
      ),
    };
  }

  return {
    page,
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    submit,
    actions: {
      [LIBRARY_ORIGIN_INSPECT_DIFF_ACTION]: async (values) =>
        renderUpdate((await submit(values)).view),
      [LIBRARY_ORIGIN_BACK_ACTION]: async (values) =>
        renderUpdate((await submit(values)).view),
      [LIBRARY_ORIGIN_SELECT_ACTION]: async (values) =>
        renderUpdate((await submit(values)).view),
      [LIBRARY_ORIGIN_CANCEL_ACTION]: async (values) =>
        renderUpdate((await submit(values)).view),
    },
  };
}

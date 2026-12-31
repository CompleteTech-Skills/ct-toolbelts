import type { LibraryEntry, PutResult } from "../../core/src/belt-library.ts";
import { readBelt, type BeltItem } from "../../core/src/belt-reader.ts";
import type { BeltUpdateOffer } from "../../core/src/belt-update-offer.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const FORK_AFTER_CONFLICT_ACTION = "fork-after-conflict-answer";

export type ForkAfterConflictRow = {
  readonly label: string;
  readonly status:
    "already-present" | "changed-in-original" | "will-add" | "newly-offered";
};

export type ForkAfterConflictComparison =
  | {
      readonly status: "ready";
      readonly originalId: string;
      readonly originalText: string;
      readonly originalName: string;
      readonly offer: BeltUpdateOffer | null;
      readonly items: readonly BeltItem[];
      readonly rows: readonly ForkAfterConflictRow[];
    }
  | { readonly status: "stale" };

export type ForkAfterConflictLibrary = {
  get(id: string): Promise<LibraryEntry | undefined>;
  put(text: string, origin: "saved"): Promise<PutResult>;
};

export type ForkAfterConflictResult =
  | { status: "saved"; entry: LibraryEntry }
  | { status: "not-saved" }
  | { status: "changed" }
  | { status: "name-taken" }
  | { status: "invalid"; problems: readonly unknown[] };

function rowText(row: ForkAfterConflictRow): string {
  if (row.status === "already-present")
    return "already present in the newer original";
  if (row.status === "changed-in-original")
    return "the newer original has a different version";
  if (row.status === "will-add") return "will be added to the new belt";
  return "newly offered and will be added";
}

/** Render the required side by side gain outcome before the user can continue. */
export function forkAfterConflictView(
  comparison: ForkAfterConflictComparison,
  state: { name?: string; message?: string } = {},
): PickerView {
  const rows: ViewNode[] =
    comparison.status === "ready"
      ? comparison.rows.map((row) =>
          el("li", {}, el("strong", {}, row.label), " — ", rowText(row)),
        )
      : [
          el(
            "li",
            {},
            "The original changed again. Request another fresh offer.",
          ),
        ];
  return {
    title: "Save a new belt after the original changed",
    body: [
      actionForm(
        FORK_AFTER_CONFLICT_ACTION,
        {},
        el("h2", {}, "Review the new belt contents"),
        ...(state.message ? [el("p", { role: "status" }, state.message)] : []),
        el(
          "p",
          {},
          "Compare the additions you reviewed with the regenerated offer.",
        ),
        el("ul", {}, ...rows),
        el(
          "label",
          {},
          "New belt name",
          el("input", {
            type: "text",
            name: "name",
            value: state.name ?? "",
            maxlength: "64",
            required: true,
          }),
        ),
        el(
          "button",
          {
            type: "submit",
            name: "choice",
            value: "continue",
            ...(comparison.status !== "ready" ? { disabled: true } : {}),
          },
          "Continue and save as new",
        ),
        el(
          "button",
          {
            type: "submit",
            name: "choice",
            value: "cancel",
            formnovalidate: true,
          },
          "Cancel",
        ),
      ),
    ],
    announcement: state.message ?? null,
  };
}

function validName(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name);
}

function replacedGain(
  label: string,
  reviewedItems: readonly BeltItem[],
  currentItems: readonly BeltItem[],
): boolean {
  for (const oldItem of reviewedItems) {
    if (oldItem.kind === "skill" && oldItem.name === label) {
      return currentItems.some(
        (item) =>
          item.kind === "skill" &&
          item.repo === oldItem.repo &&
          item.path === oldItem.path &&
          item.commit !== oldItem.commit,
      );
    }
    if (oldItem.kind === "tool") {
      for (const oldTool of oldItem.tools) {
        if (`${oldItem.server}/${oldTool.name}` !== label) continue;
        return currentItems.some(
          (item) =>
            item.kind === "tool" &&
            item.server === oldItem.server &&
            (item.package !== oldItem.package ||
              item.url !== oldItem.url ||
              item.tools.some(
                (tool) =>
                  tool.name === oldTool.name &&
                  tool.fingerprint !== oldTool.fingerprint,
              )),
        );
      }
    }
  }
  return false;
}

/** Compare the old review with a fresh offer made against the changed original. */
export function compareForkAfterConflict(
  reviewed: BeltUpdateOffer,
  fresh: BeltUpdateOffer | null,
  current: LibraryEntry,
): ForkAfterConflictComparison {
  if (
    reviewed.entry.id !== current.id ||
    reviewed.entry.text === current.text ||
    (fresh !== null &&
      (fresh.entry.id !== current.id || fresh.entry.text !== current.text))
  ) {
    return { status: "stale" };
  }

  const freshGains = new Set(fresh?.gained ?? []);
  const oldGains = new Set(reviewed.gained);
  const parsed = readBelt(
    current.text,
    current.origin === "imported" ? "portable" : "local",
  );
  if (!parsed.ok) return { status: "stale" };
  const rows: ForkAfterConflictRow[] = reviewed.gained.map((label) => ({
    label,
    status: freshGains.has(label)
      ? "will-add"
      : replacedGain(label, reviewed.items, parsed.belt.items)
        ? "changed-in-original"
        : "already-present",
  }));
  for (const label of fresh?.gained ?? []) {
    if (!oldGains.has(label)) rows.push({ label, status: "newly-offered" });
  }
  return {
    status: "ready",
    originalId: current.id,
    originalText: current.text,
    originalName: current.name,
    offer: fresh,
    items: fresh?.items ?? parsed.belt.items,
    rows,
  };
}

/** Save only after the fresh comparison was continued, and verify the source stayed exact. */
export async function saveForkAfterConflict(o: {
  comparison: ForkAfterConflictComparison;
  name: string;
  continueAfterReview: boolean;
  library: ForkAfterConflictLibrary;
}): Promise<ForkAfterConflictResult> {
  const { comparison, name, continueAfterReview, library } = o;
  if (!continueAfterReview) return { status: "not-saved" };
  if (comparison.status !== "ready") return { status: "changed" };
  if (!validName(name) || name === comparison.originalName) {
    return {
      status: "invalid",
      problems: ["New belt name must be valid and differ from the original."],
    };
  }

  const current = await library.get(comparison.originalId);
  if (!current || current.text !== comparison.originalText) {
    return { status: "changed" };
  }

  const parsed: unknown = JSON.parse(current.text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: "changed" };
  }
  const belt = parsed as Record<string, unknown>;
  const text = JSON.stringify(
    {
      format_version: 1,
      name,
      version: "1.0.0",
      ...(typeof belt.description === "string"
        ? { description: belt.description }
        : {}),
      ...(typeof belt.license === "string" ? { license: belt.license } : {}),
      ...(Array.isArray(belt.tasks) ? { tasks: belt.tasks } : {}),
      ...(typeof belt.category === "string" ? { category: belt.category } : {}),
      items: comparison.items,
    },
    null,
    2,
  );
  const result = await library.put(text, "saved");
  if (result.status === "exists") return { status: "name-taken" };
  if (result.status === "invalid")
    return { status: "invalid", problems: result.problems };

  const after = await library.get(comparison.originalId);
  if (!after || after.text !== comparison.originalText)
    return { status: "changed" };
  return { status: "saved", entry: result.entry };
}

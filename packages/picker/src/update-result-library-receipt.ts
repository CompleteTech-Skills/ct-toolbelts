import type { LibraryEntry } from "../../core/src/belt-library.ts";
import type {
  BeltUpdateOffer,
  BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";

export type UpdateResultReceiptLibrary = {
  get(id: string): Promise<LibraryEntry | undefined>;
};

type WrittenResult = Extract<BeltUpdateResult, { status: "updated" | "saved" }>;
type NoWriteResult =
  | { status: "not-saved" }
  | { status: "changed" }
  | { status: "name-taken" }
  | { status: "invalid"; problems: readonly unknown[] };

export type UpdateResultLibraryReceipt =
  | {
      status: "not-written";
      result: NoWriteResult;
    }
  | {
      status: "read-failed";
      result: WrittenResult;
      original: Pick<LibraryEntry, "name" | "version">;
      read: "missing" | "error";
    }
  | {
      status: "confirmed";
      result: WrittenResult;
      original: Pick<LibraryEntry, "name" | "version">;
      current: LibraryEntry;
      originalMatchesReviewedCopy: boolean;
      originalMissing: boolean;
    }
  | {
      status: "changed-after-write";
      result: WrittenResult;
      original: Pick<LibraryEntry, "name" | "version">;
      current: LibraryEntry;
      originalMatchesReviewedCopy: boolean;
      originalMissing: boolean;
    };

async function read(
  library: UpdateResultReceiptLibrary,
  id: string,
): Promise<{ entry?: LibraryEntry; failed: "missing" | "error" | null }> {
  try {
    const entry = await library.get(id);
    return entry ? { entry, failed: null } : { failed: "missing" };
  } catch {
    return { failed: "error" };
  }
}

/** Read the affected library entries after submission; this function never writes. */
export async function readUpdateResultLibraryReceipt(
  offer: BeltUpdateOffer,
  result: BeltUpdateResult,
  library: UpdateResultReceiptLibrary,
): Promise<UpdateResultLibraryReceipt> {
  if (result.status !== "updated" && result.status !== "saved") {
    return { status: "not-written", result: result as NoWriteResult };
  }

  const target = await read(library, result.entry.id);
  const original =
    result.status === "updated" ? target : await read(library, offer.entry.id);
  const originalMatchesReviewedCopy = original.entry?.text === offer.entry.text;
  const originalIdentity = {
    name: offer.entry.name,
    version: offer.entry.version,
  };

  if (!target.entry) {
    return {
      status: "read-failed",
      result,
      original: originalIdentity,
      read: target.failed ?? "missing",
    };
  }
  if (
    target.entry.text !== result.entry.text ||
    (result.status === "saved" && original.failed === "error")
  ) {
    if (result.status === "saved" && original.failed === "error") {
      return {
        status: "read-failed",
        result,
        original: originalIdentity,
        read: "error",
      };
    }
    return {
      status: "changed-after-write",
      result,
      original: originalIdentity,
      current: target.entry,
      originalMatchesReviewedCopy,
      originalMissing:
        result.status === "saved" && original.failed === "missing",
    };
  }
  return {
    status: "confirmed",
    result,
    original: originalIdentity,
    current: target.entry,
    originalMatchesReviewedCopy,
    originalMissing: result.status === "saved" && original.failed === "missing",
  };
}

/** Retry only the receipt reads after a completed write. Never repeats submission. */
export async function refreshUpdateResultLibraryReceipt(
  offer: BeltUpdateOffer,
  receipt: Extract<
    UpdateResultLibraryReceipt,
    { status: "read-failed" | "changed-after-write" }
  >,
  library: UpdateResultReceiptLibrary,
): Promise<UpdateResultLibraryReceipt> {
  return readUpdateResultLibraryReceipt(offer, receipt.result, library);
}

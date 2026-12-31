import type { BeltUpdateOffer } from "../../core/src/belt-update-offer.ts";
import {
  refreshUpdateResultLibraryReceipt,
  type UpdateResultLibraryReceipt,
  type UpdateResultReceiptLibrary,
} from "./update-result-library-receipt.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

export const UPDATE_RECEIPT_REFRESH_ACTION = "refresh-update-receipt";

function writtenIdentity(receipt: UpdateResultLibraryReceipt): string {
  if (receipt.status === "not-written") return "";
  return `\"${receipt.result.entry.name}\" version ${receipt.result.entry.version}`;
}

/** Present the write result and, when uncertain, offer a read-only refresh. */
export function updateReceiptRecoveryView(
  receipt: UpdateResultLibraryReceipt,
): PickerView {
  const body = [];
  let title = "Belt update result";
  let announcement: string;

  if (receipt.status === "not-written") {
    announcement = `No belt was written (${receipt.result.status}).`;
    body.push(el("p", {}, announcement));
  } else if (receipt.status === "confirmed") {
    announcement = `Saved ${writtenIdentity(receipt)}.`;
    body.push(el("p", {}, announcement));
    if (receipt.result.status === "saved") {
      body.push(
        el(
          "p",
          {},
          receipt.originalMissing
            ? `Original \"${receipt.original.name}\" version ${receipt.original.version} is no longer in the library.`
            : receipt.originalMatchesReviewedCopy
              ? `Original \"${receipt.original.name}\" version ${receipt.original.version} still matches the reviewed copy.`
              : `Original \"${receipt.original.name}\" version ${receipt.original.version} changed after review.`,
        ),
      );
    }
  } else if (receipt.status === "changed-after-write") {
    title = "Belt changed after writing";
    announcement = `The library now has a later change to ${writtenIdentity(receipt)}.`;
    body.push(el("p", {}, announcement));
    if (receipt.result.status === "saved") {
      body.push(
        el(
          "p",
          {},
          receipt.originalMissing
            ? `Original \"${receipt.original.name}\" version ${receipt.original.version} is no longer in the library.`
            : receipt.originalMatchesReviewedCopy
              ? `Original \"${receipt.original.name}\" version ${receipt.original.version} still matches the reviewed copy.`
              : `Original \"${receipt.original.name}\" version ${receipt.original.version} changed after review.`,
        ),
      );
    }
  } else {
    title = "Could not confirm belt write";
    announcement = `The write returned ${writtenIdentity(receipt)}, but the library read ${receipt.read === "missing" ? "found no entry" : "failed"}.`;
    body.push(el("p", {}, announcement));
  }

  if (
    receipt.status === "read-failed" ||
    receipt.status === "changed-after-write"
  ) {
    body.push(
      actionForm(
        UPDATE_RECEIPT_REFRESH_ACTION,
        {},
        el("button", { type: "submit" }, "Refresh library status"),
      ),
    );
  }

  return { title, body, announcement };
}

/** Refreshes only the receipt reads and returns the updated picker feedback. */
export async function refreshUpdateReceiptRecoveryView(
  offer: BeltUpdateOffer,
  receipt: Extract<
    UpdateResultLibraryReceipt,
    { status: "read-failed" | "changed-after-write" }
  >,
  library: UpdateResultReceiptLibrary,
): Promise<{ receipt: UpdateResultLibraryReceipt; view: PickerView }> {
  const refreshed = await refreshUpdateResultLibraryReceipt(
    offer,
    receipt,
    library,
  );
  return { receipt: refreshed, view: updateReceiptRecoveryView(refreshed) };
}

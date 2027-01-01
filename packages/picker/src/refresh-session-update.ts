/** Build a session update dialog; picker screens do not currently invoke it. */

import { addedItems } from "../../core/src/save-question-timing.ts";
import {
  offerUpdateFromSession,
  type SessionBeltItem,
} from "../../core/src/update-from-session.ts";
import type {
  BeltUpdateLibrary,
  BeltUpdateOffer,
} from "../../core/src/belt-update-offer.ts";
import type { ItemRef, SessionEvent } from "../../core/src/session-events.ts";
import { readBelt, type Belt } from "../../core/src/belt-reader.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import {
  entryMatchesReview,
  submitUpdateBeltChoice,
  updateBeltFollowupView,
  updateBeltStatusView,
  updateBeltView,
} from "./update-belt-screen.ts";

export type SessionUpdateSnapshot = {
  events: readonly SessionEvent[];
  beltItems: readonly ItemRef[];
  candidates: readonly SessionBeltItem[];
};

export type SessionUpdatePrompt = (
  view: PickerView,
  offer: BeltUpdateOffer,
) => ActionValues | null | undefined | Promise<ActionValues | null | undefined>;

export type SessionUpdateDialogOptions = {
  library: BeltUpdateLibrary;
  loaded: { id: string; version: string };
  beltItems: readonly ItemRef[];
  getSession: () => SessionUpdateSnapshot | Promise<SessionUpdateSnapshot>;
  prompt: SessionUpdatePrompt;
};

export type SessionUpdateDialogResult =
  | { status: "updated" | "saved"; view: PickerView }
  | {
      status:
        | "cancelled"
        | "not-saved"
        | "no-gains"
        | "missing-belt"
        | "changed"
        | "missing-metadata";
      view: PickerView | null;
    };

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function additionsSnapshot(
  session: SessionUpdateSnapshot,
  beltItems: readonly ItemRef[],
): string {
  const refs = addedItems(session.events, beltItems);
  const candidates = new Map<string, unknown[]>();
  for (const candidate of session.candidates) {
    const key = `${candidate.ref.kind}\0${candidate.ref.id}`;
    const items = candidates.get(key) ?? [];
    items.push(candidate.item);
    candidates.set(key, items);
  }
  return stable(
    refs.map((ref) => ({
      ref,
      candidates: candidates.get(`${ref.kind}\0${ref.id}`) ?? [],
    })),
  );
}

/** Present a session based offer and refresh it before every submitted choice. */
export function createSessionUpdateDialog(options: SessionUpdateDialogOptions) {
  async function readOffer(verifyAfterRead = false) {
    try {
      const session = await options.getSession();
      const snapshot = additionsSnapshot(session, options.beltItems);
      const state = await offerUpdateFromSession({
        library: options.library,
        loaded: options.loaded,
        beltItems: options.beltItems,
        events: session.events,
        candidates: session.candidates,
      });
      const snapshotAfterRead =
        verifyAfterRead || state.status !== "offered"
          ? additionsSnapshot(await options.getSession(), options.beltItems)
          : snapshot;
      return {
        ...state,
        snapshot,
        snapshotAfterRead,
      };
    } catch {
      return {
        status: "not-saved",
        view: updateBeltStatusView(
          "The update offer could not be checked. Nothing was saved. Request a fresh update offer to try again.",
        ),
      } as const;
    }
  }

  return {
    async present(): Promise<SessionUpdateDialogResult> {
      let state = await readOffer();
      while (
        "snapshot" in state &&
        state.snapshot !== state.snapshotAfterRead
      ) {
        state = await readOffer();
      }
      if (state.status === "not-saved") return state;
      if (state.status !== "offered") {
        return { status: state.status, view: null };
      }

      let offer = state.offer;
      const parseOfferBelt = (
        currentOffer: BeltUpdateOffer,
      ): Belt | undefined => {
        const parsed = readBelt(
          currentOffer.entry.text,
          currentOffer.entry.origin === "imported" ? "portable" : "local",
        );
        return parsed.ok ? parsed.belt : undefined;
      };
      let belt = parseOfferBelt(offer);
      if (!belt) return { status: "missing-belt", view: null };
      let snapshot = state.snapshot;
      let requiresFreshOffer = false;
      let view = updateBeltView(offer);

      while (true) {
        const values = await options.prompt(view, offer);
        if (values === null || values === undefined) {
          return {
            status: "cancelled",
            view: updateBeltStatusView({ status: "not-saved" }),
          };
        }

        let refreshed = await readOffer(true);
        while (
          "snapshot" in refreshed &&
          refreshed.snapshot !== refreshed.snapshotAfterRead
        ) {
          refreshed = await readOffer(true);
        }
        let failedResult:
          Awaited<ReturnType<typeof submitUpdateBeltChoice>> | undefined;
        if (refreshed.status === "offered" && refreshed.snapshot === snapshot) {
          const result = await submitUpdateBeltChoice(
            offer,
            belt,
            values,
            options.library,
            requiresFreshOffer,
          );
          if (result.status !== "name-taken" && result.status !== "invalid") {
            return {
              status: result.status,
              view: updateBeltStatusView(result),
            };
          }
          failedResult = result;

          // A failed write can outlive the loaded version or the session gains.
          // Keep the reviewed copy only while this session can still save it.
          refreshed = await readOffer(true);
          while (
            "snapshot" in refreshed &&
            refreshed.snapshot !== refreshed.snapshotAfterRead
          ) {
            refreshed = await readOffer(true);
          }
          if (
            refreshed.status === "offered" &&
            refreshed.snapshot === snapshot
          ) {
            requiresFreshOffer ||= !entryMatchesReview(
              offer.entry,
              refreshed.offer.entry,
            );
            view = updateBeltFollowupView(
              offer,
              values,
              result,
              requiresFreshOffer,
            );
            continue;
          }
        }

        if (refreshed.status === "not-saved") return refreshed;
        if (refreshed.status === "missing-metadata") {
          return {
            status: "missing-metadata",
            view: updateBeltStatusView(
              "Session additions changed, but item metadata is missing. Nothing was saved.",
            ),
          };
        }
        if (refreshed.status === "no-gains") {
          return {
            status: "no-gains",
            view: updateBeltStatusView(
              "The session additions are no longer available, so there is no longer an update to save.",
            ),
          };
        }
        if (refreshed.status !== "offered") {
          return {
            status: refreshed.status,
            view: updateBeltStatusView({ status: "changed" }),
          };
        }

        offer = refreshed.offer;
        requiresFreshOffer = false;
        snapshot = refreshed.snapshot;
        belt = parseOfferBelt(offer);
        if (!belt) return { status: "missing-belt", view: null };
        view = failedResult
          ? updateBeltFollowupView(
              offer,
              values,
              failedResult,
              requiresFreshOffer,
            )
          : updateBeltView(offer, {
              message:
                "Session additions changed. Review this revised offer and choose again.",
            });
      }
    },
  };
}

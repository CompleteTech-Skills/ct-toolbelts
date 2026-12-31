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
import { submitUpdateBelt, updateBeltView } from "./update-belt-screen.ts";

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

function statusView(offer: BeltUpdateOffer, message: string): PickerView {
  return updateBeltView(offer, { message, requiresFreshOffer: true });
}

/** Present a session based offer and refresh it before every submitted choice. */
export function createSessionUpdateDialog(options: SessionUpdateDialogOptions) {
  return {
    async present(): Promise<SessionUpdateDialogResult> {
      let session = await options.getSession();
      let state = await offerUpdateFromSession({
        library: options.library,
        loaded: options.loaded,
        beltItems: options.beltItems,
        events: session.events,
        candidates: session.candidates,
      });
      if (state.status !== "offered") {
        return {
          status: state.status,
          view: null,
        } as SessionUpdateDialogResult;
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
      let snapshot = additionsSnapshot(session, options.beltItems);
      let requiresFreshOffer = false;
      let view = updateBeltView(offer);

      while (true) {
        const values = await options.prompt(view, offer);
        if (values === null || values === undefined) {
          return { status: "cancelled", view };
        }

        session = await options.getSession();
        const refreshed = await offerUpdateFromSession({
          library: options.library,
          loaded: options.loaded,
          beltItems: options.beltItems,
          events: session.events,
          candidates: session.candidates,
        });
        const nextSnapshot = additionsSnapshot(session, options.beltItems);

        if (refreshed.status === "missing-metadata") {
          return {
            status: "missing-metadata",
            view: statusView(
              offer,
              "Session additions changed, but item metadata is missing. Nothing was saved.",
            ),
          };
        }
        if (refreshed.status === "no-gains") {
          return {
            status: "no-gains",
            view: statusView(
              offer,
              "The session additions are no longer available, so there is no longer an update to save.",
            ),
          };
        }
        if (refreshed.status !== "offered") {
          return {
            status: refreshed.status,
            view: statusView(
              offer,
              "The original belt changed during review. Request a fresh update offer before retrying.",
            ),
          } as SessionUpdateDialogResult;
        }

        if (nextSnapshot !== snapshot) {
          offer = refreshed.offer;
          requiresFreshOffer = false;
          snapshot = nextSnapshot;
          belt = parseOfferBelt(offer);
          if (!belt) return { status: "missing-belt", view: null };
          view = updateBeltView(offer, {
            message:
              "Session additions changed. Review this revised offer and choose again.",
          });
          continue;
        }

        const submitted = await submitUpdateBelt(
          offer,
          belt,
          values,
          options.library,
          { requiresFreshOffer },
        );
        requiresFreshOffer = submitted.requiresFreshOffer;
        if (
          submitted.result.status === "updated" ||
          submitted.result.status === "saved"
        ) {
          return { status: submitted.result.status, view: submitted.view };
        }
        if (
          submitted.result.status === "name-taken" ||
          submitted.result.status === "invalid"
        ) {
          view = submitted.view;
          continue;
        }
        if (submitted.result.status === "changed")
          return { status: "changed", view: submitted.view };
        return { status: "not-saved", view: submitted.view };
      }
    },
  };
}

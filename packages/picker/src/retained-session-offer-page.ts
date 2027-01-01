import type { ActionValues, PickerView, ViewElement } from "./picker-view.ts";
import {
  isNewSessionRequest,
  retainedAnnouncement,
  retainedSection,
} from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";
import { reconcileRetainedSessionClearance } from "./retained-session-clearance.ts";
import type { SessionObservation } from "./retained-session-clearance.ts";
import { respondToNewSessionForm } from "./retained-session-response.ts";
import type {
  NewSessionRequest,
  SessionSnapshot,
} from "./retained-session-response.ts";

export type RetainedSessionOfferPageOptions = {
  readonly snapshot: SessionSnapshot;
  readonly newSession: NewSessionSupport;
  readonly values?: ActionValues;
  readonly startNewSession?: (
    request: NewSessionRequest,
  ) => Promise<SessionObservation | null>;
  readonly title?: string;
};

export type RetainedSessionOfferPageResult = {
  readonly outcome:
    | "shown"
    | "unsupported"
    | "not-requested"
    | "failed"
    | "unobserved"
    | "observed";
  readonly view: PickerView;
  readonly snapshot: SessionSnapshot;
  readonly retained: readonly RetainedItem[];
};

function page(
  title: string,
  explanation: string,
  retained: readonly RetainedItem[],
  newSession: NewSessionSupport,
): PickerView {
  const section = retainedSection(retained, newSession);
  const body: Array<string | ViewElement> = [
    { tag: "p", attrs: { role: "status" }, children: [explanation] },
  ];
  if (section !== null) body.push(section);
  const announcement = retainedAnnouncement(retained);
  return {
    title,
    body,
    announcement:
      announcement === null ? explanation : `${explanation} ${announcement}`,
  };
}

/** Show retained context and, after an explicit request, reconcile only a supplied observation. */
async function runRetainedSessionOfferPage(
  options: RetainedSessionOfferPageOptions,
): Promise<RetainedSessionOfferPageResult> {
  const title = options.title ?? "Still in the conversation";
  const values = options.values ?? {};
  const current = respondToNewSessionForm(
    values,
    {
      snapshot: options.snapshot,
      newSession: options.newSession,
    },
    title,
  );
  if (
    !isNewSessionRequest({ confirm: values.confirm ?? [] }) ||
    current.request === null
  ) {
    return {
      outcome:
        current.outcome === "unsupported" ? "unsupported" : "not-requested",
      view: current.view,
      snapshot: current.snapshot,
      retained: current.retained,
    };
  }

  if (options.startNewSession === undefined) {
    return {
      outcome: "failed",
      view: page(
        title,
        "Could not start a new session. Retained items still use context and count in the load score.",
        current.retained,
        current.newSession,
      ),
      snapshot: current.snapshot,
      retained: current.retained,
    };
  }

  let observation: SessionObservation | null;
  try {
    observation = await options.startNewSession(current.request);
  } catch {
    observation = null;
    const clearance = reconcileRetainedSessionClearance({
      previousSessionId: current.snapshot.sessionId,
      previousItems: current.snapshot.items,
      request: "requested",
      observation,
      newSession: current.newSession,
    });
    return {
      outcome: "failed",
      view: {
        title,
        body: [
          {
            tag: "p",
            attrs: { role: "status" },
            children: [
              "Could not start a new session. Retained items still use context and count in the load score.",
            ],
          },
          ...clearance.body,
        ],
        announcement: [
          "Could not start a new session. Retained items still use context and count in the load score.",
          retainedAnnouncement(current.retained),
        ]
          .filter(Boolean)
          .join(" "),
      },
      snapshot: current.snapshot,
      retained: current.retained,
    };
  }

  const clearance = reconcileRetainedSessionClearance({
    previousSessionId: current.snapshot.sessionId,
    previousItems: current.snapshot.items,
    request: "requested",
    observation,
    newSession: current.newSession,
  });
  const outcome =
    observation === null || clearance.state !== "reconciled"
      ? "unobserved"
      : "observed";
  const explanation =
    observation === null
      ? "Session status is unavailable; the original retained items remain shown."
      : clearance.state === "stale"
        ? "No new session was observed; the original retained items remain shown."
        : "Session observation received. The list below reflects items still observed in context.";
  const view: PickerView = {
    title,
    body: [...clearance.body],
    announcement: [explanation, clearance.announcement]
      .filter(Boolean)
      .join(" "),
  };
  if (observation === null || clearance.state !== "reconciled") {
    return {
      outcome,
      view,
      snapshot: current.snapshot,
      retained: current.retained,
    };
  }
  const snapshot: SessionSnapshot = {
    sessionId: observation.sessionId,
    items: observation.items as readonly ItemInSession[],
  };
  return { outcome, view, snapshot, retained: clearance.remaining };
}

const pendingOffers = new WeakMap<
  NonNullable<RetainedSessionOfferPageOptions["startNewSession"]>,
  Promise<RetainedSessionOfferPageResult>
>();

export function retainedSessionOfferPage(
  options: RetainedSessionOfferPageOptions,
): Promise<RetainedSessionOfferPageResult> {
  const callback = options.startNewSession;
  if (
    callback === undefined ||
    !isNewSessionRequest({ confirm: options.values?.confirm ?? [] })
  ) {
    return runRetainedSessionOfferPage(options);
  }
  const existing = pendingOffers.get(callback);
  if (existing !== undefined) return existing;
  const pending = runRetainedSessionOfferPage(options);
  pendingOffers.set(callback, pending);
  const clear = () => {
    if (pendingOffers.get(callback) === pending) pendingOffers.delete(callback);
  };
  void pending.then(clear, clear);
  return pending;
}

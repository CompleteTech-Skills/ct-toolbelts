import { el } from "./picker-view.ts";
import type { ActionValues, PickerView, ViewElement } from "./picker-view.ts";
import {
  findRetained,
  isNewSessionRequest,
  retainedAnnouncement,
  retainedSection,
} from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";

export const NEW_SESSION_ACTION = "new-session";

export type SessionSnapshot = {
  readonly sessionId: string;
  readonly items: readonly ItemInSession[];
};

export type RetainedSessionState = {
  readonly snapshot: SessionSnapshot;
  readonly newSession: NewSessionSupport;
};

export type NewSessionRequest = {
  readonly action: typeof NEW_SESSION_ACTION;
  readonly previousSessionId: string;
  readonly retained: readonly RetainedItem[];
};

export type NewSessionOutcome =
  | { readonly status: "started"; readonly snapshot: SessionSnapshot }
  | { readonly status: "failed"; readonly reason?: string };

export type RetainedSessionResponseOutcome =
  | "requested"
  | "invalid-action"
  | "missing-confirmation"
  | "unsupported"
  | "nothing-retained";

export type RetainedSessionTransitionOutcome =
  | Exclude<RetainedSessionResponseOutcome, "requested">
  | "started"
  | "failed"
  | "not-transitioned"
  | "unavailable";

export type RetainedSessionResponse =
  | {
      readonly outcome: "requested";
      readonly request: NewSessionRequest;
      readonly view: PickerView;
      readonly snapshot: SessionSnapshot;
      readonly retained: readonly RetainedItem[];
      readonly newSession: NewSessionSupport;
      readonly explanation: string;
    }
  | {
      readonly outcome: Exclude<RetainedSessionResponseOutcome, "requested">;
      readonly request: null;
      readonly view: PickerView;
      readonly snapshot: SessionSnapshot;
      readonly retained: readonly RetainedItem[];
      readonly newSession: NewSessionSupport;
      readonly explanation: string;
    };

export type RetainedSessionTransitionResult =
  | {
      readonly outcome: "unavailable";
      readonly requestSent: false;
      readonly request: null;
      readonly explanation: string;
    }
  | {
      readonly outcome: Exclude<
        RetainedSessionTransitionOutcome,
        "unavailable"
      >;
      readonly requestSent: boolean;
      readonly request: NewSessionRequest | null;
      readonly view: PickerView;
      readonly snapshot: SessionSnapshot;
      readonly retained: readonly RetainedItem[];
      readonly newSession: NewSessionSupport;
      readonly explanation: string;
    };

export type NewSessionResponseDeps = {
  readonly readState: () => Promise<RetainedSessionState>;
  readonly startNewSession: (
    request: NewSessionRequest,
  ) => Promise<NewSessionOutcome>;
  readonly title?: string;
};

const DEFAULT_TITLE = "Still in the conversation";
const pendingRequests = new WeakMap<
  NewSessionResponseDeps,
  Promise<RetainedSessionTransitionResult>
>();

function hasSessionId(snapshot: SessionSnapshot): boolean {
  return (
    typeof snapshot.sessionId === "string" && snapshot.sessionId.trim() !== ""
  );
}

function cloneSnapshot(snapshot: SessionSnapshot): SessionSnapshot {
  return {
    sessionId: snapshot.sessionId,
    items: snapshot.items.map((item) => {
      // Session fields can be getters on the caller's prototype.
      const copy: ItemInSession = {
        id: item.id,
        kind: item.kind,
        name: item.name,
        tokens: item.tokens,
        loaded: item.loaded,
        inContext: item.inContext,
      };
      if ("definitionInContext" in item) {
        copy.definitionInContext = item.definitionInContext;
      }
      return copy;
    }),
  };
}

function cloneSupport(support: NewSessionSupport): NewSessionSupport {
  return support.supported
    ? { supported: true }
    : { supported: false, reason: support.reason };
}

function cloneRequest(request: NewSessionRequest): NewSessionRequest {
  return {
    action: request.action,
    previousSessionId: request.previousSessionId,
    retained: request.retained.map((item) => ({ ...item })),
  };
}

function freezeDeep<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const nested of Object.values(value as Record<string, unknown>)) {
    freezeDeep(nested);
  }
  return value;
}

function hasValidAction(values: ActionValues): boolean {
  if (!("action" in values)) return true;
  const action = values.action;
  return (
    Array.isArray(action) &&
    action.length === 1 &&
    action[0] === NEW_SESSION_ACTION
  );
}

type FormDecision = "invalid-action" | "missing-confirmation" | "confirmed";

function validateForm(values: ActionValues): FormDecision {
  if (!hasValidAction(values)) return "invalid-action";
  // Read the getter once so the length and value checks use the same array.
  return isNewSessionRequest({ confirm: values.confirm })
    ? "confirmed"
    : "missing-confirmation";
}

function buildView(
  title: string,
  explanation: string,
  retained: readonly RetainedItem[],
  newSession: NewSessionSupport,
): PickerView {
  const body: ViewElement[] = [el("p", { role: "status" }, explanation)];
  const section = retainedSection(retained, newSession);
  if (section !== null) {
    body.push(section);
  }
  const retainedText = retainedAnnouncement(retained);
  const announcement =
    retainedText === null ? explanation : `${explanation} ${retainedText}`;
  return { title, body, announcement };
}

/**
 * Evaluate a submitted new-session form against fresh supplied support and
 * usage information. Submitting the form never erases retained items or their
 * token estimates; it only returns a request for the caller when confirmed,
 * supported, and at least one unloaded item remains in context.
 */
export function respondToNewSessionForm(
  values: ActionValues,
  fresh: RetainedSessionState,
  title: string = DEFAULT_TITLE,
): RetainedSessionResponse {
  return evaluateSubmission(validateForm(values), fresh, title);
}

function evaluateSubmission(
  decision: FormDecision,
  fresh: RetainedSessionState,
  title: string,
): RetainedSessionResponse {
  const snapshot = cloneSnapshot(fresh.snapshot);
  const newSession = cloneSupport(fresh.newSession);
  const retained = findRetained(snapshot.items);

  if (decision === "invalid-action") {
    const explanation =
      "The form did not submit a new-session request. Retained items were not changed.";
    return {
      outcome: "invalid-action",
      request: null,
      view: buildView(title, explanation, retained, newSession),
      snapshot,
      retained,
      newSession,
      explanation,
    };
  }

  if (decision === "missing-confirmation") {
    const explanation =
      retained.length === 0
        ? "Confirmation is required to start a new session, and no unloaded items remain in the conversation."
        : "Confirmation is required before starting a new session. Retained items still use context and count in the load score.";
    return {
      outcome: "missing-confirmation",
      request: null,
      view: buildView(title, explanation, retained, newSession),
      snapshot,
      retained,
      newSession,
      explanation,
    };
  }

  if (retained.length === 0) {
    const explanation =
      "No unloaded items remain in the conversation, so a new session is not needed.";
    return {
      outcome: "nothing-retained",
      request: null,
      view: buildView(title, explanation, retained, newSession),
      snapshot,
      retained,
      newSession,
      explanation,
    };
  }

  if (!newSession.supported) {
    const explanation = `${newSession.reason} Retained items still use context and count in the load score.`;
    return {
      outcome: "unsupported",
      request: null,
      view: buildView(title, explanation, retained, newSession),
      snapshot,
      retained,
      newSession,
      explanation,
    };
  }

  const request: NewSessionRequest = {
    action: NEW_SESSION_ACTION,
    previousSessionId: snapshot.sessionId,
    retained: retained.map((item) => ({ ...item })),
  };
  const explanation =
    "New session requested. Retained items still use context and count in the load score until a new session is confirmed.";

  return {
    outcome: "requested",
    request,
    view: buildView(title, explanation, retained, newSession),
    snapshot,
    retained,
    newSession,
    explanation,
  };
}

async function runNewSessionResponse(
  decision: FormDecision,
  deps: NewSessionResponseDeps,
): Promise<RetainedSessionTransitionResult> {
  const title = deps.title ?? DEFAULT_TITLE;
  let fresh: RetainedSessionState;
  try {
    fresh = await deps.readState();
  } catch {
    return freezeDeep({
      outcome: "unavailable",
      requestSent: false,
      request: null,
      explanation:
        "Fresh session support and usage information are unavailable. Retained items were not cleared.",
    });
  }

  const response = evaluateSubmission(decision, fresh, title);
  if (response.request === null) {
    return freezeDeep({
      outcome: response.outcome,
      requestSent: false,
      request: null,
      view: response.view,
      snapshot: response.snapshot,
      retained: response.retained,
      newSession: response.newSession,
      explanation: response.explanation,
    });
  }

  let outcome: NewSessionOutcome;
  try {
    outcome = await deps.startNewSession(cloneRequest(response.request));
  } catch {
    const explanation =
      "Could not start a new session. Retained items still use context and count in the load score.";
    return freezeDeep({
      outcome: "failed",
      requestSent: true,
      request: response.request,
      view: buildView(
        title,
        explanation,
        response.retained,
        response.newSession,
      ),
      snapshot: response.snapshot,
      retained: response.retained,
      newSession: response.newSession,
      explanation,
    });
  }

  if (outcome.status === "failed") {
    const detail = outcome.reason?.trim();
    const explanation = detail
      ? `Could not start a new session: ${detail} Retained items still use context and count in the load score.`
      : "Could not start a new session. Retained items still use context and count in the load score.";
    return freezeDeep({
      outcome: "failed",
      requestSent: true,
      request: response.request,
      view: buildView(
        title,
        explanation,
        response.retained,
        response.newSession,
      ),
      snapshot: response.snapshot,
      retained: response.retained,
      newSession: response.newSession,
      explanation,
    });
  }

  const nextSnapshot = cloneSnapshot(outcome.snapshot);
  const canCompare =
    hasSessionId(response.snapshot) && hasSessionId(nextSnapshot);
  if (!canCompare || nextSnapshot.sessionId === response.snapshot.sessionId) {
    const explanation = canCompare
      ? "The session did not change. Retained items still use context and count in the load score."
      : "Could not verify the session change because a session ID was missing. The previous retained items and token estimates are still shown.";
    return freezeDeep({
      outcome: "not-transitioned",
      requestSent: true,
      request: response.request,
      view: buildView(
        title,
        explanation,
        response.retained,
        response.newSession,
      ),
      snapshot: response.snapshot,
      retained: response.retained,
      newSession: response.newSession,
      explanation,
    });
  }

  const nextRetained = findRetained(nextSnapshot.items);
  const explanation =
    nextRetained.length === 0
      ? "Started a new session. No unloaded items remain in the conversation."
      : "Started a new session, but unloaded items are still reported in context and still count in the load score.";

  return freezeDeep({
    outcome: "started",
    requestSent: true,
    request: response.request,
    view: buildView(title, explanation, nextRetained, response.newSession),
    snapshot: nextSnapshot,
    retained: nextRetained,
    newSession: response.newSession,
    explanation,
  });
}

/**
 * Coordinate a new-session form submission with fresh state lookup and a
 * caller-supplied session starter. Capture the decision before reading state
 * because the caller may reuse the form. Only confirmed clicks for the same
 * deps object share an in-flight request.
 * On "unavailable", show the explanation alongside the existing view and
 * keep the current snapshot until a fresh read succeeds.
 */
export function handleNewSessionResponse(
  values: ActionValues,
  deps: NewSessionResponseDeps,
): Promise<RetainedSessionTransitionResult> {
  const decision = validateForm(values);
  if (decision !== "confirmed") {
    return runNewSessionResponse(decision, deps);
  }

  const existing = pendingRequests.get(deps);
  if (existing !== undefined) {
    return existing;
  }

  // Register the promise before readState can synchronously resubmit the form.
  const pending = Promise.resolve().then(() =>
    runNewSessionResponse(decision, deps),
  );
  pendingRequests.set(deps, pending);
  const clear = () => {
    if (pendingRequests.get(deps) === pending) {
      pendingRequests.delete(deps);
    }
  };
  void pending.then(clear, clear);
  return pending;
}

import type { PickerHandlers } from "./picker-server.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  findRetained,
  isNewSessionRequest,
  retainedAnnouncement,
  retainedSection,
  type ItemInSession,
  type NewSessionSupport,
  type RetainedItem,
} from "./retained-items.ts";
import type { SearchPickerActionLoop } from "./search-picker-action-loop.ts";

export type RetainedSessionSnapshot = {
  readonly items: readonly ItemInSession[];
  readonly newSession: NewSessionSupport;
};

export type RetainedSessionRequestOptions = {
  search: Pick<SearchPickerActionLoop, "actions" | "currentView">;
  initial: RetainedSessionSnapshot;
  readSnapshot(): RetainedSessionSnapshot | Promise<RetainedSessionSnapshot>;
  onRequest(intent: {
    type: "new-session";
    retained: readonly RetainedItem[];
  }): void | Promise<void>;
};

export type RetainedSessionRequestReview = PickerHandlers & {
  currentView(): PickerView;
  receiveSnapshot(snapshot: RetainedSessionSnapshot): PickerUpdate;
};

const OPEN = "new-session";
const REQUEST = "request-new-session";
const BACK = "cancel-new-session";

type Review = { id: string; pending?: Promise<PickerUpdate> };

function matches(values: ActionValues, key: string, expected: string): boolean {
  const field = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(field) && field.length === 1 && field[0] === expected;
}

function confirmed(values: ActionValues, action: string): boolean {
  return (
    matches(values, "action", action) &&
    Object.hasOwn(values, "confirm") &&
    Array.isArray(values.confirm) &&
    isNewSessionRequest(values)
  );
}

function reviewView(items: readonly RetainedItem[], id: string): PickerView {
  const explanation =
    "A new session would start without this conversation, including the text of these unloaded items. They still count toward the load score until then.";
  return {
    title: "Review new session request",
    body: [
      el("h2", {}, "What a new session would clear"),
      el("p", {}, explanation),
      el(
        "ol",
        {},
        ...items.map(({ kind, name, tokens }) =>
          el(
            "li",
            {},
            el("strong", {}, kind, " ", name),
            ` — about ${tokens} tokens (estimate)`,
          ),
        ),
      ),
      actionForm(
        BACK,
        { review: id },
        el("button", { type: "submit" }, "Back to search"),
      ),
      actionForm(
        REQUEST,
        { review: id, confirm: "yes" },
        el("button", { type: "submit" }, "Request a new session"),
      ),
    ],
    announcement: `${explanation} ${retainedAnnouncement(items)}`,
  };
}

/**
 * Keep the search controller alive behind the review. The caller owns session
 * changes and supplies observations. A request alone never removes a row.
 */
export function createRetainedSessionRequestReview(
  options: RetainedSessionRequestOptions,
): RetainedSessionRequestReview {
  const { search } = options;
  let retained = findRetained(options.initial.items);
  let support = { ...options.initial.newSession };
  let review: Review | null = null;
  let revision = 0;
  let notice: string | null = null;

  function currentView(): PickerView {
    const base = review
      ? reviewView(retained, review.id)
      : search.currentView();
    const body: ViewNode[] = [...base.body];
    const messages = [base.announcement];
    if (!review) {
      const section = retainedSection(retained, support);
      if (section) {
        body.push(section);
        messages.push(retainedAnnouncement(retained));
        if (!support.supported) messages.push(support.reason);
      }
    }
    if (notice) {
      body.unshift(el("p", {}, notice));
      messages.unshift(notice);
    }
    return {
      title: base.title,
      body,
      announcement: messages.filter(Boolean).join(" ") || null,
    };
  }

  const update = () => renderUpdate(currentView());

  function applySnapshot(snapshot: RetainedSessionSnapshot) {
    retained = findRetained(snapshot.items);
    support = { ...snapshot.newSession };
    notice = null;
    if (retained.length === 0) {
      if (review)
        notice = "No unloaded items are currently marked as retained.";
      review = null;
    } else if (!support.supported) {
      review = null;
    }
  }

  async function request(active: Review): Promise<PickerUpdate> {
    try {
      const snapshot = await options.readSnapshot();
      // Back or a newer observation invalidates even an in-flight confirmation.
      if (active !== review) return update();
      applySnapshot(snapshot);
    } catch {
      if (active === review) {
        notice =
          "Could not refresh retained items. Try again or go back to search.";
      }
      return update();
    }
    if (!review) return update();

    // Consume the confirmation before handing off intent, even if delivery fails.
    review = null;
    const version = revision;
    let message: string;
    try {
      await options.onRequest({
        type: "new-session",
        retained: structuredClone(retained),
      });
      message =
        "New session requested. A fresh session snapshot is needed to confirm any change.";
    } catch {
      message = "Could not confirm delivery of the new session request.";
    }
    if (revision === version) notice = message;
    return update();
  }

  const actions: Record<string, PickerHandlers["actions"][string]> = {};
  for (const [action, handle] of Object.entries(search.actions)) {
    actions[action] = async (values) => {
      if (review) return update();
      revision++;
      notice = null;
      await handle(values);
      return update();
    };
  }
  actions[OPEN] = async (values) => {
    if (
      !review &&
      support.supported &&
      retained.length &&
      confirmed(values, OPEN)
    ) {
      review = { id: String(++revision) };
      notice = null;
    }
    return update();
  };
  actions[BACK] = async (values) => {
    if (
      review &&
      matches(values, "action", BACK) &&
      matches(values, "review", review.id)
    ) {
      review = null;
      notice = null;
    }
    return update();
  };
  actions[REQUEST] = async (values) => {
    if (
      !review ||
      !confirmed(values, REQUEST) ||
      !matches(values, "review", review.id)
    ) {
      return update();
    }
    const active = review;
    active.pending ??= request(active).finally(() => {
      active.pending = undefined;
    });
    return active.pending;
  };

  return {
    page: async () => renderPage(currentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions,
    currentView,
    receiveSnapshot(snapshot) {
      applySnapshot(snapshot);
      revision++;
      if (review) review = { id: String(revision) };
      return update();
    },
  };
}

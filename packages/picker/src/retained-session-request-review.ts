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
  type ViewElement,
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
import {
  createSearchPickerActionLoop,
  type SearchPickerActionLoop,
  type SearchPickerActionLoopOptions,
} from "./search-picker-action-loop.ts";
import { readPicks, searchView, type SearchState } from "./search-view.ts";

export type RetainedSessionSnapshot = {
  readonly items: readonly ItemInSession[];
  readonly newSession: NewSessionSupport;
};

type SearchRevision = {
  readonly id: number;
  readonly pending?: Promise<PickerUpdate>;
  readonly superseded?: Promise<void>;
};

function waitForAction(
  result: Promise<PickerUpdate>,
  { superseded }: SearchRevision,
) {
  return superseded ? Promise.race([result, superseded]) : result;
}

type RetainedSessionSearch = SearchPickerActionLoop & {
  currentRevision(): SearchRevision;
};

/**
 * Use the same controller for direct actions and the session review. Its
 * snapshot can survive both a selection change and a failed search retry.
 */
export function createRetainedSessionSearch(
  options: SearchPickerActionLoopOptions,
): RetainedSessionSearch {
  const search = createSearchPickerActionLoop(options);
  let revision: SearchRevision = { id: 0 };
  let pendingSearch: Promise<PickerUpdate> | undefined;
  let supersede: (() => void) | undefined;
  const actions: Record<string, PickerHandlers["actions"][string]> = {};
  for (const [action, handle] of Object.entries(search.actions)) {
    actions[action] = async (values) => {
      const result = handle(values);
      // Only another query can supersede an outstanding search.
      if (action === "search") pendingSearch = result;
      // Wake waiters even if the previous action never settles.
      supersede?.();
      revision = {
        id: revision.id + 1,
        pending: pendingSearch ?? result,
        superseded: new Promise<void>((resolve) => {
          supersede = resolve;
        }),
      };
      try {
        return await result;
      } finally {
        if (pendingSearch === result) pendingSearch = undefined;
        // Offers rendered during loading expire when the action settles.
        if (revision.pending === result) {
          supersede = undefined;
          revision = { id: revision.id + 1 };
        }
      }
    };
  }
  return { ...search, actions, currentRevision: () => revision };
}

export type RetainedSessionRequestOptions = {
  search: Pick<
    RetainedSessionSearch,
    "actions" | "currentView" | "currentSnapshot" | "currentRevision"
  >;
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

// The offer replaces both forms. Keep empty drafts and empty selections
// distinct from controls that were absent.
const REVIEW_SCRIPT = `${PICKER_SCRIPT}
document.addEventListener("formdata", ({ formData }) => {
  if (formData.get("action") !== "${OPEN}") return;
  const input = document.getElementById("search-text");
  if (input) formData.set("draft", input.value);
  const picks = document.getElementById("pick-items-form");
  if (!picks) return;
  formData.set("selection", "present");
  for (const id of new FormData(picks).getAll("item")) formData.append("item", id);
});`;

function sameRetained(
  previous: readonly RetainedItem[],
  current: readonly RetainedItem[],
): boolean {
  // findRetained sorts the rows and excludes unrelated session data.
  return (
    previous.length === current.length &&
    previous.every((item, index) => {
      const next = current[index];
      return (
        item.id === next.id &&
        item.kind === next.kind &&
        item.name === next.name &&
        item.tokens === next.tokens
      );
    })
  );
}

type Review = { id: string };
type SearchOffer = {
  state: SearchState | undefined;
  revision: number;
  draft?: string;
  selection?: ViewNode[];
};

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

function withSearchGeneration(
  section: ViewElement,
  generation: number,
): ViewElement {
  const field = el("input", {
    type: "hidden",
    name: "searchGeneration",
    value: String(generation),
  });
  return {
    ...section,
    children: section.children.map((child) =>
      typeof child !== "string" && child.tag === "form"
        ? { ...child, children: [...child.children, field] }
        : child,
    ),
  };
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
  const pending = new Map<string, Promise<PickerUpdate>>();
  let offer: SearchOffer | undefined;
  let reviewSequence = 0;
  let observation = 0;
  let notice: string | null = null;

  function captureEdits(values: ActionValues) {
    if (
      !offer ||
      offer.revision !== search.currentRevision().id ||
      !matches(values, "searchGeneration", String(offer.revision))
    )
      return;
    const { state } = offer;
    if (search.currentSnapshot()?.state !== state) return;
    const draft = values.draft;
    if (
      Array.isArray(draft) &&
      draft.length === 1 &&
      typeof draft[0] === "string" &&
      draft[0].length <= 200
    )
      offer.draft = draft[0];

    if (!matches(values, "selection", "present")) return;
    if (state?.state !== "results" && state?.state !== "offline") return;
    const picks = values.item?.length
      ? readPicks(values, state.rows)
      : { ok: true as const, ids: [] };
    if (!picks.ok) return;
    const { body } = searchView({ ...state, selectedIds: picks.ids });
    offer.selection = body.filter(
      (node) =>
        typeof node !== "string" &&
        (node.attrs.id === "search-results" ||
          node.attrs.id === "selection-summary"),
    );
  }

  // Keep notices and newer searches under the search controller's control.
  function currentSearch(): PickerView {
    const view = search.currentView();
    const state = search.currentSnapshot()?.state;
    const revision = search.currentRevision().id;
    if (!offer || revision !== offer.revision || state !== offer.state) {
      offer = { state, revision };
      return view;
    }
    const { draft, selection } = offer;
    if (draft === undefined && !selection) return view;
    const body = view.body.flatMap((node) => {
      if (typeof node === "string") return [node];
      if (node.tag === "form" && draft !== undefined) {
        const children = node.children.map((child) =>
          typeof child !== "string" && child.attrs.id === "search-text"
            ? { ...child, attrs: { ...child.attrs, value: draft } }
            : child,
        );
        return [{ ...node, children }];
      }
      if (selection && node.attrs.id === "search-results") return selection;
      if (selection && node.attrs.id === "selection-summary") return [];
      return [node];
    });
    return { ...view, body };
  }

  function currentView(): PickerView {
    const base = review ? reviewView(retained, review.id) : currentSearch();
    const body: ViewNode[] = [...base.body];
    const messages = [base.announcement];
    if (!review) {
      const section = retainedSection(retained, support);
      if (section) {
        body.push(withSearchGeneration(section, search.currentRevision().id));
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

  // The browser discards the earlier search response after a review action.
  // When that action returns to search, it must carry the finished view itself.
  async function update(delivery?: {
    id: string;
    message: string;
  }): Promise<PickerUpdate> {
    while (!review) {
      const revision = search.currentRevision();
      if (!revision.pending) break;
      await waitForAction(revision.pending, revision);
    }
    // Observations can replace the rows while we wait. Only a newer user
    // interaction supersedes a request already handed to the caller.
    if (delivery && pending.has(delivery.id)) notice = delivery.message;
    return renderUpdate(currentView());
  }

  function applySnapshot(next: RetainedItem[], newSession: NewSessionSupport) {
    retained = next;
    support = { ...newSession };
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
    const startedAt = observation;
    try {
      const snapshot = await options.readSnapshot();
      if (active !== review) return update();
      // Even an unchanged observation takes precedence over an older read.
      if (startedAt === observation) {
        const reviewed = new Map(retained.map(({ id, kind }) => [id, kind]));
        applySnapshot(findRetained(snapshot.items), snapshot.newSession);
        if (
          review &&
          retained.some(({ id, kind }) => reviewed.get(id) !== kind)
        ) {
          review = { id: String(++reviewSequence) };
          notice =
            "Retained items changed. Review the updated list before requesting a new session.";
          return update();
        }
      }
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
    return update({ id: active.id, message });
  }

  const actions: Record<string, PickerHandlers["actions"][string]> = {};
  for (const [action, handle] of Object.entries(search.actions)) {
    actions[action] = async (values) => {
      if (review) return update();
      pending.clear();
      notice = null;
      const result = handle(values);
      await waitForAction(result, search.currentRevision());
      return update();
    };
  }
  actions[OPEN] = async (values) => {
    if (!review && confirmed(values, OPEN)) {
      captureEdits(values);
      if (support.supported && retained.length) {
        pending.clear();
        review = { id: String(++reviewSequence) };
        notice = null;
      }
    }
    return update();
  };
  actions[BACK] = async (values) => {
    const id = values.review?.[0];
    if (
      !matches(values, "action", BACK) ||
      !id ||
      !matches(values, "review", id)
    ) {
      return update();
    }
    // A refresh can be cancelled. After handoff, Back needs the delivery notice.
    if (!review) return pending.get(id) ?? update();
    if (review.id === id) {
      pending.delete(id);
      review = null;
      notice = null;
    }
    return update();
  };
  actions[REQUEST] = (values) => {
    const id = values.review?.[0];
    if (!confirmed(values, REQUEST) || !id || !matches(values, "review", id)) {
      return update();
    }
    // Delivery consumes the review, but repeat clicks still need its outcome.
    const existing = pending.get(id);
    if (existing) return existing;
    if (review?.id !== id) return update();
    const result = request(review).finally(() => pending.delete(id));
    pending.set(id, result);
    return result;
  };

  return {
    page: async () => renderPage(currentView()),
    script: REVIEW_SCRIPT,
    style: PICKER_STYLE,
    actions,
    currentView,
    receiveSnapshot(snapshot) {
      const next = findRetained(snapshot.items);
      observation++;
      if (
        review &&
        snapshot.newSession.supported &&
        sameRetained(retained, next)
      )
        return renderUpdate(currentView());

      if (review) pending.delete(review.id);
      applySnapshot(next, snapshot.newSession);
      if (review) review = { id: String(++reviewSequence) };
      return renderUpdate(currentView());
    },
  };
}

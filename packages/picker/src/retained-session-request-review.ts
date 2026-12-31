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
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
  type SearchPreviewReturnState,
} from "./search-preview-return.ts";
import { readPicks, searchView, type SearchState } from "./search-view.ts";

export type RetainedSessionSnapshot = {
  readonly items: readonly ItemInSession[];
  readonly newSession: NewSessionSupport;
};

type SearchRevision = {
  readonly id: number;
  // The previous search form stays usable until its replacement settles.
  readonly settledId: number;
  readonly pending?: Promise<PickerUpdate>;
  readonly previewPending?: boolean;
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
  savePicks(ids: readonly string[]): void;
};

function searchFormIndex(view: PickerView): number {
  return view.body.findIndex(
    (node) =>
      typeof node !== "string" &&
      node.tag === "form" &&
      node.children.some(
        (child) =>
          typeof child !== "string" && child.attrs.id === "search-text",
      ),
  );
}

/**
 * Use the same controller for direct actions and the session review. Its
 * snapshot can survive both a selection change and a failed search retry.
 */
export function createRetainedSessionSearch(
  options: SearchPickerActionLoopOptions,
): RetainedSessionSearch {
  const search = createSearchPickerActionLoop(options);
  // The underlying loop saves picks only when submitting a preview. Use its
  // return-state helpers for edits made without submitting one, too.
  let savedPicks: SearchPreviewReturnState | undefined;
  function savePicks(ids: readonly string[]) {
    const snapshot = search.currentSnapshot();
    if (!snapshot) return;
    savedPicks = updateSearchPreviewReturn(
      startSearchPreviewReturn(snapshot),
      snapshot,
      { action: ["pick-items"], item: ids },
    );
  }

  function currentView(): PickerView {
    const view = search.currentView();
    const snapshot = search.currentSnapshot();
    if (!savedPicks || !snapshot) return view;
    const index = searchFormIndex(view);
    if (index < 0) return view;
    const restored = returnToSearchResults(snapshot, savedPicks);
    // Checkboxes only edit visible skills and tools. Keep selections we
    // couldn't check in the display, never in the saved preview picks.
    if (restored.state === "results" && snapshot.state.state === "results") {
      const selectable = new Set(
        restored.rows.filter((row) => row.kind !== "belt").map((row) => row.id),
      );
      const unverified = (snapshot.state.selectedIds ?? []).filter(
        (id) => !selectable.has(id),
      );
      restored.selectedIds = [...(restored.selectedIds ?? []), ...unverified];
    }
    const results = searchView(restored);
    // A selection error prepends a notice and replaces the announcement.
    if (index === 0) return results;
    return { ...view, body: [...view.body.slice(0, index), ...results.body] };
  }

  let revision: SearchRevision = { id: 0, settledId: 0 };
  let pendingSearch: Promise<PickerUpdate> | undefined;
  let supersede: (() => void) | undefined;
  const actions: Record<string, PickerHandlers["actions"][string]> = {};
  for (const [action, handle] of Object.entries(search.actions)) {
    actions[action] = async (values) => {
      if (action === "search") savedPicks = undefined;
      const snapshot = search.currentSnapshot();
      if (action === "pick-items" && savedPicks && snapshot) {
        savedPicks = updateSearchPreviewReturn(savedPicks, snapshot, values);
      }
      const result = handle(values);
      // Only another query can supersede an outstanding search.
      if (action === "search") pendingSearch = result;
      // Wake waiters even if the previous action never settles.
      supersede?.();
      revision = {
        id: revision.id + 1,
        settledId: revision.settledId,
        pending: pendingSearch ?? result,
        previewPending: action === "view-belt" || action === "pick-items",
        superseded: new Promise<void>((resolve) => {
          supersede = resolve;
        }),
      };
      try {
        const update = await result;
        return savedPicks ? renderUpdate(currentView()) : update;
      } finally {
        if (pendingSearch === result) pendingSearch = undefined;
        // Offers rendered during loading expire when the action settles.
        if (revision.pending === result) {
          supersede = undefined;
          const id = revision.id + 1;
          revision = { id, settledId: id };
        }
      }
    };
  }
  return {
    ...search,
    actions,
    currentView,
    page: async () => renderPage(currentView()),
    currentRevision: () => revision,
    savePicks,
  };
}

export type RetainedSessionRequestOptions = {
  search: Pick<
    RetainedSessionSearch,
    | "actions"
    | "currentView"
    | "currentSnapshot"
    | "currentRevision"
    | "savePicks"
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

function sameSupport(
  previous: NewSessionSupport,
  current: NewSessionSupport,
): boolean {
  return previous.supported
    ? current.supported
    : !current.supported && previous.reason === current.reason;
}

type Review = { id: string };
type SearchOffer = {
  state: SearchState | undefined;
  revision: number;
  draft?: string;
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

// Belt forms can be nested inside individual result rows.
function withFormFields(
  node: ViewNode,
  fields: readonly ViewElement[],
): ViewNode {
  if (typeof node === "string") return node;
  if (node.tag === "form")
    return { ...node, children: [...node.children, ...fields] };
  return {
    ...node,
    children: node.children.map((child) => withFormFields(child, fields)),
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
  let offerId: string | undefined;
  let offerSequence = 0;
  let reviewSequence = 0;
  let observation = 0;
  let notice: { message: string; searchRevision?: number } | null = null;

  function isSearchScreen(view: PickerView): boolean {
    return (
      !search.currentRevision().previewPending && searchFormIndex(view) >= 0
    );
  }

  function captureEdits(values: ActionValues, view: PickerView) {
    if (!offer || offer.revision !== search.currentRevision().id) return;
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
    // Loading and failed searches can still have the previous snapshot.
    if (
      !view.body.some(
        (node) =>
          typeof node !== "string" && node.attrs.id === "pick-items-form",
      )
    )
      return;
    const picks = values.item?.length
      ? readPicks(values, state.rows)
      : { ok: true as const, ids: [] };
    if (picks.ok) search.savePicks(picks.ids);
  }

  // Keep notices and newer searches under the search controller's control.
  function currentSearch(): PickerView {
    const view = search.currentView();
    const state = search.currentSnapshot()?.state;
    const { id, settledId } = search.currentRevision();
    if (!offer || settledId !== offer.revision || state !== offer.state) {
      offerId = undefined;
      offer = { state, revision: settledId };
      return view;
    }
    if (id !== settledId) return view;
    const { draft } = offer;
    if (draft === undefined) return view;
    const body = view.body.map((node) => {
      if (typeof node !== "string" && node.tag === "form") {
        const children = node.children.map((child) =>
          typeof child !== "string" && child.attrs.id === "search-text"
            ? { ...child, attrs: { ...child.attrs, value: draft } }
            : child,
        );
        return { ...node, children };
      }
      return node;
    });
    return { ...view, body };
  }

  function currentView(): PickerView {
    const base = review ? reviewView(retained, review.id) : currentSearch();
    // Opening a review retires every form on the previous search or preview,
    // even if the search itself has not changed when delivery starts.
    const generation = el("input", {
      type: "hidden",
      name: "reviewGeneration",
      value: String(reviewSequence),
    });
    const body = review
      ? [...base.body]
      : base.body.map((node) => withFormFields(node, [generation]));
    const messages = [base.announcement];
    if (!review && !isSearchScreen(base)) {
      offerId = undefined;
    } else if (!review) {
      const section = retainedSection(retained, support);
      if (section) {
        if (support.supported) {
          offerId ??= String(++offerSequence);
          body.push(
            withFormFields(section, [
              el("input", {
                type: "hidden",
                name: "searchGeneration",
                value: String(search.currentRevision().settledId),
              }),
              el("input", { type: "hidden", name: "offer", value: offerId }),
            ]),
          );
        } else {
          body.push(section);
        }
        messages.push(retainedAnnouncement(retained));
        if (!support.supported) messages.push(support.reason);
      }
    }
    if (
      notice &&
      (notice.searchRevision === undefined ||
        notice.searchRevision === search.currentRevision().id)
    ) {
      body.unshift(el("p", {}, notice.message));
      messages.unshift(notice.message);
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
    if (delivery && pending.has(delivery.id)) {
      // A direct action on the shared controller can also start a new search.
      notice = {
        message: delivery.message,
        searchRevision: search.currentRevision().id,
      };
    }
    return renderUpdate(currentView());
  }

  function applySnapshot(next: RetainedItem[], newSession: NewSessionSupport) {
    // A withdrawn offer can still carry edits in transit, but cannot be
    // reused if support or retained items return.
    if (
      newSession.supported &&
      next.length &&
      (!support.supported || !retained.length)
    )
      offerId = undefined;
    retained = next;
    support = { ...newSession };
    notice = null;
    if (retained.length === 0) {
      if (review)
        notice = {
          message: "No unloaded items are currently marked as retained.",
        };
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
      const next = findRetained(snapshot.items);
      // A read that started before a push may have sampled either side of
      // it. Only agreement lets us proceed without another confirmation.
      if (
        startedAt !== observation &&
        (!snapshot.newSession.supported || !sameRetained(retained, next))
      ) {
        review = { id: String(++reviewSequence) };
        notice = {
          message:
            "Session updates disagree. Try again to refresh the list or go back to search.",
        };
        return update();
      }
      const reviewed = new Map(retained.map(({ id, kind }) => [id, kind]));
      applySnapshot(next, snapshot.newSession);
      if (
        review &&
        retained.some(({ id, kind }) => reviewed.get(id) !== kind)
      ) {
        review = { id: String(++reviewSequence) };
        notice = {
          message:
            "Retained items changed. Review the updated list before requesting a new session.",
        };
        return update();
      }
    } catch {
      if (active === review) {
        notice = {
          message:
            "Could not refresh retained items. Try again or go back to search.",
        };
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
      // Direct calls can omit the field. Browser forms always carry it.
      if (
        review ||
        (Object.hasOwn(values, "reviewGeneration") &&
          !matches(values, "reviewGeneration", String(reviewSequence)))
      )
        return update();
      pending.clear();
      notice = null;
      const result = handle(values);
      await waitForAction(result, search.currentRevision());
      return update();
    };
  }
  actions[OPEN] = async (values) => {
    if (
      !review &&
      offerId &&
      offer?.revision === search.currentRevision().settledId &&
      matches(values, "searchGeneration", String(offer.revision)) &&
      matches(values, "offer", offerId) &&
      confirmed(values, OPEN)
    ) {
      const view = search.currentView();
      offerId = undefined;
      if (!isSearchScreen(view)) return update();
      captureEdits(values, view);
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
      // Even an equivalent push can conflict with an outstanding read. Count
      // it, but keep the current review or delivery notice for late clicks.
      observation++;
      if (
        sameSupport(support, snapshot.newSession) &&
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

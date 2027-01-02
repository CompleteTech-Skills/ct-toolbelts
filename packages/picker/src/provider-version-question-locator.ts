/** Read-only navigation through the questions and mixed skill pins of one belt. */
import { randomUUID } from "node:crypto";
import {
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  BELT_REVIEW_RETURN_ACTION,
  type BeltReviewQuestionPage,
  type ProposedAnswerDraft,
} from "./belt-review-question-page.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const PROVIDER_VERSION_NAVIGATION_ACTION = "provider-version-navigation";

type Review = Pick<BeltReviewQuestionPage, "state" | "handle">;
type Pin = { item: ApprovalItem; path: string; status: string };
type Commits = Map<string, Pin[]>;
type Provider = {
  key: string;
  label: string;
  repositories: Map<string, Commits>;
};

// Remember the starting page while inspecting a pin on any question page.
type Position =
  | { mode: "review"; start: number }
  | { mode: "summary"; start: number; key: string }
  | {
      mode: "question";
      start: number;
      key: string;
      id: string;
      version: string;
    };

function indexReview(request: ApprovalRequest, pageSize: number) {
  const { ask, covered } = sortForApproval(request.items);
  const labels = providerDisplayLabels(request.items);
  const questions = ask.map((item, index) => ({
    item,
    number: index + 1,
    page: Math.floor(index / pageSize) + 1,
    label: labels.get(providerGroupKey(item.provider))!,
  }));
  const byId = new Map(questions.map((q) => [q.item.id, q]));
  const coveredItems = new Set(covered);
  const providers = new Map<string, Provider>();
  const ids = new Set<string>();

  // Match beltReviewProviderVersionMixSection's scope and belt order. Build
  // links from the original rows, never from the displayed text or a prefix.
  for (const item of request.items) {
    if (ids.has(item.id))
      throw new TypeError("Review rows must have unique identities");
    ids.add(item.id);
    const origin = item.origin;
    if (
      item.kind !== "skill" ||
      origin?.kind !== "skill" ||
      !origin.repo.trim() ||
      !origin.path.trim() ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(item.version)
    )
      continue;
    const key = providerGroupKey(item.provider);
    let provider = providers.get(key);
    if (!provider) {
      provider = { key, label: labels.get(key)!, repositories: new Map() };
      providers.set(key, provider);
    }
    const commits =
      provider.repositories.get(origin.repo) ?? new Map<string, Pin[]>();
    provider.repositories.set(origin.repo, commits);
    const pins = commits.get(item.version) ?? [];
    const status = byId.has(item.id)
      ? "Needs approval"
      : coveredItems.has(item)
        ? "Covered"
        : item.decision.outcome === "paused"
          ? "Paused"
          : "Unverified";
    pins.push({ item, path: origin.path, status });
    commits.set(item.version, pins);
  }
  for (const provider of providers.values()) {
    for (const [repo, commits] of provider.repositories)
      if (commits.size < 2) provider.repositories.delete(repo);
    if (!provider.repositories.size) providers.delete(provider.key);
  }
  return {
    request,
    questions,
    byId,
    providers: new Map(
      [...providers].sort(([a], [b]) => {
        if (a === b) return 0;
        if (a === providerGroupKey(null)) return 1;
        if (b === providerGroupKey(null)) return -1;
        return a < b ? -1 : 1;
      }),
    ),
    totalPages: Math.ceil(ask.length / pageSize),
  };
}

type Index = ReturnType<typeof indexReview>;
type Navigate = (label: string, destination: Position) => ViewNode;

function hasQuestion(
  index: Index,
  pin: Extract<Position, { mode: "question" }>,
) {
  const item = index.byId.get(pin.id)?.item;
  return (
    item?.origin?.kind === "skill" &&
    item.version === pin.version &&
    providerGroupKey(item.provider) === pin.key &&
    index.providers.get(pin.key)?.repositories.has(item.origin.repo)
  );
}

function flags(item: ApprovalItem) {
  return item.flags.length ? `Flags — ${item.flags.join(", ")}` : "No flags";
}

function summaryNodes(
  index: Index,
  provider: Provider,
  start: number,
  navigate: Navigate,
): ViewNode[] {
  const nodes: ViewNode[] = [
    el("h2", {}, "Skill repositories with multiple commits"),
    el("h3", {}, provider.label),
  ];
  function folder({ item, path, status }: Pin) {
    const question = index.byId.get(item.id);
    return el(
      "li",
      {},
      el("code", {}, path),
      " — ",
      el("strong", {}, status),
      " · ",
      item.name,
      " · ",
      item.trust,
      " · ",
      flags(item),
      question
        ? navigate(
            `Go to question ${question.number} on page ${question.page} — ${path}`,
            {
              mode: "question",
              start,
              key: provider.key,
              id: item.id,
              version: item.version,
            },
          )
        : el("p", {}, "No outstanding question."),
    );
  }
  for (const [repo, commits] of provider.repositories) {
    nodes.push(
      el("h4", {}, el("code", {}, repo)),
      el(
        "ul",
        {},
        ...[...commits].map(([version, pins]) =>
          el(
            "li",
            {},
            "Commit ",
            el("code", {}, version),
            el("ul", {}, ...pins.map(folder)),
          ),
        ),
      ),
    );
  }
  nodes.push(navigate("Back to review", { mode: "review", start }));
  return nodes;
}

function questionNodes(
  index: Index,
  page: number,
  pageSize: number,
  focused: Index["questions"][number] | undefined,
  draftAnswers: readonly ProposedAnswerDraft[],
): ViewNode[] {
  const offset = (page - 1) * pageSize;
  const body: ViewNode[] = [];
  const drafts = new Map(draftAnswers.map((d) => [d.itemId, d]));
  let group: string | undefined;
  for (const question of index.questions.slice(offset, offset + pageSize)) {
    const { item, label, number } = question;
    const key = providerGroupKey(item.provider);
    if (group !== key) {
      body.push(el("h3", {}, label));
      group = key;
    }
    const draft = drafts.get(item.id);
    const origin = item.origin;
    const location =
      origin?.kind === "skill"
        ? `${origin.repo} · ${origin.path}`
        : origin?.server;
    body.push(
      el(
        "section",
        question === focused ? { "aria-current": "true", tabindex: "-1" } : {},
        el(
          "h4",
          {},
          `${question === focused ? "Selected question" : "Question"} ${number} of ${index.questions.length} — ${item.kind} ${item.name}`,
        ),
        ...(location ? [el("p", {}, location)] : []),
        el("p", {}, "Version ", el("code", {}, item.version)),
        el("p", {}, "Trust — ", item.trust, " · ", flags(item)),
        el(
          "p",
          {},
          draft?.version === item.version
            ? `Unsent answer — ${draft.answer}`
            : "No unsent answer.",
        ),
      ),
    );
  }
  return body;
}

function single(values: ActionValues, field: string): string | undefined {
  const entry =
    values && Object.hasOwn(values, field) ? values[field] : undefined;
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : undefined;
}

/**
 * The question page remains the sole owner of drafts and fact reconciliation.
 * Use refresh() for updated facts, or supply a fresh page for a new request.
 */
export function createProviderVersionQuestionLocator(
  initial: Review,
  pageSize: number,
) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1)
    throw new RangeError("pageSize must be a positive integer");

  let review = initial;
  let index = indexReview(review.state().request, pageSize);
  let position: Position = { mode: "review", start: 1 };
  let revision = randomUUID();
  let notice: string | null = null;
  let requiresFreshReview = false;

  function sync(destination?: Position) {
    const current = review.state();
    const changed = current.request !== index.request;
    if (requiresFreshReview || (!changed && !destination)) return current;

    const next = changed ? indexReview(current.request, pageSize) : index;
    const target = destination ?? position;
    const start = Math.min(target.start, next.totalPages || 1);
    // Check the pin on both legs of a round trip, even when the requested
    // destination is the summary and the old question occupied a reused slot.
    const pin = target.mode === "question" ? target : position;
    notice = null;
    if (
      current.requestId !== index.request.requestId ||
      current.belt !== index.request.belt
    ) {
      position = { mode: "review", start: 1 };
      // A page owns drafts for one request only. Even identical item IDs
      // must not carry those drafts into a different belt or request.
      requiresFreshReview = true;
      notice = "The request changed. Open a fresh belt review.";
    } else if (target.mode === "review") {
      position = { mode: "review", start };
    } else if (!next.providers.has(target.key)) {
      position = { mode: "review", start };
      notice =
        pin.mode === "question" &&
        next.byId.get(pin.id)?.item.version !== pin.version
          ? "The selected pin no longer has an outstanding question. This version mix is no longer available."
          : "This provider no longer has a version mix.";
    } else if (pin.mode === "question" && !hasQuestion(next, pin)) {
      position = { mode: "summary", key: target.key, start };
      notice =
        "The selected pin no longer has an outstanding question in this version mix.";
    } else {
      position = { ...target, start };
    }
    index = next;
    revision = randomUUID();
    return current;
  }

  function state() {
    sync();
    const focused =
      position.mode === "question" ? index.byId.get(position.id) : undefined;
    return {
      requestId: index.request.requestId,
      mode: position.mode,
      providerKey: position.mode === "review" ? null : position.key,
      focusedQuestionId: focused?.item.id ?? null,
      requiresFreshReview,
      pageNumber: requiresFreshReview
        ? 0
        : (focused?.page ?? (index.totalPages ? position.start : 0)),
      totalPages: requiresFreshReview ? 0 : index.totalPages,
    };
  }

  function screen() {
    const { draftAnswers } = sync();
    const destinations = new Map<string, Position>();
    const { start } = position;
    const navigate: Navigate = (label, destination) => {
      const target = JSON.stringify(destination);
      destinations.set(target, destination);
      return actionForm(
        PROVIDER_VERSION_NAVIGATION_ACTION,
        { request: index.request.requestId, revision, target },
        el("button", { type: "submit" }, label),
      );
    };
    const body: ViewNode[] = [];
    if (notice) body.push(el("p", {}, notice));
    let announcement: string;
    if (requiresFreshReview) {
      announcement = notice!;
    } else if (position.mode === "summary") {
      const provider = index.providers.get(position.key)!;
      body.push(
        el("section", {}, ...summaryNodes(index, provider, start, navigate)),
      );
      announcement = `Version mix for ${provider.label}.`;
    } else {
      const focused =
        position.mode === "question" ? index.byId.get(position.id) : undefined;
      const page = focused?.page ?? start;
      const heading = index.totalPages
        ? `Page ${page} of ${index.totalPages}`
        : "No outstanding questions.";
      body.push(el("h2", {}, heading));
      announcement = focused
        ? `Question ${focused.number} of ${index.questions.length}. ${focused.label}. ${heading}.`
        : heading;
      body.push(...questionNodes(index, page, pageSize, focused, draftAnswers));
      if (position.mode === "question") {
        body.push(
          navigate(`Return to ${focused!.label} summary`, {
            mode: "summary",
            key: position.key,
            start,
          }),
        );
      } else {
        if (page > 1)
          body.push(
            navigate("Previous page", { mode: "review", start: page - 1 }),
          );
        if (page < index.totalPages)
          body.push(navigate("Next page", { mode: "review", start: page + 1 }));
        for (const { key, label } of index.providers.values())
          body.push(
            navigate(`Version mix for ${label}`, {
              mode: "summary",
              key,
              start,
            }),
          );
      }
    }
    const view: PickerView = {
      title: `Review ${index.request.belt}`,
      body,
      announcement: notice ?? announcement,
    };
    return { view, destinations };
  }

  // The existing return action rereads the supplied facts without reading any
  // answers. Never pass through fields from a navigation form.
  function reread() {
    review.handle({
      action: [BELT_REVIEW_RETURN_ACTION],
      request: [index.request.requestId],
    });
  }

  function refresh(next = review): PickerView {
    if (next !== review) {
      index = indexReview(next.state().request, pageSize);
      review = next;
      position = { mode: "review", start: 1 };
      notice = null;
      requiresFreshReview = false;
      revision = randomUUID();
    } else if (!requiresFreshReview) {
      reread();
    }
    return screen().view;
  }

  function handle(values: ActionValues): PickerView {
    const { view, destinations } = screen();
    const destination = destinations.get(single(values, "target") ?? "");
    if (
      !destination ||
      Object.keys(values).length !== 4 ||
      single(values, "action") !== PROVIDER_VERSION_NAVIGATION_ACTION ||
      single(values, "request") !== index.request.requestId ||
      single(values, "revision") !== revision
    ) {
      return {
        ...view,
        announcement:
          "That navigation action is unavailable. Review the current page.",
      };
    }
    // Page turns only change the visible slice. Check the latest facts when
    // entering or leaving a provider summary.
    if (position.mode === "summary" || destination.mode === "summary") reread();
    sync(destination);
    return screen().view;
  }

  return { state, view: () => screen().view, handle, refresh };
}

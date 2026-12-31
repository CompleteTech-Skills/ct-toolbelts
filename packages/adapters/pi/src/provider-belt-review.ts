import {
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "../../../picker/src/belt-approval.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type ProviderBeltReviewIntent = { type: "close" };

export type ProviderBeltReview = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(request: ApprovalRequest): void;
  view(): ScreenView;
};

type Page = "questions" | "covered" | "blocked";
type Group = { provider: string | null; label: string; items: ApprovalItem[] };

const PAGE_ACTIONS: Readonly<Record<Page, string>> = {
  questions: "show-questions",
  covered: "show-covered",
  blocked: "show-blocked",
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function label(provider: string | null): string {
  return provider ?? "Provider not known";
}

function snapshot(request: ApprovalRequest): ApprovalRequest {
  const ids = new Set<string>();
  const items = request.items.map((item) => {
    if (ids.has(item.id))
      throw new RangeError(`Duplicate approval item id: ${item.id}`);
    ids.add(item.id);
    return {
      ...item,
      flags: [...item.flags],
      decision: { ...item.decision },
      ...(item.origin === undefined ? {} : { origin: { ...item.origin } }),
    };
  });
  return { requestId: request.requestId, belt: request.belt, items };
}

function groups(items: readonly ApprovalItem[]): Group[] {
  const grouped = new Map<string, Group>();
  for (const item of items) {
    const key = JSON.stringify(item.provider);
    let group = grouped.get(key);
    if (group === undefined) {
      group = {
        provider: item.provider,
        label: label(item.provider),
        items: [],
      };
      grouped.set(key, group);
    }
    group.items.push(item);
  }
  return [...grouped.values()].sort((a, b) => {
    if (a.provider === null) return b.provider === null ? 0 : 1;
    if (b.provider === null) return -1;
    return compareCodeUnits(a.label, b.label);
  });
}

function ambiguityKey(item: ApprovalItem): string {
  return JSON.stringify([item.provider, item.name, item.version]);
}

function originDetail(item: ApprovalItem): string | null {
  if (item.kind === "skill" && item.origin?.kind === "skill")
    return `repository ${item.origin.repo} | folder ${item.origin.path}`;
  if (item.kind === "tool" && item.origin?.kind === "tool")
    return `server ${item.origin.server}`;
  return null;
}

function itemRow(item: ApprovalItem, showOrigin: boolean): ScreenRow {
  const details = [
    `${item.kind} | version ${item.version} | trust ${item.trust} | flags ${item.flags.length === 0 ? "none" : item.flags.join(", ")}`,
  ];
  if (showOrigin) {
    const origin = originDetail(item);
    if (origin !== null) details.push(origin);
  }
  if (
    item.decision.outcome === "soft-warning" ||
    (item.decision.outcome !== "allowed" &&
      item.decision.outcome !== "approval-required")
  )
    details.push(`${item.decision.outcome}: ${item.decision.reason}`);
  return {
    id: `item:${item.id}`,
    text: `${item.kind}: ${item.name}`,
    detail: details.join(" | "),
    selected: false,
  };
}

function pageItems(request: ApprovalRequest, page: Page): ApprovalItem[] {
  const sorted = sortForApproval(request.items);
  return page === "questions"
    ? sorted.ask
    : page === "covered"
      ? sorted.covered
      : sorted.blocked;
}

function makeView(request: ApprovalRequest, page: Page): ScreenView {
  const items = pageItems(request, page);
  const providerGroups = groups(items);
  const ambiguityCounts = new Map<string, number>();
  for (const item of request.items) {
    const key = ambiguityKey(item);
    ambiguityCounts.set(key, (ambiguityCounts.get(key) ?? 0) + 1);
  }
  const rows: ScreenRow[] = [];
  for (const group of providerGroups) {
    rows.push({
      id: `provider:${JSON.stringify(group.provider)}`,
      text: group.label,
      detail: `${group.items.length} ${page === "questions" ? "item(s) needing approval" : page === "covered" ? "covered item(s)" : "blocked item(s)"}`,
      selected: false,
    });
    rows.push(
      ...group.items.map((item) =>
        itemRow(item, (ambiguityCounts.get(ambiguityKey(item)) ?? 0) > 1),
      ),
    );
  }
  const counts = sortForApproval(request.items);
  const actions: ScreenAction[] = [
    {
      id: PAGE_ACTIONS.questions,
      label: `Questions (${counts.ask.length})`,
      enabled: page !== "questions",
      confirm: false,
    },
    {
      id: PAGE_ACTIONS.covered,
      label: `Covered (${counts.covered.length})`,
      enabled: counts.covered.length > 0 && page !== "covered",
      confirm: false,
    },
    {
      id: PAGE_ACTIONS.blocked,
      label: `Blocked (${counts.blocked.length})`,
      enabled: counts.blocked.length > 0 && page !== "blocked",
      confirm: false,
    },
  ];
  const pageTitle =
    page === "questions"
      ? "Questions"
      : page === "covered"
        ? "Covered items"
        : "Blocked items";
  return {
    title: `Review belt: ${request.belt}`,
    query: "",
    notices: [
      `${pageTitle}: ${items.length}. Provider groups and item details are read only.`,
      `Request ${request.requestId}`,
    ],
    rows,
    actions,
  };
}

export function providerBeltReviewView(request: ApprovalRequest): ScreenView {
  return makeView(snapshot(request), "questions");
}

export function createProviderBeltReview(
  initialRequest: ApprovalRequest,
  emit: (intent: ProviderBeltReviewIntent) => void,
): ProviderBeltReview {
  let current = snapshot(initialRequest);
  let page: Page = "questions";
  let currentView = makeView(current, page);
  const screen = createScreen(currentView, (event: ScreenEvent) => {
    if (event.type === "close") {
      emit({ type: "close" });
      return;
    }
    if (event.type !== "action") return;
    const next = (Object.entries(PAGE_ACTIONS) as [Page, string][]).find(
      ([candidate, id]) =>
        id === event.actionId &&
        makeView(current, page).actions.some(
          (action) => action.id === id && action.enabled,
        ) &&
        candidate !== page,
    )?.[0];
    if (next === undefined) return;
    page = next;
    currentView = makeView(current, page);
    screen.update(currentView);
  });

  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    refresh(request) {
      current = snapshot(request);
      currentView = makeView(current, page);
      screen.update(currentView);
    },
    view: () => ({
      ...currentView,
      notices: [...currentView.notices],
      rows: currentView.rows.map((row) => ({ ...row })),
      actions: currentView.actions.map((action) => ({ ...action })),
    }),
  };
}

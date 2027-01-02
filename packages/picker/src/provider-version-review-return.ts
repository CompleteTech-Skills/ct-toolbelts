/**
 * Read-only navigation controller that composes provider group navigation and
 * version directory navigation over a single approval request so a reviewer can
 * inspect one member's version details and return to its provider group without
 * losing context. Never grants approvals or stores decisions.
 */

import {
  providerDisplayLabels,
  providerGroupKey,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
  createBeltReviewProviderNavigation,
  type BeltReviewProviderGroup,
} from "./belt-review-provider-navigation.ts";
import {
  createBeltReviewVersionNavigation,
  navigateBeltReviewVersionEntry,
  type BeltReviewVersionEntry,
  type BeltReviewVersionNavigation,
} from "./belt-review-version-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const PROVIDER_VERSION_OPEN_ACTION = "provider-version-open";
export const PROVIDER_VERSION_RETURN_ACTION = "provider-version-return";

const FALLBACK_PROVIDER_LABEL = "Provider not known";

export type ProviderVersionReturnToken = {
  readonly key: string;
  readonly requestId: string;
  readonly providerKey: string;
  readonly providerTargetId: string | null;
  readonly itemId: string;
  readonly version: string;
  readonly versionKey: string;
};

export type ProviderVersionReviewMode = "providers" | "version";

export type ProviderVersionReviewState = {
  readonly requestId: string;
  readonly belt: string;
  readonly mode: ProviderVersionReviewMode;
  readonly focusedProviderKey: string | null;
  readonly focusedProviderTargetId: string | null;
  readonly focusedProviderLabel: string | null;
  readonly focusedProviderIndex: number;
  readonly providerGroups: readonly BeltReviewProviderGroup[];
  readonly versionNavigation: BeltReviewVersionNavigation;
  readonly activeVersionEntry: BeltReviewVersionEntry | null;
  readonly activeVersionItem: ApprovalItem | null;
  readonly returnToken: ProviderVersionReturnToken | null;
  readonly questionIds: readonly string[];
  readonly totalOutstanding: number;
  readonly lastStatus: "ready" | "opened" | "returned" | "stale" | "ignored";
  readonly readOnly: true;
};

export type ProviderVersionReviewReturnResult =
  | {
      readonly status: "opened";
      readonly entry: BeltReviewVersionEntry;
      readonly item: ApprovalItem;
      readonly returnToken: ProviderVersionReturnToken;
      readonly view: PickerView;
    }
  | {
      readonly status: "returned";
      readonly providerKey: string;
      readonly providerTargetId: string | null;
      readonly providerLabel: string | null;
      readonly itemId: string;
      readonly questionIds: readonly string[];
      readonly view: PickerView;
    }
  | {
      readonly status: "stale";
      readonly view: PickerView;
    };

export type ProviderVersionReviewReturn = {
  state(): ProviderVersionReviewState;
  view(): PickerView;
  openVersion(versionKey: string): ProviderVersionReviewReturnResult;
  returnToGroup(tokenKey?: string): ProviderVersionReviewReturnResult;
  handle(values: ActionValues): PickerView;
  refresh(nextRequest: ApprovalRequest): PickerView;
};

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) && entry.length === 1 ? (entry[0] ?? null) : null;
}

function cloneItem(item: ApprovalItem): ApprovalItem {
  return Object.freeze({
    id: item.id,
    kind: item.kind,
    name: item.name,
    version: item.version,
    provider: item.provider,
    trust: item.trust,
    flags: Object.freeze([...item.flags]),
    decision: Object.freeze({ ...item.decision }),
    ...(item.origin === undefined
      ? {}
      : { origin: Object.freeze({ ...item.origin }) }),
  });
}

function cloneRequest(request: ApprovalRequest): ApprovalRequest {
  const seenIds = new Set<string>();
  const items = request.items.map((item) => {
    if (seenIds.has(item.id)) {
      throw new TypeError("Review rows must have unique identities");
    }
    seenIds.add(item.id);
    return cloneItem(item);
  });
  return Object.freeze({
    requestId: request.requestId,
    belt: request.belt,
    items: Object.freeze(items),
  });
}

function buildReturnTokenKey(
  requestId: string,
  providerKey: string,
  providerTargetId: string | null,
  itemId: string,
  version: string,
  versionKey: string,
): string {
  return JSON.stringify([
    requestId,
    providerKey,
    providerTargetId,
    itemId,
    version,
    versionKey,
  ]);
}

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function originDetails(item: ApprovalItem): ViewNode[] {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return [
      el("p", {}, "Repository: ", item.origin.repo),
      el("p", {}, "Folder: ", item.origin.path),
    ];
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return [el("p", {}, "Server: ", item.origin.server)];
  }
  return [];
}

function itemStatusText(item: ApprovalItem): string {
  if (item.decision.outcome === "approval-required") return "Needs approval";
  if (
    item.decision.outcome === "allowed" ||
    item.decision.outcome === "soft-warning"
  ) {
    return "Already covered — no new question";
  }
  return "Not asked for approval";
}

function flagsSummary(flags: readonly string[]): string {
  return flags.length === 0 ? "No flags" : flags.join(", ");
}

function attachOpenVersionButtons(
  baseView: PickerView,
  requestId: string,
  groups: readonly BeltReviewProviderGroup[],
  versionKeyByItemId: ReadonlyMap<string, string>,
): PickerView {
  const groupByTargetId = new Map(
    groups.map((group) => [group.targetId, group]),
  );

  const body = baseView.body.map((node) => {
    if (!isViewElement(node) || node.tag !== "section") return node;
    const heading = node.children.find(
      (child): child is ViewElement =>
        isViewElement(child) &&
        child.tag === "h3" &&
        typeof child.attrs.id === "string",
    );
    if (heading === undefined || typeof heading.attrs.id !== "string") {
      return node;
    }
    const group = groupByTargetId.get(heading.attrs.id);
    if (group === undefined) return node;

    let itemIndex = 0;
    const nextChildren = node.children.map((child) => {
      if (!isViewElement(child) || child.tag !== "section") return child;
      const item = group.items[itemIndex];
      itemIndex += 1;
      if (item === undefined) return child;
      const versionKey = versionKeyByItemId.get(item.id);
      if (versionKey === undefined) return child;
      return el(
        "section",
        child.attrs,
        ...child.children,
        actionForm(
          PROVIDER_VERSION_OPEN_ACTION,
          { request: requestId, versionKey },
          el(
            "button",
            { type: "submit" },
            `View version details for ${item.name}`,
          ),
        ),
      );
    });
    return el(node.tag, node.attrs, ...nextChildren);
  });

  return {
    title: baseView.title,
    body,
    announcement: baseView.announcement,
  };
}

/**
 * Create a read-only navigation controller composing provider group navigation
 * and version directory navigation over a single approval request.
 */
export function createProviderVersionReviewReturn(
  initialRequest: ApprovalRequest,
): ProviderVersionReviewReturn {
  let request = cloneRequest(initialRequest);
  let labels = providerDisplayLabels(request.items);
  const providerNav = createBeltReviewProviderNavigation(request);
  let versionNav = createBeltReviewVersionNavigation(request);
  let versionKeyByItemId = new Map(
    versionNav.entries.map((entry) => [entry.targetId, entry.key]),
  );

  let mode: ProviderVersionReviewMode = "providers";
  let activeVersionEntry: BeltReviewVersionEntry | null = null;
  let activeVersionItem: ApprovalItem | null = null;
  let returnToken: ProviderVersionReturnToken | null = null;
  let lastStatus: ProviderVersionReviewState["lastStatus"] = "ready";

  function rebuildIndexes(nextRequest: ApprovalRequest): void {
    request = cloneRequest(nextRequest);
    labels = providerDisplayLabels(request.items);
    providerNav.refresh(request);
    versionNav = createBeltReviewVersionNavigation(request);
    versionKeyByItemId = new Map(
      versionNav.entries.map((entry) => [entry.targetId, entry.key]),
    );
  }

  function findGroupByKey(
    providerKey: string,
  ): BeltReviewProviderGroup | undefined {
    return providerNav
      .state()
      .groups.find((group) => group.key === providerKey);
  }

  function state(): ProviderVersionReviewState {
    const providerState = providerNav.state();
    const focusedGroup =
      providerState.focusedIndex >= 0 &&
      providerState.focusedIndex < providerState.groups.length
        ? providerState.groups[providerState.focusedIndex]
        : null;
    return Object.freeze({
      requestId: request.requestId,
      belt: request.belt,
      mode,
      focusedProviderKey: providerState.focusedKey,
      focusedProviderTargetId: providerState.focusedTargetId,
      focusedProviderLabel: focusedGroup?.label ?? null,
      focusedProviderIndex: providerState.focusedIndex,
      providerGroups: providerState.groups,
      versionNavigation: versionNav,
      activeVersionEntry,
      activeVersionItem,
      returnToken,
      questionIds: versionNav.questionIds,
      totalOutstanding: providerState.totalOutstanding,
      lastStatus,
      readOnly: true as const,
    });
  }

  function renderProvidersView(): PickerView {
    return attachOpenVersionButtons(
      providerNav.view(),
      request.requestId,
      providerNav.state().groups,
      versionKeyByItemId,
    );
  }

  function renderVersionView(): PickerView {
    if (
      activeVersionEntry === null ||
      activeVersionItem === null ||
      returnToken === null
    ) {
      return renderProvidersView();
    }
    const providerLabel =
      labels.get(returnToken.providerKey) ?? FALLBACK_PROVIDER_LABEL;
    const flags = flagsSummary(activeVersionItem.flags);
    const statusText = itemStatusText(activeVersionItem);
    const body: ViewNode[] = [
      el("p", {}, `Review version details in ${request.belt}.`),
      el(
        "section",
        { "aria-label": "Item version details" },
        el("h2", {}, `${activeVersionItem.kind}: ${activeVersionItem.name}`),
        el("p", {}, "Provider: ", providerLabel),
        ...originDetails(activeVersionItem),
        el("p", {}, "Version: ", activeVersionItem.version),
        el("p", {}, "Trust: ", activeVersionItem.trust),
        el("p", {}, "Flags: ", flags),
        el("p", {}, "Status: ", statusText),
      ),
      actionForm(
        PROVIDER_VERSION_RETURN_ACTION,
        {
          request: request.requestId,
          returnKey: returnToken.key,
        },
        el(
          "button",
          {
            ...(returnToken.providerTargetId === null
              ? {}
              : { id: returnToken.providerTargetId }),
            type: "submit",
          },
          "Back to provider group",
        ),
      ),
    ];
    return {
      title: "Review item version",
      body,
      announcement: `Viewing version ${activeVersionItem.version} for ${activeVersionItem.name} (${providerLabel}). Trust: ${activeVersionItem.trust}. Flags: ${flags}. ${statusText}.`,
    };
  }

  function view(): PickerView {
    return mode === "version" ? renderVersionView() : renderProvidersView();
  }

  function openVersion(versionKey: string): ProviderVersionReviewReturnResult {
    const result = navigateBeltReviewVersionEntry(versionNav, versionKey);
    if (result.status !== "selected") {
      lastStatus = "stale";
      return { status: "stale", view: view() };
    }

    const entry = versionNav.entries.find(
      (candidate) => candidate.key === versionKey,
    );
    if (entry === undefined) {
      lastStatus = "stale";
      return { status: "stale", view: view() };
    }

    const providerKey = providerGroupKey(result.item.provider);
    const group = findGroupByKey(providerKey);
    const providerTargetId = group?.targetId ?? null;

    // Focus the owning provider group when the item is in an active group.
    if (group !== undefined) {
      providerNav.handle({
        action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
        request: [request.requestId],
        group: [group.targetId],
      });
    }

    const token: ProviderVersionReturnToken = Object.freeze({
      key: buildReturnTokenKey(
        request.requestId,
        providerKey,
        providerTargetId,
        result.item.id,
        result.item.version,
        entry.key,
      ),
      requestId: request.requestId,
      providerKey,
      providerTargetId,
      itemId: result.item.id,
      version: result.item.version,
      versionKey: entry.key,
    });

    activeVersionEntry = entry;
    activeVersionItem = result.item;
    returnToken = token;
    mode = "version";
    lastStatus = "opened";

    return {
      status: "opened",
      entry,
      item: result.item,
      returnToken: token,
      view: renderVersionView(),
    };
  }

  function returnToGroup(tokenKey?: string): ProviderVersionReviewReturnResult {
    if (mode !== "version" || returnToken === null) {
      lastStatus = "stale";
      return { status: "stale", view: view() };
    }
    const expectedKey = returnToken.key;
    if (tokenKey !== undefined && tokenKey !== expectedKey) {
      lastStatus = "stale";
      return { status: "stale", view: view() };
    }
    if (returnToken.requestId !== request.requestId) {
      lastStatus = "stale";
      return { status: "stale", view: view() };
    }

    const currentItem = versionNav.rows.get(returnToken.itemId);
    if (
      currentItem === undefined ||
      currentItem.version !== returnToken.version ||
      providerGroupKey(currentItem.provider) !== returnToken.providerKey
    ) {
      lastStatus = "stale";
      return { status: "stale", view: view() };
    }

    const targetGroup = findGroupByKey(returnToken.providerKey);
    if (returnToken.providerTargetId !== (targetGroup?.targetId ?? null)) {
      lastStatus = "stale";
      return { status: "stale", view: view() };
    }
    const providerKey = returnToken.providerKey;
    const itemId = returnToken.itemId;
    const providerTargetId = targetGroup?.targetId ?? null;
    let providerLabel: string | null = labels.get(providerKey) ?? null;

    if (targetGroup !== undefined) {
      providerLabel = targetGroup.label;
      providerNav.handle({
        action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
        request: [request.requestId],
        group: [targetGroup.targetId],
      });
    }

    mode = "providers";
    activeVersionEntry = null;
    activeVersionItem = null;
    returnToken = null;
    lastStatus = "returned";

    return {
      status: "returned",
      providerKey,
      providerTargetId,
      providerLabel,
      itemId,
      questionIds: versionNav.questionIds,
      view: renderProvidersView(),
    };
  }

  return {
    state,
    view,
    openVersion,
    returnToGroup,
    handle(values) {
      const postedRequest = singleValue(values, "request");
      if (postedRequest !== request.requestId) {
        lastStatus = "ignored";
        return view();
      }
      const action = singleValue(values, "action");
      if (action === PROVIDER_VERSION_OPEN_ACTION) {
        const versionKey = singleValue(values, "versionKey");
        if (versionKey === null) {
          lastStatus = "stale";
          return view();
        }
        return openVersion(versionKey).view;
      }
      if (action === PROVIDER_VERSION_RETURN_ACTION) {
        const postedReturnKey = singleValue(values, "returnKey");
        if (postedReturnKey === null) {
          lastStatus = "stale";
          return view();
        }
        return returnToGroup(postedReturnKey).view;
      }
      if (
        mode === "providers" &&
        (action === BELT_REVIEW_PROVIDER_FOCUS_ACTION ||
          action === BELT_REVIEW_PROVIDER_PREVIOUS_ACTION ||
          action === BELT_REVIEW_PROVIDER_NEXT_ACTION)
      ) {
        providerNav.handle(values);
        lastStatus = "ready";
        return renderProvidersView();
      }
      lastStatus = "ignored";
      return view();
    },
    refresh(nextRequest) {
      rebuildIndexes(nextRequest);
      mode = "providers";
      activeVersionEntry = null;
      activeVersionItem = null;
      returnToken = null;
      lastStatus = "ready";
      return renderProvidersView();
    },
  };
}

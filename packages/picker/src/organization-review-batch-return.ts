/**
 * Ephemeral resume state for an interrupted review of unchecked organization
 * memberships. Consumes supplied snapshots and a local cursor login, rebuilds
 * the remaining unchecked warning list, and reuses the existing membership
 * overview and warning wording. Never signs in, checks real membership, saves
 * settings, mutates inputs, or turns a review into consent.
 */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION,
  ORGANIZATION_MEMBERSHIP_PAGE_SIZE,
  ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION,
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  organizationMembershipOverview,
  readOrganizationMembershipOverview,
  type OrganizationMembershipFact,
} from "./organization-membership-overview.ts";
import {
  organizationWarningView,
  type OrganizationWarningReview,
} from "./organization-warning-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const ORGANIZATION_REVIEW_BATCH_ACTION = "organization-review-batch";

export type OrganizationReviewCursor = {
  readonly login: string | null;
};

export type OrganizationReviewBatchStatus =
  | "empty"
  | "complete"
  | "resumed"
  | "selected-confirmed"
  | "selected-removed"
  | "cancelled";

export type OrganizationReviewBatchOptions = {
  readonly facts?: readonly OrganizationMembershipFact[];
  readonly previousOrganizations?: readonly OwnOrganization[];
  readonly cancelled?: boolean;
  readonly overviewPage?: number;
  readonly returnOrganization?: string;
};

export type OrganizationReviewBatchReturnResult = {
  readonly status: OrganizationReviewBatchStatus;
  readonly previousOrganization: string | null;
  readonly selectedOrganization: string | null;
  readonly selectedIndex: number;
  readonly cursor: OrganizationReviewCursor;
  readonly remaining: readonly OwnOrganization[];
  readonly remainingCount: number;
  readonly addedUnchecked: readonly string[];
  readonly allWarningsCleared: boolean;
  readonly ephemeral: true;
  readonly granted: false;
  readonly explanation: string;
  readonly warningReview: OrganizationWarningReview | null;
  readonly overview: PickerView;
  readonly view: PickerView;
};

function normalizedLogin(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 39 ||
    !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value)
  ) {
    return null;
  }
  return value.toLowerCase();
}

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function isCancelled(
  values: ActionValues,
  options?: OrganizationReviewBatchOptions,
): boolean {
  return (
    options?.cancelled === true ||
    singleValue(values, "action") === "cancel" ||
    singleValue(values, "cancel") === "yes"
  );
}

/**
 * Index supplied organizations by normalized lowercase login.
 * Fails closed: if the same login appears as both confirmed and unchecked,
 * keep it as unchecked so its warning stays visible.
 */
function indexOrganizations(
  organizations: readonly OwnOrganization[],
): Map<string, OwnOrganization["membership"]> {
  const indexed = new Map<string, OwnOrganization["membership"]>();
  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const status =
      organization.membership === "confirmed" ? "confirmed" : "unchecked";
    const existing = indexed.get(login);
    if (existing === undefined || status === "unchecked") {
      indexed.set(login, status);
    }
  }
  return indexed;
}

function uncheckedListFromIndex(
  indexed: ReadonlyMap<string, OwnOrganization["membership"]>,
): readonly OwnOrganization[] {
  const remaining: OwnOrganization[] = [];
  for (const [login, membership] of indexed) {
    if (membership === "unchecked") {
      remaining.push(Object.freeze({ login, membership: "unchecked" }));
    }
  }
  return Object.freeze(remaining);
}

function findAddedUnchecked(
  indexed: ReadonlyMap<string, OwnOrganization["membership"]>,
  previousOrganizations?: readonly OwnOrganization[],
): readonly string[] {
  if (previousOrganizations === undefined) return Object.freeze([]);
  const previousIndex = indexOrganizations(previousOrganizations);
  const added: string[] = [];
  for (const [login, membership] of indexed) {
    if (
      membership === "unchecked" &&
      previousIndex.get(login) !== "unchecked"
    ) {
      added.push(login);
    }
  }
  return Object.freeze(added);
}

function freezeCursor(login: string | null): OrganizationReviewCursor {
  return Object.freeze({ login });
}

function cursorLoginFrom(cursor: OrganizationReviewCursor | null | undefined): {
  readonly normalized: string | null;
  readonly invalid: boolean;
} {
  if (cursor === null || cursor === undefined || cursor.login === null) {
    return { normalized: null, invalid: false };
  }
  const normalized = normalizedLogin(cursor.login);
  return { normalized, invalid: normalized === null };
}

function navigationControls(
  remaining: readonly OwnOrganization[],
  selectedIndex: number,
  selectedOrganization: string | null,
): ViewNode {
  const controls: ViewNode[] = [];
  if (selectedOrganization !== null && remaining.length > 0) {
    if (selectedIndex > 0) {
      controls.push(
        actionForm(
          ORGANIZATION_REVIEW_BATCH_ACTION,
          { move: "previous", cursor: selectedOrganization },
          el("button", { type: "submit" }, "Previous unchecked"),
        ),
      );
    }
    if (selectedIndex >= 0 && selectedIndex < remaining.length - 1) {
      controls.push(
        actionForm(
          ORGANIZATION_REVIEW_BATCH_ACTION,
          { move: "next", cursor: selectedOrganization },
          el("button", { type: "submit" }, "Next unchecked"),
        ),
      );
    }
  }
  if (selectedOrganization !== null) {
    controls.push(
      actionForm(
        ORGANIZATION_REVIEW_BATCH_ACTION,
        { move: "refresh", cursor: selectedOrganization },
        el("button", { type: "submit" }, "Refresh review"),
      ),
    );
  }
  controls.push(
    actionForm("cancel", {}, el("button", { type: "submit" }, "Cancel review")),
  );
  return el("div", {}, ...controls);
}

function remainingListNode(
  remaining: readonly OwnOrganization[],
  selectedOrganization: string | null,
  addedUnchecked: ReadonlySet<string>,
): ViewNode {
  if (remaining.length === 0) {
    return el("p", {}, "No unchecked organization warnings remain.");
  }
  return el(
    "section",
    {},
    el("h2", {}, `Remaining unchecked warnings (${remaining.length})`),
    el(
      "ul",
      {},
      ...remaining.map((entry) => {
        const isSelected = entry.login === selectedOrganization;
        const isNew = addedUnchecked.has(entry.login);
        const suffixParts: string[] = [];
        if (isSelected) suffixParts.push("currently reviewing");
        if (isNew) suffixParts.push("newly unchecked");
        const label =
          suffixParts.length > 0
            ? `${entry.login} (${suffixParts.join(", ")})`
            : entry.login;
        return el(
          "li",
          {},
          isSelected ? el("strong", {}, label) : label,
          isSelected
            ? ""
            : actionForm(
                ORGANIZATION_REVIEW_BATCH_ACTION,
                { move: "select", organization: entry.login },
                el("button", { type: "submit" }, `Review ${entry.login}`),
              ),
        );
      }),
    ),
  );
}

function buildView(params: {
  readonly explanation: string;
  readonly status: OrganizationReviewBatchStatus;
  readonly remaining: readonly OwnOrganization[];
  readonly selectedOrganization: string | null;
  readonly selectedIndex: number;
  readonly addedUnchecked: readonly string[];
  readonly previousWarning: OrganizationWarningReview | null;
  readonly warningReview: OrganizationWarningReview | null;
  readonly overview: PickerView;
}): PickerView {
  const {
    explanation,
    status,
    remaining,
    selectedOrganization,
    selectedIndex,
    addedUnchecked,
    previousWarning,
    warningReview,
    overview,
  } = params;

  const body: ViewNode[] = [el("p", {}, explanation)];

  if (status === "empty") {
    body.push(...overview.body);
    return Object.freeze({
      title: "Organization membership review",
      body: Object.freeze(body),
      announcement: explanation,
    });
  }

  if (previousWarning !== null) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Previous selection update"),
        ...previousWarning.view.body,
      ),
    );
  }

  if (status === "cancelled") {
    body.push(
      el("section", {}, el("h2", {}, overview.title), ...overview.body),
    );
    body.push(
      el(
        "p",
        {},
        "Navigation is ephemeral. No organization was marked, no settings were saved, and no permissions were granted.",
      ),
    );
    return Object.freeze({
      title: "Organization membership review",
      body: Object.freeze(body),
      announcement: explanation,
    });
  }

  if (warningReview !== null) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, `Current warning: ${selectedOrganization}`),
        ...warningReview.view.body,
      ),
    );
  }

  body.push(
    remainingListNode(remaining, selectedOrganization, new Set(addedUnchecked)),
    navigationControls(remaining, selectedIndex, selectedOrganization),
    el("section", {}, el("h2", {}, overview.title), ...overview.body),
    el(
      "p",
      {},
      "Navigation is ephemeral. This review never signs in, checks real membership, saves settings, or grants permissions.",
    ),
  );

  return Object.freeze({
    title: "Organization membership review",
    body: Object.freeze(body),
    announcement: explanation,
  });
}

function makeUncheckedWarning(
  login: string,
  organizations: readonly OwnOrganization[],
  facts: readonly OrganizationMembershipFact[],
): OrganizationWarningReview {
  const response = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: [login],
    },
    organizations,
    facts,
  );
  if (response.status !== "review") {
    throw new Error("Selected organization is missing from the saved list.");
  }
  return response.review;
}

function makeConfirmedNotice(login: string): OrganizationWarningReview {
  return organizationWarningView(login, {
    status: "marked",
    organizations: [{ login, membership: "confirmed" }],
    warning: null,
  });
}

function clearedSuffix(remaining: readonly OwnOrganization[]): string {
  return remaining.length === 0
    ? " No unchecked organization warnings remain."
    : ` Continuing with ${remaining[0].login}; ${remaining.length} unchecked ${remaining.length === 1 ? "warning remains" : "warnings remain"}.`;
}

function addedSuffix(addedUnchecked: readonly string[]): string {
  if (addedUnchecked.length === 0) return "";
  const label = addedUnchecked.length === 1 ? "entry" : "entries";
  return ` Newly unchecked ${label} kept visible: ${addedUnchecked.join(", ")}.`;
}

/**
 * Rebuild the remaining unchecked warning list after a refresh and restore the
 * ephemeral cursor for the organization the person was reading.
 */
export function resumeOrganizationReviewBatch(
  organizations: readonly OwnOrganization[] = noOrganizations,
  cursor: OrganizationReviewCursor | null = null,
  options?: OrganizationReviewBatchOptions,
): OrganizationReviewBatchReturnResult {
  const facts = options?.facts ?? [];
  const indexed = indexOrganizations(organizations);
  const remaining = uncheckedListFromIndex(indexed);
  const addedUnchecked = findAddedUnchecked(
    indexed,
    options?.previousOrganizations,
  );
  const overview = organizationMembershipOverview(
    organizations,
    facts,
    options?.overviewPage ?? 0,
  );
  const { normalized: cursorLogin, invalid: invalidCursor } =
    cursorLoginFrom(cursor);

  if (options?.cancelled === true) {
    const subject =
      cursorLogin === null ? "this organization review" : cursorLogin;
    const returnLogin = normalizedLogin(options.returnOrganization);
    const removedPrefix =
      returnLogin !== null && !indexed.has(returnLogin)
        ? `${returnLogin} was removed from the organization list. `
        : "";
    const explanation = `${removedPrefix}Organization membership review for ${subject} was cancelled. No organization was marked, no settings were saved, and no permissions were granted.`;
    return Object.freeze({
      status: "cancelled",
      previousOrganization: cursorLogin,
      selectedOrganization: null,
      selectedIndex: -1,
      cursor: freezeCursor(null),
      remaining,
      remainingCount: remaining.length,
      addedUnchecked,
      allWarningsCleared: false,
      ephemeral: true,
      granted: false,
      explanation,
      warningReview: null,
      overview,
      view: buildView({
        explanation,
        status: "cancelled",
        remaining,
        selectedOrganization: null,
        selectedIndex: -1,
        addedUnchecked,
        previousWarning: null,
        warningReview: null,
        overview,
      }),
    });
  }

  if (organizations.length === 0) {
    const baseEmpty =
      "No organizations are marked as yours. No provider is automatically considered your own.";
    const explanation =
      cursorLogin === null
        ? baseEmpty
        : `${cursorLogin} was removed from the organization list. ${baseEmpty}`;
    const status: OrganizationReviewBatchStatus =
      cursorLogin === null ? "empty" : "selected-removed";
    return Object.freeze({
      status,
      previousOrganization: cursorLogin,
      selectedOrganization: null,
      selectedIndex: -1,
      cursor: freezeCursor(null),
      remaining,
      remainingCount: 0,
      addedUnchecked,
      allWarningsCleared: cursorLogin !== null,
      ephemeral: true,
      granted: false,
      explanation,
      warningReview: null,
      overview,
      view: buildView({
        explanation,
        status: "empty",
        remaining,
        selectedOrganization: null,
        selectedIndex: -1,
        addedUnchecked,
        previousWarning: null,
        warningReview: null,
        overview,
      }),
    });
  }

  if (cursorLogin !== null) {
    const currentStatus = indexed.get(cursorLogin);
    if (currentStatus === "unchecked") {
      const selectedIndex = remaining.findIndex(
        (entry) => entry.login === cursorLogin,
      );
      const warningReview = makeUncheckedWarning(
        cursorLogin,
        organizations,
        facts,
      );
      const explanation = `Resumed reviewing ${cursorLogin} (${selectedIndex + 1} of ${remaining.length} unchecked ${remaining.length === 1 ? "warning" : "warnings"}).${addedSuffix(addedUnchecked)}`;
      return Object.freeze({
        status: "resumed",
        previousOrganization: cursorLogin,
        selectedOrganization: cursorLogin,
        selectedIndex,
        cursor: freezeCursor(cursorLogin),
        remaining,
        remainingCount: remaining.length,
        addedUnchecked,
        allWarningsCleared: false,
        ephemeral: true,
        granted: false,
        explanation,
        warningReview,
        overview,
        view: buildView({
          explanation,
          status: "resumed",
          remaining,
          selectedOrganization: cursorLogin,
          selectedIndex,
          addedUnchecked,
          previousWarning: null,
          warningReview,
          overview,
        }),
      });
    }

    if (currentStatus === "confirmed") {
      const nextLogin = remaining.length > 0 ? remaining[0].login : null;
      const selectedIndex = nextLogin === null ? -1 : 0;
      const previousWarning = makeConfirmedNotice(cursorLogin);
      const warningReview =
        nextLogin === null
          ? null
          : makeUncheckedWarning(nextLogin, organizations, facts);
      const explanation = `${cursorLogin} is now confirmed and was removed from the unchecked warning list.${clearedSuffix(remaining)}${addedSuffix(addedUnchecked)}`;
      return Object.freeze({
        status: "selected-confirmed",
        previousOrganization: cursorLogin,
        selectedOrganization: nextLogin,
        selectedIndex,
        cursor: freezeCursor(nextLogin),
        remaining,
        remainingCount: remaining.length,
        addedUnchecked,
        allWarningsCleared: remaining.length === 0,
        ephemeral: true,
        granted: false,
        explanation,
        warningReview,
        overview,
        view: buildView({
          explanation,
          status: "selected-confirmed",
          remaining,
          selectedOrganization: nextLogin,
          selectedIndex,
          addedUnchecked,
          previousWarning,
          warningReview,
          overview,
        }),
      });
    }

    const nextLogin = remaining.length > 0 ? remaining[0].login : null;
    const selectedIndex = nextLogin === null ? -1 : 0;
    const warningReview =
      nextLogin === null
        ? null
        : makeUncheckedWarning(nextLogin, organizations, facts);
    const explanation = `${cursorLogin} was removed from the organization list.${clearedSuffix(remaining)}${addedSuffix(addedUnchecked)}`;
    return Object.freeze({
      status: "selected-removed",
      previousOrganization: cursorLogin,
      selectedOrganization: nextLogin,
      selectedIndex,
      cursor: freezeCursor(nextLogin),
      remaining,
      remainingCount: remaining.length,
      addedUnchecked,
      allWarningsCleared: remaining.length === 0,
      ephemeral: true,
      granted: false,
      explanation,
      warningReview,
      overview,
      view: buildView({
        explanation,
        status: "selected-removed",
        remaining,
        selectedOrganization: nextLogin,
        selectedIndex,
        addedUnchecked,
        previousWarning: null,
        warningReview,
        overview,
      }),
    });
  }

  if (remaining.length === 0) {
    const explanation = invalidCursor
      ? "The saved review cursor login is invalid. No unchecked organization warnings remain."
      : "No unchecked organization warnings remain.";
    return Object.freeze({
      status: "complete",
      previousOrganization: null,
      selectedOrganization: null,
      selectedIndex: -1,
      cursor: freezeCursor(null),
      remaining,
      remainingCount: 0,
      addedUnchecked,
      allWarningsCleared: true,
      ephemeral: true,
      granted: false,
      explanation,
      warningReview: null,
      overview,
      view: buildView({
        explanation,
        status: "complete",
        remaining,
        selectedOrganization: null,
        selectedIndex: -1,
        addedUnchecked,
        previousWarning: null,
        warningReview: null,
        overview,
      }),
    });
  }

  const firstLogin = remaining[0].login;
  const warningReview = makeUncheckedWarning(firstLogin, organizations, facts);
  const explanation = invalidCursor
    ? `The saved review cursor login is invalid. Starting review at ${firstLogin} (1 of ${remaining.length} unchecked ${remaining.length === 1 ? "warning" : "warnings"}).${addedSuffix(addedUnchecked)}`
    : `Reviewing ${firstLogin} (1 of ${remaining.length} unchecked ${remaining.length === 1 ? "warning" : "warnings"}).${addedSuffix(addedUnchecked)}`;
  return Object.freeze({
    status: "resumed",
    previousOrganization: null,
    selectedOrganization: firstLogin,
    selectedIndex: 0,
    cursor: freezeCursor(firstLogin),
    remaining,
    remainingCount: remaining.length,
    addedUnchecked,
    allWarningsCleared: false,
    ephemeral: true,
    granted: false,
    explanation,
    warningReview,
    overview,
    view: buildView({
      explanation,
      status: "resumed",
      remaining,
      selectedOrganization: firstLogin,
      selectedIndex: 0,
      addedUnchecked,
      previousWarning: null,
      warningReview,
      overview,
    }),
  });
}

/**
 * Apply an ephemeral navigation action (select, next, previous, refresh, or
 * cancel) against the supplied organization snapshot and local cursor.
 */
export function readOrganizationReviewBatchReturn(
  values: ActionValues,
  organizations: readonly OwnOrganization[] = noOrganizations,
  cursor: OrganizationReviewCursor | null = null,
  options?: OrganizationReviewBatchOptions,
): OrganizationReviewBatchReturnResult {
  const action = singleValue(values, "action");
  if (
    action === ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION ||
    action === ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION
  ) {
    const rawPage = singleValue(values, "page");
    const pageCount = Math.max(
      1,
      Math.ceil(organizations.length / ORGANIZATION_MEMBERSHIP_PAGE_SIZE),
    );
    const currentPage =
      rawPage !== null &&
      /^(0|[1-9]\d*)$/.test(rawPage) &&
      Number.isSafeInteger(Number(rawPage))
        ? Math.min(Number(rawPage), pageCount - 1)
        : 0;
    const overviewPage = Math.min(
      Math.max(
        currentPage +
          (action === ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION ? 1 : -1),
        0,
      ),
      pageCount - 1,
    );
    return resumeOrganizationReviewBatch(organizations, cursor, {
      ...options,
      overviewPage,
    });
  }
  if (isCancelled(values, options)) {
    const returnLogin =
      action === "cancel"
        ? normalizedLogin(singleValue(values, "returnOrganization"))
        : null;
    const returnIndex =
      returnLogin === null
        ? -1
        : organizations.findIndex(
            (entry) => normalizedLogin(entry.login) === returnLogin,
          );
    return resumeOrganizationReviewBatch(organizations, cursor, {
      ...options,
      cancelled: true,
      ...(returnLogin === null ? {} : { returnOrganization: returnLogin }),
      ...(returnIndex >= 0
        ? {
            overviewPage: Math.floor(
              returnIndex / ORGANIZATION_MEMBERSHIP_PAGE_SIZE,
            ),
          }
        : {}),
    });
  }

  if (singleValue(values, "action") !== ORGANIZATION_REVIEW_BATCH_ACTION) {
    return resumeOrganizationReviewBatch(organizations, cursor, options);
  }

  const move = singleValue(values, "move");
  const indexed = indexOrganizations(organizations);
  const remaining = uncheckedListFromIndex(indexed);

  if (move === "select") {
    const target = normalizedLogin(singleValue(values, "organization"));
    if (target !== null && indexed.get(target) === "unchecked") {
      return resumeOrganizationReviewBatch(
        organizations,
        freezeCursor(target),
        options,
      );
    }
    return resumeOrganizationReviewBatch(organizations, cursor, options);
  }

  const { normalized: cursorLogin } = cursorLoginFrom(cursor);
  const currentIndex =
    cursorLogin === null
      ? -1
      : remaining.findIndex((entry) => entry.login === cursorLogin);

  if (currentIndex >= 0 && (move === "next" || move === "previous")) {
    const targetIndex =
      move === "next"
        ? Math.min(currentIndex + 1, remaining.length - 1)
        : Math.max(currentIndex - 1, 0);
    return resumeOrganizationReviewBatch(
      organizations,
      freezeCursor(remaining[targetIndex].login),
      options,
    );
  }

  return resumeOrganizationReviewBatch(organizations, cursor, options);
}

/** Focused review view for items omitted because availability could not be checked. */

import type { Belt, BeltItem } from "../../core/src/belt-reader.ts";
import {
  type Availability,
  type LoadableItem,
  type RecipientFacts,
  type UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  recipientChoiceView,
  reviewRecipientAvailability,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const RECIPIENT_UNKNOWN_ACCESS_ACTION =
  "recipient-unknown-access-review";
export const RECIPIENT_UNKNOWN_ACCESS_RETURN = "return-to-choices";

export type UnresolvedRepoCheck = {
  repo: string;
  reason: "repo-not-checked";
  message: string;
  skills: {
    name: string;
    path: string;
    commit: string;
  }[];
};

export type UnresolvedServerCheck = {
  server: string;
  reason: "server-presence-not-checked";
  message: string;
  tools: string[];
};

export type ConfirmedUnavailableEntry<T extends LoadableItem = BeltItem> = {
  item: T;
  label: string;
  reason: "repo-no-access" | "server-without-address";
  message: string;
  tools: string[];
};

export type RemainingItemSummary =
  | {
      kind: "skill";
      name: string;
      repo: string;
      path: string;
    }
  | {
      kind: "tool";
      server: string;
      source: string;
      tools: string[];
    };

export type RecipientUnknownAccessCounts = {
  unresolvedRepoChecks: number;
  unresolvedSkills: number;
  unresolvedServerChecks: number;
  unresolvedTools: number;
  confirmedUnavailable: number;
  remainingSkills: number;
  remainingServers: number;
  remainingTools: number;
};

export type RecipientUnknownAccessSummary<T extends LoadableItem = BeltItem> = {
  review: RecipientChoiceReview<T>;
  unresolvedRepos: UnresolvedRepoCheck[];
  unresolvedServers: UnresolvedServerCheck[];
  confirmedUnavailable: ConfirmedUnavailableEntry<T>[];
  remaining: RemainingItemSummary[];
  counts: RecipientUnknownAccessCounts;
  pendingChoices: Availability<T>["choices"];
  hasUnresolvedChecks: boolean;
};

export type RecipientUnknownAccessOptions = {
  /** Optional notice displayed above the focused screen body. */
  notice?: string | null;
};

export type RecipientUnknownAccessRefreshResult<
  T extends LoadableItem = BeltItem,
> = {
  previous: RecipientUnknownAccessSummary<T>;
  current: RecipientUnknownAccessSummary<T>;
  resolvedToConfirmedRefusal: string[];
  resolvedToAvailable: string[];
  stillUnresolved: string[];
  view: PickerView;
};

export type RecipientUnknownAccessActionResult<
  T extends LoadableItem = BeltItem,
> =
  | {
      status: "returned";
      review: RecipientChoiceReview<T>;
      pendingChoices: Availability<T>["choices"];
      message: string;
      view: PickerView;
    }
  | {
      status: "refreshed";
      reason: "invalid-action" | "stale-review" | "pending-choice";
      review: RecipientChoiceReview<T>;
      pendingChoices: Availability<T>["choices"];
      message: string;
      view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function confirmedReasonLabel(
  reason: "repo-no-access" | "server-without-address",
): string {
  return reason === "repo-no-access"
    ? "Confirmed lack of repository access"
    : "Confirmed missing local server without address";
}

function toolSource(item: Extract<LoadableItem, { kind: "tool" }>): string {
  if (item.package !== undefined) return cleanText(item.package);
  if (item.url !== undefined) return cleanText(item.url);
  return "Local server";
}

/**
 * Separate unresolved availability checks from confirmed refusals or missing
 * local servers, preserving exact affected skills, named tools, and the
 * items that would remain if the recipient continued now.
 */
export function summarizeRecipientUnknownAccess<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
): RecipientUnknownAccessSummary<T> {
  const repoMap = new Map<string, UnresolvedRepoCheck>();
  const unresolvedServers: UnresolvedServerCheck[] = [];
  const confirmedUnavailable: ConfirmedUnavailableEntry<T>[] = [];

  for (const entry of review.availability.unavailable) {
    if (entry.reason === "repo-not-checked" && entry.item.kind === "skill") {
      let group = repoMap.get(entry.item.repo);
      if (group === undefined) {
        group = {
          repo: entry.item.repo,
          reason: "repo-not-checked",
          message: entry.message,
          skills: [],
        };
        repoMap.set(entry.item.repo, group);
      }
      group.skills.push({
        name: entry.item.name,
        path: entry.item.path,
        commit: entry.item.commit,
      });
      continue;
    }

    if (
      entry.reason === "server-presence-not-checked" &&
      entry.item.kind === "tool"
    ) {
      unresolvedServers.push({
        server: entry.item.server,
        reason: "server-presence-not-checked",
        message: entry.message,
        tools: [...entry.tools],
      });
      continue;
    }

    const reason: UnavailableReason = entry.reason;
    if (reason === "repo-no-access" || reason === "server-without-address") {
      confirmedUnavailable.push({
        item: entry.item,
        label: entry.label,
        reason,
        message: entry.message,
        tools: [...entry.tools],
      });
    }
  }

  const unresolvedRepos = [...repoMap.values()];
  const remaining: RemainingItemSummary[] = review.availability.available.map(
    (item) => {
      if (item.kind === "skill") {
        return {
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
        };
      }
      return {
        kind: "tool",
        server: item.server,
        source: toolSource(item),
        tools: item.tools.map((tool) => tool.name),
      };
    },
  );

  const unresolvedSkills = unresolvedRepos.reduce(
    (total, group) => total + group.skills.length,
    0,
  );
  const unresolvedTools = unresolvedServers.reduce(
    (total, group) => total + group.tools.length,
    0,
  );
  const remainingSkills = remaining.filter(
    (item) => item.kind === "skill",
  ).length;
  const remainingServers = remaining.filter(
    (item) => item.kind === "tool",
  ).length;
  const remainingTools = remaining.reduce(
    (total, item) => total + (item.kind === "tool" ? item.tools.length : 0),
    0,
  );

  return {
    review,
    unresolvedRepos,
    unresolvedServers,
    confirmedUnavailable,
    remaining,
    counts: {
      unresolvedRepoChecks: unresolvedRepos.length,
      unresolvedSkills,
      unresolvedServerChecks: unresolvedServers.length,
      unresolvedTools,
      confirmedUnavailable: confirmedUnavailable.length,
      remainingSkills,
      remainingServers,
      remainingTools,
    },
    pendingChoices: [...review.availability.choices],
    hasUnresolvedChecks:
      unresolvedRepos.length > 0 || unresolvedServers.length > 0,
  };
}

/**
 * Evaluate a belt against supplied RecipientFacts via checkAvailability
 * without performing external lookups or executing any load.
 */
export function createRecipientUnknownAccessReview(
  belt: Pick<Belt, "name" | "version" | "items">,
  facts: RecipientFacts,
): RecipientUnknownAccessSummary<BeltItem> {
  const review = reviewRecipientAvailability(belt, facts);
  return summarizeRecipientUnknownAccess(review);
}

type UnresolvedIdentity = { key: string; label: string };

function itemIdentity(item: LoadableItem): string {
  return item.kind === "skill"
    ? `skill\0${item.repo}\0${item.path}`
    : `server\0${item.server}`;
}

function unresolvedLabels<T extends LoadableItem>(
  summary: RecipientUnknownAccessSummary<T>,
): UnresolvedIdentity[] {
  return [
    ...summary.unresolvedRepos.flatMap((group) =>
      group.skills.map((skill) => ({
        key: `skill\0${group.repo}\0${skill.path}`,
        label: skill.name,
      })),
    ),
    ...summary.unresolvedServers.map((group) => ({
      key: `server\0${group.server}`,
      label: group.server,
    })),
  ];
}

/**
 * Re-evaluate a belt with newly supplied RecipientFacts and report which
 * previously unresolved checks became definite refusals, became available,
 * or remain unresolved.
 */
export function refreshRecipientUnknownAccessReview(
  previous: RecipientUnknownAccessSummary<BeltItem>,
  belt: Pick<Belt, "name" | "version" | "items">,
  facts: RecipientFacts,
): RecipientUnknownAccessRefreshResult<BeltItem> {
  const current = createRecipientUnknownAccessReview(belt, facts);
  const confirmedByLabel = new Set(
    current.confirmedUnavailable.map((entry) => itemIdentity(entry.item)),
  );
  const availableLabels = new Set(
    current.review.availability.available.map(itemIdentity),
  );
  const currentUnresolved = new Set(
    unresolvedLabels(current).map((entry) => entry.key),
  );

  const resolvedToConfirmedRefusal: string[] = [];
  const resolvedToAvailable: string[] = [];
  const stillUnresolved: string[] = [];

  for (const unresolved of unresolvedLabels(previous)) {
    if (confirmedByLabel.has(unresolved.key)) {
      resolvedToConfirmedRefusal.push(unresolved.label);
    } else if (availableLabels.has(unresolved.key)) {
      resolvedToAvailable.push(unresolved.label);
    } else if (currentUnresolved.has(unresolved.key)) {
      stillUnresolved.push(unresolved.label);
    }
  }

  const parts: string[] = [];
  if (resolvedToConfirmedRefusal.length > 0) {
    parts.push(
      `Now confirmed unavailable: ${resolvedToConfirmedRefusal.map(cleanText).join(", ")}.`,
    );
  }
  if (resolvedToAvailable.length > 0) {
    parts.push(
      `Now available: ${resolvedToAvailable.map(cleanText).join(", ")}.`,
    );
  }
  if (stillUnresolved.length > 0) {
    parts.push(
      `Still could not be checked: ${stillUnresolved.map(cleanText).join(", ")}.`,
    );
  }
  const notice =
    parts.length === 0
      ? "Availability review updated. Unanswered choices remain pending."
      : `${parts.join(" ")} Unanswered choices remain pending.`;

  return {
    previous,
    current,
    resolvedToConfirmedRefusal,
    resolvedToAvailable,
    stillUnresolved,
    view: recipientUnknownAccessView(current.review, { notice }),
  };
}

function renderUnresolvedRepoGroup(group: UnresolvedRepoCheck): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(group.repo)),
    el("p", {}, cleanText(group.message)),
    el("p", {}, `Affected skills (${group.skills.length}):`),
    el(
      "ul",
      {},
      ...group.skills.map((skill) =>
        el(
          "li",
          {},
          el("strong", {}, cleanText(skill.name)),
          el(
            "dl",
            {},
            el("dt", {}, "Path"),
            el("dd", {}, cleanText(skill.path)),
            el("dt", {}, "Commit"),
            el("dd", {}, cleanText(skill.commit)),
          ),
        ),
      ),
    ),
  );
}

function renderUnresolvedServerGroup(group: UnresolvedServerCheck): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, cleanText(group.server)),
    el("p", {}, cleanText(group.message)),
    el("p", {}, `Affected tools (${group.tools.length}):`),
    group.tools.length === 0
      ? el("p", {}, "No named tools listed.")
      : el(
          "ul",
          {},
          ...group.tools.map((tool) => el("li", {}, cleanText(tool))),
        ),
  );
}

function renderConfirmedEntry<T extends LoadableItem>(
  entry: ConfirmedUnavailableEntry<T>,
): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Reason"),
    el("dd", {}, confirmedReasonLabel(entry.reason)),
    el("dt", {}, "Explanation"),
    el("dd", {}, cleanText(entry.message)),
  ];
  if (entry.item.kind === "skill") {
    details.push(
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(entry.item.repo)),
      el("dt", {}, "Path"),
      el("dd", {}, cleanText(entry.item.path)),
    );
  }
  if (entry.tools.length > 0) {
    details.push(
      el("dt", {}, "Affected tools"),
      el(
        "dd",
        {},
        el(
          "ul",
          {},
          ...entry.tools.map((tool) => el("li", {}, cleanText(tool))),
        ),
      ),
    );
  }
  return el(
    "li",
    {},
    el("strong", {}, cleanText(entry.label)),
    el("dl", {}, ...details),
  );
}

function renderRemainingItem(item: RemainingItemSummary): ViewNode {
  if (item.kind === "skill") {
    return el(
      "li",
      {},
      el("strong", {}, cleanText(item.name)),
      el(
        "dl",
        {},
        el("dt", {}, "Kind"),
        el("dd", {}, "skill"),
        el("dt", {}, "Repository"),
        el("dd", {}, cleanText(item.repo)),
        el("dt", {}, "Path"),
        el("dd", {}, cleanText(item.path)),
      ),
    );
  }
  return el(
    "li",
    {},
    el("strong", {}, cleanText(item.server)),
    el(
      "dl",
      {},
      el("dt", {}, "Kind"),
      el("dd", {}, "tool"),
      el("dt", {}, "Source"),
      el("dd", {}, cleanText(item.source)),
      el("dt", {}, "Tools"),
      el(
        "dd",
        {},
        item.tools.length === 0
          ? "None listed."
          : el(
              "ul",
              {},
              ...item.tools.map((tool) => el("li", {}, cleanText(tool))),
            ),
      ),
    ),
  );
}

/**
 * Render a focused PickerView that separates unresolved repository and server
 * presence checks from confirmed lack of access, shows what would remain if
 * the recipient continued now, and offers a return button to the ordinary
 * load-rest or cancel screen without resolving pending choices.
 */
export function recipientUnknownAccessView<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  options?: RecipientUnknownAccessOptions,
): PickerView {
  const summary = summarizeRecipientUnknownAccess(review);
  const name = cleanText(review.beltName);
  const version = cleanText(review.beltVersion);
  const body: ViewNode[] = [];

  if (typeof options?.notice === "string") {
    const cleaned = cleanText(options.notice.trim());
    if (cleaned.length > 0) {
      body.push(el("p", {}, cleaned));
    }
  }

  body.push(
    el("h2", {}, `${name} (${version})`),
    el(
      "p",
      {},
      "No items have been loaded. Unresolved checks are never treated as available; unanswered choices remain pending.",
    ),
    el("p", {}, `Current availability review: ${cleanText(review.reviewId)}`),
    el(
      "section",
      {},
      el(
        "h3",
        {},
        `Could not check repository access (${countWord(summary.counts.unresolvedRepoChecks, "repository", "repositories")}, ${countWord(summary.counts.unresolvedSkills, "skill", "skills")})`,
      ),
      summary.unresolvedRepos.length === 0
        ? el("p", {}, "No unresolved repository checks.")
        : el(
            "ul",
            {},
            ...summary.unresolvedRepos.map(renderUnresolvedRepoGroup),
          ),
    ),
    el(
      "section",
      {},
      el(
        "h3",
        {},
        `Could not check local server presence (${countWord(summary.counts.unresolvedServerChecks, "server", "servers")}, ${countWord(summary.counts.unresolvedTools, "tool", "tools")})`,
      ),
      summary.unresolvedServers.length === 0
        ? el("p", {}, "No unresolved local server presence checks.")
        : el(
            "ul",
            {},
            ...summary.unresolvedServers.map(renderUnresolvedServerGroup),
          ),
    ),
    el(
      "section",
      {},
      el(
        "h3",
        {},
        `Confirmed unavailable (${countWord(summary.counts.confirmedUnavailable, "item", "items")})`,
      ),
      summary.confirmedUnavailable.length === 0
        ? el("p", {}, "No confirmed unavailable items.")
        : el(
            "ul",
            {},
            ...summary.confirmedUnavailable.map(renderConfirmedEntry),
          ),
    ),
    el(
      "section",
      {},
      el(
        "h3",
        {},
        `Items that would remain if you continue now (${countWord(summary.counts.remainingSkills, "skill", "skills")}, ${countWord(summary.counts.remainingTools, "tool", "tools")} in ${countWord(summary.counts.remainingServers, "server group", "server groups")})`,
      ),
      summary.remaining.length === 0
        ? el("p", {}, "No items would remain if you continued now.")
        : el("ul", {}, ...summary.remaining.map(renderRemainingItem)),
    ),
    el(
      "p",
      {},
      `Pending choices: ${summary.pendingChoices.join(", ")}. Returning keeps these choices unanswered.`,
    ),
    actionForm(
      RECIPIENT_UNKNOWN_ACCESS_ACTION,
      { reviewId: review.reviewId, next: RECIPIENT_UNKNOWN_ACCESS_RETURN },
      el("button", { type: "submit" }, "Return to load-rest or cancel screen"),
    ),
  );

  const announcement = `${countWord(summary.counts.unresolvedRepoChecks, "unresolved repository check", "unresolved repository checks")} affecting ${countWord(summary.counts.unresolvedSkills, "skill", "skills")}, ${countWord(summary.counts.unresolvedServerChecks, "unresolved server check", "unresolved server checks")} affecting ${countWord(summary.counts.unresolvedTools, "tool", "tools")}, ${countWord(summary.counts.confirmedUnavailable, "confirmed unavailable item", "confirmed unavailable items")}, and ${summary.remaining.length} remaining for ${name}.`;

  return {
    title: "Items that could not be checked",
    body,
    announcement,
  };
}

/**
 * Handle a submitted action from the focused unknown-access review screen.
 * Only allows returning to the ordinary load-rest or cancel screen for the
 * matching reviewId, keeping all unanswered choices pending.
 */
export function readRecipientUnknownAccessAction<T extends LoadableItem>(
  values: ActionValues,
  review: RecipientChoiceReview<T>,
): RecipientUnknownAccessActionResult<T> {
  const pendingChoices = [...review.availability.choices];

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message =
      "The submitted action is not valid. Choices remain pending.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      review,
      pendingChoices,
      message,
      view: recipientUnknownAccessView(review, { notice: message }),
    };
  }

  const action = nonblankSingleValue(values, "action");
  if (action !== RECIPIENT_UNKNOWN_ACCESS_ACTION) {
    const message =
      "The submitted action is not valid. Choices remain pending.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      review,
      pendingChoices,
      message,
      view: recipientUnknownAccessView(review, { notice: message }),
    };
  }

  const submittedReviewId = nonblankSingleValue(values, "reviewId");
  if (submittedReviewId === null || submittedReviewId !== review.reviewId) {
    const message =
      "This action does not match the current availability review. Choices remain pending.";
    return {
      status: "refreshed",
      reason: "stale-review",
      review,
      pendingChoices,
      message,
      view: recipientUnknownAccessView(review, { notice: message }),
    };
  }

  const next = nonblankSingleValue(values, "next");
  if (next !== RECIPIENT_UNKNOWN_ACCESS_RETURN) {
    const message =
      "Return to the ordinary availability screen to choose whether to load the rest or cancel. Choices remain pending.";
    return {
      status: "refreshed",
      reason: "pending-choice",
      review,
      pendingChoices,
      message,
      view: recipientUnknownAccessView(review, { notice: message }),
    };
  }

  const message =
    "Returned to the availability screen. Unanswered choices remain pending.";
  return {
    status: "returned",
    review,
    pendingChoices,
    message,
    view: recipientChoiceView(review, { notice: message }),
  };
}

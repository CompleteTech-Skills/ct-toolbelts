/** Picker screen helpers for handling belt items a recipient cannot load. */

import { createHash } from "node:crypto";
import type { Belt, BeltItem } from "../../core/src/belt-reader.ts";
import {
  checkAvailability,
  chooseItems,
  type Availability,
  type LoadableItem,
  type RecipientFacts,
  type UnavailableItem,
  type UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const RECIPIENT_CHOICE_ACTION = "recipient-choice";

export type RecipientChoice = Availability<BeltItem>["choices"][number];

export type RecipientChoiceReview<T extends LoadableItem = BeltItem> = {
  beltName: string;
  beltVersion: string;
  reviewId: string;
  availability: Availability<T>;
};

export type RecipientChoiceScreenOptions = {
  /** Optional explicit token overriding the derived review binding. */
  reviewId?: string;
  /** Optional notice shown above the screen body. */
  notice?: string | null;
  /** Optional announcement override for a refreshed review. */
  announcement?: string | null;
};

export type RecipientChoiceActionResult<T extends LoadableItem = BeltItem> =
  | {
      status: "continue";
      reviewId: string;
      choice: "load-all" | "load-rest";
      items: T[];
    }
  | {
      status: "cancelled";
      items: [];
      message: string;
      view: PickerView;
    }
  | {
      status: "needs-choice";
      reason: "missing-choice" | "invalid-choice";
      items: [];
      message: string;
      view: PickerView;
    }
  | {
      status: "refreshed";
      reason: "invalid-action" | "stale-review";
      items: [];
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

function itemFingerprint(item: LoadableItem): string {
  if (item.kind === "skill") {
    return JSON.stringify([
      "skill",
      item.name,
      item.repo,
      item.path,
      item.commit,
    ]);
  }
  return JSON.stringify([
    "tool",
    item.server,
    item.package ?? null,
    item.url ?? null,
    item.tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
}

function deriveReviewId<T extends LoadableItem>(
  beltName: string,
  beltVersion: string,
  availability: Availability<T>,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        beltName,
        beltVersion,
        choices: availability.choices,
        available: availability.available.map(itemFingerprint),
        unavailable: availability.unavailable.map((entry) => ({
          item: itemFingerprint(entry.item),
          label: entry.label,
          tools: entry.tools,
          reason: entry.reason,
          message: entry.message,
        })),
      }),
    )
    .digest("hex");
}

function resolveReviewId<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  options?: RecipientChoiceScreenOptions,
): string {
  if (options?.reviewId !== undefined && options.reviewId.trim().length > 0) {
    return options.reviewId;
  }
  return review.reviewId;
}

function snapshotBeltItem(item: BeltItem): BeltItem {
  if (item.kind === "skill") {
    return {
      kind: "skill",
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
      ...(item.found_on === undefined ? {} : { found_on: [...item.found_on] }),
    };
  }
  return {
    kind: "tool",
    server: item.server,
    ...(item.package === undefined ? {} : { package: item.package }),
    ...(item.url === undefined ? {} : { url: item.url }),
    tools: item.tools.map((tool) => ({
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
  };
}

/**
 * Evaluate a reviewed belt against supplied RecipientFacts using
 * checkAvailability without loading, downloading, or approving any item.
 */
export function reviewRecipientAvailability(
  belt: Pick<Belt, "name" | "version" | "items">,
  facts: RecipientFacts,
): RecipientChoiceReview<BeltItem> {
  const items = belt.items.map(snapshotBeltItem);
  const availability = checkAvailability(items, facts);
  const reviewId = deriveReviewId(belt.name, belt.version, availability);
  return {
    beltName: belt.name,
    beltVersion: belt.version,
    reviewId,
    availability,
  };
}

function reasonLabel(reason: UnavailableReason): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository not accessible";
    case "repo-not-checked":
      return "Repository access could not be checked";
    case "server-without-address":
      return "Local server not present and has no address";
    case "server-presence-not-checked":
      return "Local server presence could not be checked";
  }
}

function choiceButtonLabel(choice: RecipientChoice): string {
  switch (choice) {
    case "load-all":
      return "Load all items";
    case "load-rest":
      return "Load remaining items";
    case "cancel":
      return "Cancel import";
  }
}

function noticeNode(notice: string | null | undefined): ViewNode | null {
  if (typeof notice !== "string") return null;
  const cleaned = cleanText(notice.trim());
  return cleaned.length > 0 ? el("p", {}, cleaned) : null;
}

function renderUnavailableEntry<T extends LoadableItem>(
  entry: UnavailableItem<T>,
): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Reason"),
    el("dd", {}, reasonLabel(entry.reason)),
    el("dt", {}, "Explanation"),
    el("dd", {}, cleanText(entry.message)),
  ];
  if (entry.item.kind === "skill") {
    details.push(
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(entry.item.repo)),
      el("dt", {}, "Path"),
      el("dd", {}, cleanText(entry.item.path)),
      el("dt", {}, "Commit"),
      el("dd", {}, cleanText(entry.item.commit)),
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

function renderAvailableItem(item: LoadableItem): ViewNode {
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

  const address = item.package ?? item.url;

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
      el("dd", {}, address === undefined ? "Local server" : cleanText(address)),
      el("dt", {}, "Server status"),
      el(
        "dd",
        {},
        address === undefined
          ? "Already present locally."
          : "These tools may still require separate setup. Continuing does not add this server.",
      ),
      el("dt", {}, "Tools"),
      el(
        "dd",
        {},
        item.tools.length === 0
          ? "None listed."
          : el(
              "ul",
              {},
              ...item.tools.map((tool) => el("li", {}, cleanText(tool.name))),
            ),
      ),
    ),
  );
}

type ItemCountSummary = {
  skills: number;
  tools: number;
  servers: number;
};

function summarizeItems(items: readonly LoadableItem[]): ItemCountSummary {
  let skills = 0;
  let tools = 0;
  let servers = 0;
  for (const item of items) {
    if (item.kind === "skill") {
      skills += 1;
    } else {
      servers += 1;
      tools += item.tools.length;
    }
  }
  return { skills, tools, servers };
}

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatCountBreakdown(summary: ItemCountSummary): string {
  const parts: string[] = [];
  if (summary.skills > 0) {
    parts.push(countWord(summary.skills, "skill", "skills"));
  }
  if (summary.servers > 0) {
    parts.push(
      `${countWord(summary.tools, "tool", "tools")} in ${countWord(summary.servers, "server group", "server groups")}`,
    );
  }
  return parts.length === 0 ? "0 items" : parts.join(" and ");
}

function buildAnnouncement<T extends LoadableItem>(
  beltName: string,
  availability: Availability<T>,
  unavailableCounts: ItemCountSummary,
  availableCounts: ItemCountSummary,
): string {
  const name = cleanText(beltName);
  const availableRecords = availability.available.length;
  const unavailableRecords = availability.unavailable.length;

  if (unavailableRecords === 0) {
    if (availableRecords === 0) {
      return `No items are listed for ${name}.`;
    }
    return `All items are available for ${name}: ${formatCountBreakdown(availableCounts)}.`;
  }
  if (availableRecords === 0) {
    return `No items are available for ${name}; unavailable: ${formatCountBreakdown(unavailableCounts)}.`;
  }
  return `Unavailable: ${formatCountBreakdown(unavailableCounts)}; remaining: ${formatCountBreakdown(availableCounts)} for ${name}.`;
}

/**
 * Render an actionable PickerView showing every unavailable item, its affected
 * tools and explanation, alongside the remaining items and only the offered choices.
 */
export function recipientChoiceView<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  options?: RecipientChoiceScreenOptions,
): PickerView {
  const { availability } = review;
  const body: ViewNode[] = [];
  const notice = noticeNode(options?.notice);
  if (notice !== null) {
    body.push(notice);
  }

  const name = cleanText(review.beltName);
  const version = cleanText(review.beltVersion);
  const reviewId = resolveReviewId(review, options);
  const unavailableCounts = summarizeItems(
    availability.unavailable.map((entry) => entry.item),
  );
  const availableCounts = summarizeItems(availability.available);

  body.push(
    el("h2", {}, `${name} (${version})`),
    el(
      "p",
      {},
      "No items have been loaded yet. Continuing passes only the selected items to normal approval and safety checks.",
    ),
  );

  if (availability.unavailable.length === 0) {
    body.push(
      el(
        "section",
        {},
        el("h3", {}, "Unavailable items (0)"),
        el("p", {}, "All items are available to check and load."),
      ),
    );
  } else {
    body.push(
      el(
        "section",
        {},
        el(
          "h3",
          {},
          `Unavailable items (${formatCountBreakdown(unavailableCounts)})`,
        ),
        el("ul", {}, ...availability.unavailable.map(renderUnavailableEntry)),
      ),
    );
  }

  if (availability.available.length === 0) {
    body.push(
      el(
        "section",
        {},
        el("h3", {}, "Items that remain (0)"),
        el("p", {}, "No items can be loaded from this belt."),
      ),
    );
  } else {
    body.push(
      el(
        "section",
        {},
        el(
          "h3",
          {},
          `Items that remain (${formatCountBreakdown(availableCounts)})`,
        ),
        el("ul", {}, ...availability.available.map(renderAvailableItem)),
      ),
    );
  }

  body.push(
    ...availability.choices.map((choice) =>
      actionForm(
        RECIPIENT_CHOICE_ACTION,
        { reviewId, choice },
        el("button", { type: "submit" }, choiceButtonLabel(choice)),
      ),
    ),
  );

  return {
    title: "Check item availability",
    body,
    announcement:
      typeof options?.announcement === "string" &&
      options.announcement.trim().length > 0
        ? cleanText(options.announcement.trim())
        : buildAnnouncement(
            review.beltName,
            availability,
            unavailableCounts,
            availableCounts,
          ),
  };
}

/**
 * Resolve a submitted choice against the same RecipientChoiceReview using
 * chooseItems and return only the selected remainder for later normal checks.
 */
export function readRecipientChoice<T extends LoadableItem>(
  values: ActionValues,
  review: RecipientChoiceReview<T>,
  options?: RecipientChoiceScreenOptions,
): RecipientChoiceActionResult<T> {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      items: [],
      message,
      view: recipientChoiceView(review, { ...options, notice: message }),
    };
  }

  const action = nonblankSingleValue(values, "action");
  if (action !== RECIPIENT_CHOICE_ACTION) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      items: [],
      message,
      view: recipientChoiceView(review, { ...options, notice: message }),
    };
  }

  const expectedId = resolveReviewId(review, options);
  const submittedId = nonblankSingleValue(values, "reviewId");
  if (submittedId === null || submittedId !== expectedId) {
    const message =
      "This choice does not match the current availability review. Review the items again before continuing.";
    return {
      status: "refreshed",
      reason: "stale-review",
      items: [],
      message,
      view: recipientChoiceView(review, { ...options, notice: message }),
    };
  }

  const choice = nonblankSingleValue(values, "choice");
  if (choice === null) {
    const message = "Choose one of the available options to continue.";
    return {
      status: "needs-choice",
      reason: "missing-choice",
      items: [],
      message,
      view: recipientChoiceView(review, { ...options, notice: message }),
    };
  }

  const result = chooseItems(review.availability, choice);
  if (result.status === "cancelled") {
    const message = "Import cancelled. No items were loaded.";
    return {
      status: "cancelled",
      items: [],
      message,
      view: recipientChoiceView(review, { ...options, notice: message }),
    };
  }
  if (result.status === "needs-choice") {
    const message = "That choice is not available for the current review.";
    return {
      status: "needs-choice",
      reason: "invalid-choice",
      items: [],
      message,
      view: recipientChoiceView(review, { ...options, notice: message }),
    };
  }

  return {
    status: "continue",
    reviewId: expectedId,
    choice: choice as "load-all" | "load-rest",
    items: result.items,
  };
}

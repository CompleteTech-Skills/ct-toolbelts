/**
 * Searchable individual tool-level view of omitted servers in a recipient
 * availability review. Connects existing availability reasons to omitted tool
 * names qualified by parent server without loading, setting up, or approving
 * any item.
 */

import type {
  Belt,
  BeltItem,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type {
  LoadableItem,
  RecipientFacts,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  recipientChoiceView,
  reviewRecipientAvailability,
  type RecipientChoice,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";
import {
  groupRecipientUnavailableReasons,
  type RecipientUnavailableGroup,
} from "./recipient-grouped-reasons.ts";
import type { RecipientBeltPreview } from "./recipient-recheck.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const RECIPIENT_TOOL_OMISSION_SEARCH_ACTION =
  "recipient-tool-omission-search";
export const RECIPIENT_TOOL_OMISSION_RETURN_ACTION =
  "recipient-tool-omission-return";

export type OmittedToolDetail = {
  readonly server: string;
  readonly tool: string;
  readonly qualifiedName: string;
  readonly reason: UnavailableReason;
  readonly reasonLabel: string;
  readonly message: string;
};

export type RecipientToolOmissionDetails<T extends LoadableItem = BeltItem> = {
  readonly review: RecipientChoiceReview<T>;
  readonly query: string;
  readonly groups: RecipientUnavailableGroup[];
  readonly allOmittedTools: OmittedToolDetail[];
  readonly matches: OmittedToolDetail[];
  readonly choices: RecipientChoice[];
  readonly remainingCount: number;
  readonly view: PickerView;
};

export type RecipientToolOmissionActionResult<
  T extends LoadableItem = BeltItem,
> =
  | {
      readonly status: "searched";
      readonly details: RecipientToolOmissionDetails<T>;
      readonly view: PickerView;
    }
  | {
      readonly status: "returned";
      readonly details: RecipientToolOmissionDetails<T>;
      readonly view: PickerView;
    }
  | {
      readonly status: "refused";
      readonly reason: "invalid-action" | "stale-review";
      readonly message: string;
      readonly details: RecipientToolOmissionDetails<T>;
      readonly view: PickerView;
    };

export type RecipientToolOmissionRecheckResult = {
  readonly details: RecipientToolOmissionDetails<BeltItem>;
  readonly restoredTools: OmittedToolDetail[];
  readonly newlyOmittedTools: OmittedToolDetail[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

const reasonLabels: Record<UnavailableReason, string> = {
  "repo-no-access": "Repository access unavailable",
  "repo-not-checked": "Repository access could not be checked",
  "server-without-address": "Local server not present and has no address",
  "server-presence-not-checked": "Local server presence could not be checked",
};

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function normalizeQuery(raw: string | undefined): string {
  if (typeof raw !== "string") return "";
  return cleanText(raw).trim();
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function optionalSingleValue(values: ActionValues, key: string): string {
  if (!Object.hasOwn(values, key)) return "";
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return "";
  const value = entry[0];
  return typeof value === "string" ? value : "";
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

function buildAllOmittedTools<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  groups: readonly RecipientUnavailableGroup[],
): OmittedToolDetail[] {
  const details: OmittedToolDetail[] = [];
  const entriesByReasonAndServer = new Map<string, string>();
  for (const entry of review.availability.unavailable) {
    if (entry.item.kind !== "tool") continue;
    const key = `${entry.reason}\0${entry.item.server}`;
    if (!entriesByReasonAndServer.has(key)) {
      entriesByReasonAndServer.set(key, entry.message);
    }
  }

  for (const group of groups) {
    if (group.kind !== "server") continue;
    for (const server of group.servers) {
      const message =
        entriesByReasonAndServer.get(`${group.reason}\0${server.server}`) ??
        reasonLabels[group.reason];
      for (const tool of server.tools) {
        const cleanServer = cleanText(server.server);
        const cleanTool = cleanText(tool);
        details.push({
          server: server.server,
          tool,
          qualifiedName: `${cleanServer} / ${cleanTool}`,
          reason: group.reason,
          reasonLabel: reasonLabels[group.reason],
          message: cleanText(message),
        });
      }
    }
  }

  return details;
}

function filterOmittedTools(
  allOmittedTools: readonly OmittedToolDetail[],
  query: string,
): OmittedToolDetail[] {
  if (query.length === 0) {
    return [...allOmittedTools];
  }
  const needle = query.toLowerCase();
  return allOmittedTools.filter((entry) => {
    const server = entry.server.toLowerCase();
    const tool = entry.tool.toLowerCase();
    const qualified = entry.qualifiedName.toLowerCase();
    const reasonText = entry.reasonLabel.toLowerCase();
    return (
      tool.includes(needle) ||
      server.includes(needle) ||
      qualified.includes(needle) ||
      reasonText.includes(needle) ||
      entry.reason.toLowerCase().includes(needle)
    );
  });
}

function omittedToolKey(entry: OmittedToolDetail): string {
  return `${entry.server}\0${entry.tool}`;
}

function renderChoiceForms<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
): ViewNode[] {
  return review.availability.choices.map((choice) =>
    actionForm(
      RECIPIENT_CHOICE_ACTION,
      { reviewId: review.reviewId, choice },
      el("button", { type: "submit" }, choiceButtonLabel(choice)),
    ),
  );
}

function renderMatchList(
  query: string,
  allOmittedTools: readonly OmittedToolDetail[],
  matches: readonly OmittedToolDetail[],
): ViewNode {
  if (allOmittedTools.length === 0) {
    return el("p", {}, "No tools are currently omitted.");
  }
  if (matches.length === 0) {
    return el("p", {}, `No omitted tools match "${query}".`);
  }
  return el(
    "ul",
    {},
    ...matches.map((entry) =>
      el(
        "li",
        {},
        el("strong", {}, entry.qualifiedName),
        el(
          "dl",
          {},
          el("dt", {}, "Tool"),
          el("dd", {}, cleanText(entry.tool)),
          el("dt", {}, "Parent server"),
          el("dd", {}, cleanText(entry.server)),
          el("dt", {}, "Reason"),
          el("dd", {}, entry.reasonLabel),
          el("dt", {}, "Explanation"),
          el("dd", {}, entry.message),
        ),
      ),
    ),
  );
}

function buildAnnouncement<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  query: string,
  allOmittedTools: readonly OmittedToolDetail[],
  matches: readonly OmittedToolDetail[],
  notice?: string,
): string {
  if (notice !== undefined && notice.trim().length > 0) {
    return cleanText(notice.trim());
  }
  if (allOmittedTools.length === 0) {
    return `No tools are omitted for ${cleanText(review.beltName)}.`;
  }
  if (query.length === 0) {
    return `Showing ${countLabel(allOmittedTools.length, "omitted tool", "omitted tools")} for ${cleanText(review.beltName)}.`;
  }
  if (matches.length === 0) {
    return `No omitted tools match "${query}".`;
  }
  return `${countLabel(matches.length, "omitted tool matches", "omitted tools match")} "${query}".`;
}

function buildView<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  query: string,
  allOmittedTools: readonly OmittedToolDetail[],
  matches: readonly OmittedToolDetail[],
  notice?: string,
): PickerView {
  const body: ViewNode[] = [];
  if (notice !== undefined && notice.trim().length > 0) {
    body.push(el("p", {}, cleanText(notice.trim())));
  }

  body.push(
    el(
      "h2",
      {},
      `${cleanText(review.beltName)} (${cleanText(review.beltVersion)})`,
    ),
    el(
      "p",
      {},
      "No items have been loaded yet. Search omitted tools by name, server, or reason.",
    ),
    actionForm(
      RECIPIENT_TOOL_OMISSION_SEARCH_ACTION,
      { reviewId: review.reviewId },
      el(
        "label",
        { for: "recipient-tool-omission-query" },
        "Search omitted tools",
      ),
      el("input", {
        id: "recipient-tool-omission-query",
        type: "search",
        name: "query",
        value: query,
      }),
      el("button", { type: "submit" }, "Search omitted tools"),
    ),
    el(
      "section",
      {},
      el(
        "h3",
        {},
        query.length === 0
          ? `Omitted tools (${allOmittedTools.length})`
          : `Matching omitted tools (${matches.length} of ${allOmittedTools.length})`,
      ),
      renderMatchList(query, allOmittedTools, matches),
    ),
    actionForm(
      RECIPIENT_TOOL_OMISSION_RETURN_ACTION,
      { reviewId: review.reviewId },
      el("button", { type: "submit" }, "Return to full availability review"),
    ),
    ...renderChoiceForms(review),
  );

  return {
    title: "Omitted tool details",
    body,
    announcement: buildAnnouncement(
      review,
      query,
      allOmittedTools,
      matches,
      notice,
    ),
  };
}

function createDetails<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  query: string,
  notice?: string,
): RecipientToolOmissionDetails<T> {
  const cleanedQuery = normalizeQuery(query);
  const groups = groupRecipientUnavailableReasons(
    review.availability,
  ).unavailable;
  const allOmittedTools = buildAllOmittedTools(review, groups);
  const matches = filterOmittedTools(allOmittedTools, cleanedQuery);
  const view = buildView(
    review,
    cleanedQuery,
    allOmittedTools,
    matches,
    notice,
  );

  return {
    review,
    query: cleanedQuery,
    groups,
    allOmittedTools,
    matches,
    choices: [...review.availability.choices],
    remainingCount: review.availability.available.length,
    view,
  };
}

function cloneSkillItem(item: SkillItem): SkillItem {
  const cloned: SkillItem = {
    kind: "skill",
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
  if (item.found_on !== undefined) {
    cloned.found_on = [...item.found_on];
  }
  return cloned;
}

function cloneToolItem(item: ToolServerItem): ToolServerItem {
  const cloned: ToolServerItem = {
    kind: "tool",
    server: item.server,
    tools: item.tools.map((tool) => ({
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
  };
  if (item.package !== undefined) {
    cloned.package = item.package;
  }
  if (item.url !== undefined) {
    cloned.url = item.url;
  }
  return cloned;
}

function cloneBeltPreview(
  belt: RecipientBeltPreview,
): Pick<Belt, "name" | "version" | "items"> {
  return {
    name: belt.name,
    version: belt.version,
    items: belt.items.map((item) =>
      item.kind === "skill" ? cloneSkillItem(item) : cloneToolItem(item),
    ),
  };
}

/**
 * Connect an existing recipient availability review's reasons to a searchable
 * list of omitted tools qualified by their parent server.
 */
export function recipientToolOmissionDetails<T extends LoadableItem = BeltItem>(
  review: RecipientChoiceReview<T>,
  query?: string,
): RecipientToolOmissionDetails<T> {
  return createDetails(review, query ?? "");
}

/**
 * Filter omitted tools by query against tool name, parent server, qualified
 * name, or parent availability reason without including usable servers.
 */
export function searchRecipientToolOmissions<T extends LoadableItem = BeltItem>(
  details: RecipientToolOmissionDetails<T>,
  query: string,
): RecipientToolOmissionDetails<T> {
  return createDetails(details.review, query);
}

/**
 * Handle search or return-to-full-review form submissions bound strictly to the
 * current reviewId. Refused submissions leave the current details unchanged.
 */
export function handleRecipientToolOmissionAction<
  T extends LoadableItem = BeltItem,
>(
  details: RecipientToolOmissionDetails<T>,
  values: ActionValues,
): RecipientToolOmissionActionResult<T> {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted action is not valid.";
    const view = buildView(
      details.review,
      details.query,
      details.allOmittedTools,
      details.matches,
      message,
    );
    return {
      status: "refused",
      reason: "invalid-action",
      message,
      details,
      view,
    };
  }

  const action = nonblankSingleValue(values, "action");
  if (
    action !== RECIPIENT_TOOL_OMISSION_SEARCH_ACTION &&
    action !== RECIPIENT_TOOL_OMISSION_RETURN_ACTION
  ) {
    const message = "The submitted action is not valid.";
    const view = buildView(
      details.review,
      details.query,
      details.allOmittedTools,
      details.matches,
      message,
    );
    return {
      status: "refused",
      reason: "invalid-action",
      message,
      details,
      view,
    };
  }

  const submittedReviewId = nonblankSingleValue(values, "reviewId");
  if (
    submittedReviewId === null ||
    submittedReviewId !== details.review.reviewId
  ) {
    const message =
      "This action does not match the current availability review. Review the items again before continuing.";
    const view = buildView(
      details.review,
      details.query,
      details.allOmittedTools,
      details.matches,
      message,
    );
    return {
      status: "refused",
      reason: "stale-review",
      message,
      details,
      view,
    };
  }

  if (action === RECIPIENT_TOOL_OMISSION_SEARCH_ACTION) {
    const nextQuery = optionalSingleValue(values, "query");
    const updated = createDetails(details.review, nextQuery);
    return { status: "searched", details: updated, view: updated.view };
  }

  const reset = createDetails(details.review, "");
  const fullView = recipientChoiceView(details.review);
  return { status: "returned", details: reset, view: fullView };
}

/**
 * Recheck availability against fresh synthetic local facts on a cloned belt
 * preview and update omitted tool details, preserving the current query.
 */
export function recheckRecipientToolOmissionDetails(
  previous: RecipientToolOmissionDetails<BeltItem>,
  belt: RecipientBeltPreview,
  freshFacts: RecipientFacts,
): RecipientToolOmissionRecheckResult {
  const freshReview = reviewRecipientAvailability(
    cloneBeltPreview(belt),
    freshFacts,
  );
  const freshGroups = groupRecipientUnavailableReasons(
    freshReview.availability,
  ).unavailable;
  const freshAllOmittedTools = buildAllOmittedTools(freshReview, freshGroups);

  const previousKeys = new Set(previous.allOmittedTools.map(omittedToolKey));
  const freshKeys = new Set(freshAllOmittedTools.map(omittedToolKey));

  const restoredTools = previous.allOmittedTools.filter(
    (entry) => !freshKeys.has(omittedToolKey(entry)),
  );
  const newlyOmittedTools = freshAllOmittedTools.filter(
    (entry) => !previousKeys.has(omittedToolKey(entry)),
  );

  let notice: string;
  if (restoredTools.length > 0 && newlyOmittedTools.length === 0) {
    notice = `Recheck restored ${countLabel(restoredTools.length, "tool", "tools")}. Review the updated availability before continuing.`;
  } else if (restoredTools.length === 0 && newlyOmittedTools.length > 0) {
    notice = `Recheck found ${countLabel(newlyOmittedTools.length, "newly omitted tool", "newly omitted tools")}. Review the updated availability before continuing.`;
  } else if (restoredTools.length > 0 && newlyOmittedTools.length > 0) {
    notice = `Recheck restored ${countLabel(restoredTools.length, "tool", "tools")} and found ${countLabel(newlyOmittedTools.length, "newly omitted tool", "newly omitted tools")}.`;
  } else {
    notice = "Recheck found no changes to omitted tools.";
  }

  const details = createDetails(freshReview, previous.query, notice);
  return { details, restoredTools, newlyOmittedTools };
}

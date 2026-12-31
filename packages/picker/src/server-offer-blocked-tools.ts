/** Read-only explanation of blocked server tools beside existing setup offers. */

import type { Belt, ToolServerItem } from "../../core/src/belt-reader.ts";
import type {
  KnownServer,
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { planServerOffers } from "../../core/src/missing-server-offer.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  readServerOfferChoices,
  serverOfferDetailsView,
  type ServerOfferChoiceResult,
  type ServerOfferDetailsOptions,
} from "./server-offer-details.ts";

export type BlockedServerReason = ServerPlan["blocked"][number]["reason"];

export type BlockedServerToolStatus = "matched" | "unmatched" | "ambiguous";

export type BlockedServerToolGroup = {
  readonly server: string;
  readonly reason: BlockedServerReason;
  readonly reasonSummary: string;
  readonly status: BlockedServerToolStatus;
  /** Tool names from the reviewed belt when uniquely matched; empty when unmatched or ambiguous. */
  readonly tools: readonly string[];
  readonly hasSetupChoice: false;
  readonly note: string;
};

export type PlanInventoryMismatch = {
  readonly kind:
    | "blocked-missing-from-belt"
    | "blocked-ambiguous"
    | "blocked-address-changed"
    | "offer-missing-from-belt"
    | "offer-ambiguous"
    | "offer-tools-changed"
    | "offer-address-changed"
    | "present-missing-from-belt"
    | "belt-server-not-in-plan";
  readonly server: string;
  readonly message: string;
};

export type ServerOfferBlockedToolsSummary = {
  readonly matchesPlan: boolean;
  readonly blockedGroups: readonly BlockedServerToolGroup[];
  readonly blockedToolCount: number;
  readonly hasUnresolvedBlocked: boolean;
  readonly mismatches: readonly PlanInventoryMismatch[];
  /** Servers that have a setup choice, kept separate from blocked servers. */
  readonly offeredServers: readonly string[];
};

export type ServerOfferBlockedToolsResult = ServerOfferBlockedToolsSummary & {
  readonly view: PickerView;
};

export type ServerOfferBlockedToolsChoiceResult = ServerOfferChoiceResult & {
  readonly blocked: ServerOfferBlockedToolsSummary;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function blockedReasonSummary(reason: BlockedServerReason): string {
  switch (reason) {
    case "no-address":
      return "Address absent: no package or HTTPS address was provided, so these tools have no setup choice.";
    case "bad-address":
      return "Address invalid: the supplied package or HTTPS address is invalid or ambiguous, so these tools have no setup choice.";
    case "name-in-use":
      return "Name conflict: another server already uses this name with a different address, so these tools have no setup choice and the existing server will not be replaced.";
  }
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function offerAddressMatchesItem(
  offer: ServerOffer,
  item: ToolServerItem,
): boolean {
  if (offer.kind === "runs-program") {
    if (item.url !== undefined || item.package === undefined) return false;
    const suffix = `${offer.package}@${offer.version}`;
    const scheme = offer.command[0] === "npx" ? "npm" : "oci";
    return item.package === `${scheme}:${suffix}`;
  }
  if (item.package !== undefined || item.url === undefined) return false;
  try {
    return new URL(item.url).href === offer.url;
  } catch {
    return false;
  }
}

function blockedAddressMatchesReason(
  reason: BlockedServerReason,
  item: ToolServerItem,
  known: readonly KnownServer[],
  server: string,
): boolean {
  const hasAddress = item.package !== undefined || item.url !== undefined;
  if (reason === "no-address") return !hasAddress;
  if (reason === "bad-address") {
    const revisedPlan = planServerOffers(
      [
        {
          server,
          package: item.package,
          url: item.url,
          tools: item.tools,
        },
      ],
      known,
    );
    return revisedPlan.blocked.some(
      (entry) => entry.server === server && entry.reason === "bad-address",
    );
  }
  if (!hasAddress) return false;

  const existing = known.find((entry) => entry.server === server);
  if (existing === undefined) return false;
  if (item.package !== undefined || existing.package !== undefined) {
    return item.package !== undefined && item.package !== existing.package;
  }
  if (item.url === undefined || existing.url === undefined) return false;
  try {
    return new URL(item.url).href !== new URL(existing.url).href;
  } catch {
    return false;
  }
}

function countByName(names: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function toolItemsByServer(belt: Belt): Map<string, ToolServerItem[]> {
  const map = new Map<string, ToolServerItem[]>();
  for (const item of belt.items) {
    if (item.kind !== "tool") continue;
    const existing = map.get(item.server);
    if (existing === undefined) {
      map.set(item.server, [item]);
    } else {
      existing.push(item);
    }
  }
  return map;
}

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function sectionHeadingText(node: ViewNode): string | undefined {
  if (!isViewElement(node) || node.tag !== "section") return undefined;
  const heading = node.children.find(
    (child): child is ViewElement => isViewElement(child) && child.tag === "h2",
  );
  if (heading === undefined || heading.children.length !== 1) return undefined;
  const text = heading.children[0];
  return typeof text === "string" ? text : undefined;
}

/** Compose a ServerPlan with its reviewed Belt to identify tools blocked from setup without guessing. */
export function summarizeBlockedServerTools(
  plan: ServerPlan,
  belt: Belt,
  known: readonly KnownServer[] = [],
): ServerOfferBlockedToolsSummary {
  const itemsByServer = toolItemsByServer(belt);
  const blockedCounts = countByName(plan.blocked.map((entry) => entry.server));
  const offerCounts = countByName(plan.offers.map((offer) => offer.server));
  const presentCounts = countByName(plan.present);

  const mismatches: PlanInventoryMismatch[] = [];
  const blockedGroups: BlockedServerToolGroup[] = [];

  for (const entry of plan.blocked) {
    const beltMatches = itemsByServer.get(entry.server) ?? [];
    const blockedCount = blockedCounts.get(entry.server) ?? 0;
    const offerCount = offerCounts.get(entry.server) ?? 0;
    const presentCount = presentCounts.get(entry.server) ?? 0;
    const reasonSummary = blockedReasonSummary(entry.reason);

    if (beltMatches.length === 0) {
      mismatches.push({
        kind: "blocked-missing-from-belt",
        server: entry.server,
        message: `Blocked server "${entry.server}" is not present in the supplied belt; affected tools were not guessed.`,
      });
      blockedGroups.push({
        server: entry.server,
        reason: entry.reason,
        reasonSummary,
        status: "unmatched",
        tools: [],
        hasSetupChoice: false,
        note: "Affected tools could not be determined because this server is not in the supplied belt.",
      });
      continue;
    }

    if (
      beltMatches.length > 1 ||
      blockedCount > 1 ||
      offerCount > 0 ||
      presentCount > 0
    ) {
      mismatches.push({
        kind: "blocked-ambiguous",
        server: entry.server,
        message: `Blocked server "${entry.server}" matches multiple entries in the supplied belt or plan; affected tools were not guessed.`,
      });
      blockedGroups.push({
        server: entry.server,
        reason: entry.reason,
        reasonSummary,
        status: "ambiguous",
        tools: [],
        hasSetupChoice: false,
        note: "Affected tools could not be matched unambiguously because multiple entries share this server name.",
      });
      continue;
    }

    if (
      !blockedAddressMatchesReason(
        entry.reason,
        beltMatches[0],
        known,
        entry.server,
      )
    ) {
      mismatches.push({
        kind: "blocked-address-changed",
        server: entry.server,
        message: `Blocked server "${entry.server}" has an address in the supplied belt that no longer matches the plan reason; affected tools were not guessed.`,
      });
      blockedGroups.push({
        server: entry.server,
        reason: entry.reason,
        reasonSummary,
        status: "unmatched",
        tools: [],
        hasSetupChoice: false,
        note: "Affected tools could not be determined because this server's address no longer matches the plan.",
      });
      continue;
    }

    const toolNames = beltMatches[0].tools.map((tool) => tool.name);
    blockedGroups.push({
      server: entry.server,
      reason: entry.reason,
      reasonSummary,
      status: "matched",
      tools: toolNames,
      hasSetupChoice: false,
      note:
        toolNames.length === 0
          ? "No tools are listed for this blocked server in the reviewed belt."
          : "These tools have no setup choice and remain separate from any setup offers you can accept or decline.",
    });
  }

  for (const offer of plan.offers) {
    const beltMatches = itemsByServer.get(offer.server) ?? [];
    const offerCount = offerCounts.get(offer.server) ?? 0;
    const blockedCount = blockedCounts.get(offer.server) ?? 0;
    const presentCount = presentCounts.get(offer.server) ?? 0;

    if (beltMatches.length === 0) {
      mismatches.push({
        kind: "offer-missing-from-belt",
        server: offer.server,
        message: `Offered server "${offer.server}" is not present in the supplied belt.`,
      });
      continue;
    }

    if (
      beltMatches.length > 1 ||
      offerCount > 1 ||
      blockedCount > 0 ||
      presentCount > 0
    ) {
      mismatches.push({
        kind: "offer-ambiguous",
        server: offer.server,
        message: `Offered server "${offer.server}" matches multiple entries in the supplied belt or plan.`,
      });
      continue;
    }

    const beltItem = beltMatches[0];
    const beltTools = beltItem.tools.map((tool) => tool.name);
    if (!sameStringList(offer.tools, beltTools)) {
      mismatches.push({
        kind: "offer-tools-changed",
        server: offer.server,
        message: `Offered server "${offer.server}" lists different tools in the supplied belt than in the plan.`,
      });
    }
    if (!offerAddressMatchesItem(offer, beltItem)) {
      mismatches.push({
        kind: "offer-address-changed",
        server: offer.server,
        message: `Offered server "${offer.server}" has a different address in the supplied belt than in the plan.`,
      });
    }
  }

  for (const server of plan.present) {
    const beltMatches = itemsByServer.get(server) ?? [];
    if (beltMatches.length === 0) {
      mismatches.push({
        kind: "present-missing-from-belt",
        server,
        message: `Already-present server "${server}" is not present in the supplied belt.`,
      });
    }
  }

  for (const server of itemsByServer.keys()) {
    if (
      !blockedCounts.has(server) &&
      !offerCounts.has(server) &&
      !presentCounts.has(server)
    ) {
      mismatches.push({
        kind: "belt-server-not-in-plan",
        server,
        message: `Tool server "${server}" in the supplied belt is not accounted for in the plan.`,
      });
    }
  }

  const blockedToolCount = blockedGroups.reduce(
    (sum, group) => sum + group.tools.length,
    0,
  );
  const hasUnresolvedBlocked = blockedGroups.some(
    (group) => group.status !== "matched",
  );

  return {
    matchesPlan: mismatches.length === 0,
    blockedGroups,
    blockedToolCount,
    hasUnresolvedBlocked,
    mismatches,
    offeredServers: plan.offers.map((offer) => offer.server),
  };
}

function renderBlockedToolList(group: BlockedServerToolGroup): ViewNode {
  if (group.status === "unmatched") {
    return el("p", {}, cleanText(group.note));
  }
  if (group.status === "ambiguous") {
    return el("p", {}, cleanText(group.note));
  }
  if (group.tools.length === 0) {
    return el("p", {}, "Tools without a setup choice: No tools listed.");
  }
  return el(
    "div",
    {},
    el("p", {}, "Tools without a setup choice:"),
    el(
      "ul",
      {},
      ...group.tools.map((tool) =>
        el("li", {}, el("code", {}, cleanText(tool))),
      ),
    ),
  );
}

function renderBlockedToolsSection(
  summary: ServerOfferBlockedToolsSummary,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, "Blocked server tools"),
    el(
      "p",
      {},
      "Blocked servers have no setup choice and are kept separate from the missing server offers above. Declining an offered server does not change which tools are blocked.",
    ),
    summary.blockedGroups.length === 0
      ? el("p", {}, "No blocked servers in this plan.")
      : el(
          "ul",
          {},
          ...summary.blockedGroups.map((group) =>
            el(
              "li",
              {},
              el("h3", {}, cleanText(group.server)),
              el("p", {}, cleanText(group.reasonSummary)),
              renderBlockedToolList(group),
            ),
          ),
        ),
  );
}

function renderMismatchSection(
  mismatches: readonly PlanInventoryMismatch[],
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, "Plan and belt mismatch"),
    el(
      "p",
      {},
      "The supplied belt no longer corresponds to this server plan. Blocked tool lists are not guessed when entries do not match.",
    ),
    el(
      "ul",
      {},
      ...mismatches.map((mismatch) =>
        el(
          "li",
          {},
          el("strong", {}, cleanText(mismatch.server)),
          ": ",
          cleanText(mismatch.message),
        ),
      ),
    ),
  );
}

/** Build a PickerView showing blocked server tools beside the existing setup offers without side effects. */
export function serverOfferBlockedToolsView(
  plan: ServerPlan,
  belt: Belt,
  options?: ServerOfferDetailsOptions,
  known: readonly KnownServer[] = [],
): ServerOfferBlockedToolsResult {
  const summary = summarizeBlockedServerTools(plan, belt, known);
  const baseView = serverOfferDetailsView(plan, options);

  const body: ViewNode[] = [];
  let inserted = false;
  for (const node of baseView.body) {
    body.push(node);
    if (sectionHeadingText(node) === "Blocked servers") {
      body.push(renderBlockedToolsSection(summary));
      inserted = true;
    }
  }
  if (!inserted) {
    body.push(renderBlockedToolsSection(summary));
  }
  if (!summary.matchesPlan) {
    body.push(renderMismatchSection(summary.mismatches));
  }

  const baseAnnouncement =
    baseView.announcement === null ? "" : `${baseView.announcement} `;
  const blockedAnnouncement = summary.matchesPlan
    ? `${summary.blockedToolCount} blocked ${summary.blockedToolCount === 1 ? "tool" : "tools"} identified with no setup choice.`
    : `Supplied belt does not match the plan (${summary.mismatches.length} ${summary.mismatches.length === 1 ? "mismatch" : "mismatches"}); blocked tools were not guessed.`;

  return {
    ...summary,
    view: {
      title: baseView.title,
      body,
      announcement: `${baseAnnouncement}${blockedAnnouncement}`,
    },
  };
}

/** Read proposed offer choices through the existing reader and attach blocked-tool details. */
export function readServerOfferChoicesWithBlockedTools(
  values: ActionValues,
  plan: ServerPlan,
  belt: Belt,
  known: readonly KnownServer[] = [],
): ServerOfferBlockedToolsChoiceResult {
  const choiceResult = readServerOfferChoices(values, plan);
  let notice: string | undefined;
  if (choiceResult.status === "invalid") {
    notice = choiceResult.message;
  } else {
    const unansweredCount = choiceResult.choices.filter(
      (entry) => entry.decision === "unanswered",
    ).length;
    const noticeParts = ["Proposed choices recorded for review only."];
    if (unansweredCount > 0) {
      noticeParts.push(
        `${unansweredCount} ${unansweredCount === 1 ? "offer" : "offers"} still unanswered.`,
      );
    }
    if (choiceResult.hasRefused) {
      noticeParts.push("Other offers remain available after a refusal.");
    }
    notice = noticeParts.join(" ");
  }

  const composed = serverOfferBlockedToolsView(
    plan,
    belt,
    { choices: choiceResult.choices, notice },
    known,
  );

  return {
    ...choiceResult,
    view: composed.view,
    blocked: {
      matchesPlan: composed.matchesPlan,
      blockedGroups: composed.blockedGroups,
      blockedToolCount: composed.blockedToolCount,
      hasUnresolvedBlocked: composed.hasUnresolvedBlocked,
      mismatches: composed.mismatches,
      offeredServers: composed.offeredServers,
    },
  };
}

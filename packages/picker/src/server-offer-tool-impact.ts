/** Read-only picker summary showing which named tools still need a server setup decision. */

import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  el,
  actionForm,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
  type ServerOfferChoice,
  type ServerOfferDecision,
} from "./server-offer-details.ts";

export const SERVER_OFFER_RETURN_ACTION = "return-to-server-offer";

export type ServerOfferSource =
  | {
      readonly kind: "package";
      readonly package: string;
      readonly version: string;
      readonly display: string;
    }
  | {
      readonly kind: "url";
      readonly url: string;
      readonly host: string;
      readonly display: string;
    };

export type ServerOfferToolEntry = {
  readonly offerIndex: number;
  readonly fieldName: string;
  readonly server: string;
  readonly kind: ServerOffer["kind"];
  readonly source: ServerOfferSource;
  readonly tool: string;
  readonly decision: ServerOfferDecision;
};

export type ServerOfferImpactGroup = {
  readonly offerIndex: number;
  readonly fieldName: string;
  readonly server: string;
  readonly kind: ServerOffer["kind"];
  readonly source: ServerOfferSource;
  readonly decision: ServerOfferDecision;
  readonly tools: readonly ServerOfferToolEntry[];
  readonly returnHiddenFields: Readonly<Record<string, string>>;
};

export type BlockedServerSummary = {
  readonly server: string;
  readonly reason: ServerPlan["blocked"][number]["reason"];
};

export type ServerOfferToolImpactSummary = {
  readonly proposedOnly: true;
  readonly unanswered: readonly ServerOfferImpactGroup[];
  readonly declined: readonly ServerOfferImpactGroup[];
  readonly proposedAdditions: readonly ServerOfferImpactGroup[];
  readonly missingAddress: readonly BlockedServerSummary[];
  readonly otherBlocked: readonly BlockedServerSummary[];
  readonly toolsNeedingDecision: readonly ServerOfferToolEntry[];
  readonly declinedTools: readonly ServerOfferToolEntry[];
  readonly proposedAdditionTools: readonly ServerOfferToolEntry[];
  readonly hasPendingDecisions: boolean;
  readonly choices: readonly ServerOfferChoice[];
  readonly staleChoiceCount: number;
  readonly view: PickerView;
};

export type ServerOfferReturnResult =
  | {
      readonly status: "ok";
      readonly proposedOnly: true;
      readonly targetIndex: number;
      readonly targetFieldName: string;
      readonly targetServer: string;
      readonly choices: readonly ServerOfferChoice[];
      readonly view: PickerView;
    }
  | {
      readonly status: "invalid";
      readonly proposedOnly: true;
      readonly message: string;
      readonly invalidFields: readonly string[];
      readonly choices: readonly ServerOfferChoice[];
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function sourceForOffer(offer: ServerOffer): ServerOfferSource {
  if (offer.kind === "runs-program") {
    return {
      kind: "package",
      package: offer.package,
      version: offer.version,
      display: `${offer.package}@${offer.version}`,
    };
  }
  return {
    kind: "url",
    url: offer.url,
    host: offer.host,
    display: offer.url,
  };
}

function singleValue(
  values: ActionValues,
  key: string,
): { ok: true; value: string | undefined } | { ok: false } {
  if (!Object.hasOwn(values, key)) return { ok: true, value: undefined };
  const entry = values[key];
  if (!Array.isArray(entry)) return { ok: false };
  if (entry.length === 0) return { ok: true, value: undefined };
  if (entry.length !== 1 || typeof entry[0] !== "string") return { ok: false };
  return { ok: true, value: entry[0] };
}

function isValidDecision(value: unknown): value is ServerOfferDecision {
  return value === "add" || value === "refuse" || value === "unanswered";
}

function resolveChoices(
  plan: ServerPlan,
  choices: readonly ServerOfferChoice[] | undefined,
): {
  readonly normalized: ServerOfferChoice[];
  readonly staleChoiceCount: number;
} {
  const input = choices ?? [];
  const matchesByIndex = new Map<number, ServerOfferChoice[]>();
  let staleChoiceCount = 0;

  for (const entry of input) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      !Number.isInteger(entry.index) ||
      entry.index < 0 ||
      entry.index >= plan.offers.length ||
      !isValidDecision(entry.decision)
    ) {
      staleChoiceCount += 1;
      continue;
    }
    const offer = plan.offers[entry.index];
    if (
      entry.server !== offer.server ||
      entry.kind !== offer.kind ||
      entry.source !== serverOfferSourceIdentity(offer)
    ) {
      staleChoiceCount += 1;
      continue;
    }
    const bucket = matchesByIndex.get(entry.index);
    if (bucket === undefined) {
      matchesByIndex.set(entry.index, [entry]);
    } else {
      bucket.push(entry);
    }
  }

  const normalized: ServerOfferChoice[] = plan.offers.map((offer, index) => {
    const bucket = matchesByIndex.get(index);
    if (bucket === undefined || bucket.length !== 1) {
      if (bucket !== undefined && bucket.length > 1) {
        staleChoiceCount += bucket.length;
      }
      return {
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: "unanswered",
      };
    }
    return {
      index,
      server: offer.server,
      kind: offer.kind,
      source: serverOfferSourceIdentity(offer),
      decision: bucket[0].decision,
    };
  });

  return { normalized, staleChoiceCount };
}

function buildHiddenReturnFields(
  plan: ServerPlan,
  targetIndex: number,
  normalized: readonly ServerOfferChoice[],
): Readonly<Record<string, string>> {
  const hidden: Record<string, string> = {
    offerIndex: String(targetIndex),
    planIdentity: encodeURIComponent(
      JSON.stringify(
        plan.offers.map((offer) => [
          offer.server,
          offer.kind,
          serverOfferSourceIdentity(offer),
        ]),
      ),
    ),
  };
  for (const choice of normalized) {
    if (choice.decision === "add" || choice.decision === "refuse") {
      hidden[serverOfferFieldName(choice.index)] = choice.decision;
    }
  }
  return hidden;
}

function renderSource(source: ServerOfferSource): ViewNode[] {
  if (source.kind === "package") {
    return [
      "package ",
      el("code", {}, cleanText(source.package)),
      " version ",
      el("code", {}, cleanText(source.version)),
    ];
  }
  return ["HTTPS address ", el("code", {}, cleanText(source.url))];
}

function decisionSummaryText(decision: ServerOfferDecision): string {
  switch (decision) {
    case "add":
      return "Proposed addition only (not installed or approved)";
    case "refuse":
      return "Proposed decline (do not add)";
    default:
      return "Unanswered (still needs a setup decision)";
  }
}

function blockedReasonText(
  reason: ServerPlan["blocked"][number]["reason"],
): string {
  switch (reason) {
    case "no-address":
      return "No package or HTTPS address was supplied, so this server cannot be offered for setup.";
    case "name-in-use":
      return "Another server already uses this name with a different address.";
    case "bad-address":
      return "The supplied package or HTTPS address is invalid or ambiguous.";
  }
}

function renderOfferGroup(group: ServerOfferImpactGroup): ViewNode {
  const toolNodes: ViewNode =
    group.tools.length === 0
      ? el("p", {}, "No named tools listed for this server offer.")
      : el(
          "ul",
          {},
          ...group.tools.map((entry) =>
            el(
              "li",
              {},
              el("code", {}, cleanText(entry.tool)),
              " — server ",
              el("strong", {}, cleanText(entry.server)),
              " (",
              ...renderSource(entry.source),
              `, offer ${entry.offerIndex + 1})`,
            ),
          ),
        );

  return el(
    "li",
    {},
    el("h3", {}, `Offer ${group.offerIndex + 1}: ${cleanText(group.server)}`),
    el(
      "p",
      {},
      "Source: ",
      ...renderSource(group.source),
      " — ",
      decisionSummaryText(group.decision),
      ".",
    ),
    toolNodes,
    actionForm(
      SERVER_OFFER_RETURN_ACTION,
      group.returnHiddenFields,
      el(
        "button",
        { type: "submit" },
        `Return to offer ${group.offerIndex + 1}: ${cleanText(group.server)}`,
      ),
    ),
  );
}

function renderGroupSection(
  title: string,
  description: string,
  groups: readonly ServerOfferImpactGroup[],
  emptyText: string,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, title),
    el("p", {}, description),
    groups.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...groups.map(renderOfferGroup)),
  );
}

function renderBlockedSection(
  title: string,
  description: string,
  entries: readonly BlockedServerSummary[],
  emptyText: string,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, title),
    el("p", {}, description),
    entries.length === 0
      ? el("p", {}, emptyText)
      : el(
          "ul",
          {},
          ...entries.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, cleanText(entry.server)),
              ": ",
              blockedReasonText(entry.reason),
            ),
          ),
        ),
  );
}

/** Compose a read-only summary of tool impact from a ServerPlan and proposed choices. */
export function summarizeServerOfferToolImpact(
  plan: ServerPlan,
  choices?: readonly ServerOfferChoice[],
): ServerOfferToolImpactSummary {
  const { normalized, staleChoiceCount } = resolveChoices(plan, choices);

  const unanswered: ServerOfferImpactGroup[] = [];
  const declined: ServerOfferImpactGroup[] = [];
  const proposedAdditions: ServerOfferImpactGroup[] = [];

  for (let index = 0; index < plan.offers.length; index += 1) {
    const offer = plan.offers[index];
    const source = sourceForOffer(offer);
    const decision = normalized[index].decision;
    const fieldName = serverOfferFieldName(index);
    const tools: ServerOfferToolEntry[] = offer.tools.map((tool) => ({
      offerIndex: index,
      fieldName,
      server: offer.server,
      kind: offer.kind,
      source,
      tool,
      decision,
    }));
    const group: ServerOfferImpactGroup = {
      offerIndex: index,
      fieldName,
      server: offer.server,
      kind: offer.kind,
      source,
      decision,
      tools,
      returnHiddenFields: buildHiddenReturnFields(plan, index, normalized),
    };

    if (decision === "add") {
      proposedAdditions.push(group);
    } else if (decision === "refuse") {
      declined.push(group);
    } else {
      unanswered.push(group);
    }
  }

  const missingAddress: BlockedServerSummary[] = [];
  const otherBlocked: BlockedServerSummary[] = [];
  for (const entry of plan.blocked) {
    const summary: BlockedServerSummary = {
      server: entry.server,
      reason: entry.reason,
    };
    if (entry.reason === "no-address") {
      missingAddress.push(summary);
    } else {
      otherBlocked.push(summary);
    }
  }

  const toolsNeedingDecision = unanswered.flatMap((group) => group.tools);
  const declinedTools = declined.flatMap((group) => group.tools);
  const proposedAdditionTools = proposedAdditions.flatMap(
    (group) => group.tools,
  );
  const hasPendingDecisions = unanswered.length > 0;

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only summary of proposed server choices only. Nothing is installed, started, contacted, approved, or saved, no credentials are requested, and no agent settings are changed.",
    ),
  ];

  if (staleChoiceCount > 0) {
    body.push(
      el(
        "p",
        {},
        `${staleChoiceCount} prior ${staleChoiceCount === 1 ? "choice did" : "choices did"} not match the current plan and ${staleChoiceCount === 1 ? "was" : "were"} reset to unanswered.`,
      ),
    );
  }

  body.push(
    renderGroupSection(
      "Tools waiting for a setup decision",
      "These named tools belong to unanswered server offers. Each tool stays tied to its server and package version or HTTPS address.",
      unanswered,
      "No unanswered server offers remain.",
    ),
    renderGroupSection(
      "Proposed declines",
      "These offers are currently marked do not add. Returning to an offer keeps the other proposed choices intact.",
      declined,
      "No server offers are currently declined.",
    ),
    renderGroupSection(
      "Proposed additions (not installed or approved)",
      "These offers are only proposed to add. Nothing has been installed, contacted, or approved yet.",
      proposedAdditions,
      "No server offers are currently proposed to add.",
    ),
    renderBlockedSection(
      "Servers without an address",
      "These servers lack a package or HTTPS address, so they cannot be offered for setup. The current plan does not list individual tools for blocked entries.",
      missingAddress,
      "No servers are missing an address.",
    ),
  );

  if (otherBlocked.length > 0) {
    body.push(
      renderBlockedSection(
        "Other blocked servers",
        "These servers are blocked for a reason other than a missing address. The current plan does not list individual tools for blocked entries.",
        otherBlocked,
        "None.",
      ),
    );
  }

  const announcement = `${unanswered.length} unanswered (${toolsNeedingDecision.length} ${toolsNeedingDecision.length === 1 ? "tool" : "tools"} waiting); ${declined.length} declined; ${proposedAdditions.length} proposed additions (not installed or approved); ${missingAddress.length} without an address.`;

  return {
    proposedOnly: true,
    unanswered,
    declined,
    proposedAdditions,
    missingAddress,
    otherBlocked,
    toolsNeedingDecision,
    declinedTools,
    proposedAdditionTools,
    hasPendingDecisions,
    choices: normalized,
    staleChoiceCount,
    view: {
      title: "Server offer tool impact",
      body,
      announcement,
    },
  };
}

/** Return to a chosen offer in the details screen while preserving other valid proposed choices. */
export function readServerOfferReturn(
  values: ActionValues,
  plan: ServerPlan,
): ServerOfferReturnResult {
  const emptyChoices: ServerOfferChoice[] = plan.offers.map((offer, index) => ({
    index,
    server: offer.server,
    kind: offer.kind,
    source: serverOfferSourceIdentity(offer),
    decision: "unanswered",
  }));

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The return request is not valid.";
    return {
      status: "invalid",
      proposedOnly: true,
      message,
      invalidFields: [],
      choices: emptyChoices,
      view: serverOfferDetailsView(plan, {
        choices: emptyChoices,
        notice: message,
      }),
    };
  }

  const action = singleValue(values, "action");
  if (!action.ok || action.value !== SERVER_OFFER_RETURN_ACTION) {
    const message = "The return request is not valid.";
    return {
      status: "invalid",
      proposedOnly: true,
      message,
      invalidFields: ["action"],
      choices: emptyChoices,
      view: serverOfferDetailsView(plan, {
        choices: emptyChoices,
        notice: message,
      }),
    };
  }

  const invalidFields: string[] = [];
  const rawPlanIdentity = singleValue(values, "planIdentity");
  const currentPlanIdentity = encodeURIComponent(
    JSON.stringify(
      plan.offers.map((offer) => [
        offer.server,
        offer.kind,
        serverOfferSourceIdentity(offer),
      ]),
    ),
  );
  const rawIndex = singleValue(values, "offerIndex");
  let targetIndex = -1;
  if (
    !rawIndex.ok ||
    rawIndex.value === undefined ||
    !/^(0|[1-9][0-9]*)$/.test(rawIndex.value)
  ) {
    invalidFields.push("offerIndex");
  } else {
    const parsed = Number(rawIndex.value);
    if (!Number.isSafeInteger(parsed) || parsed >= plan.offers.length) {
      invalidFields.push("offerIndex");
    } else {
      targetIndex = parsed;
    }
  }

  const preservedChoices: ServerOfferChoice[] = [];
  for (let index = 0; index < plan.offers.length; index += 1) {
    const offer = plan.offers[index];
    const fieldName = serverOfferFieldName(index);
    const rawDecision = singleValue(values, fieldName);
    if (!rawDecision.ok) {
      invalidFields.push(fieldName);
      preservedChoices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: "unanswered",
      });
      continue;
    }
    if (rawDecision.value === undefined) {
      preservedChoices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: "unanswered",
      });
      continue;
    }
    if (rawDecision.value === "add" || rawDecision.value === "refuse") {
      preservedChoices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: rawDecision.value,
      });
      continue;
    }
    invalidFields.push(fieldName);
    preservedChoices.push({
      index,
      server: offer.server,
      kind: offer.kind,
      source: serverOfferSourceIdentity(offer),
      decision: "unanswered",
    });
  }

  if (!rawPlanIdentity.ok || rawPlanIdentity.value !== currentPlanIdentity) {
    invalidFields.push("planIdentity");
  }

  if (invalidFields.length > 0 || targetIndex < 0) {
    const stalePlan = invalidFields.includes("planIdentity");
    const message = stalePlan
      ? "The return request was built for a different server plan. Choices were reset to unanswered."
      : "The return request was not valid. No invalid choice was treated as adding a server.";
    const safeChoices = stalePlan ? emptyChoices : preservedChoices;
    return {
      status: "invalid",
      proposedOnly: true,
      message,
      invalidFields,
      choices: safeChoices,
      view: serverOfferDetailsView(plan, {
        choices: safeChoices,
        notice: message,
      }),
    };
  }

  const targetOffer = plan.offers[targetIndex];
  const targetFieldName = serverOfferFieldName(targetIndex);
  const notice = `Returned to offer ${targetIndex + 1} (${cleanText(targetOffer.server)}). Other proposed choices remain intact for review only.`;

  return {
    status: "ok",
    proposedOnly: true,
    targetIndex,
    targetFieldName,
    targetServer: targetOffer.server,
    choices: preservedChoices,
    view: serverOfferDetailsView(plan, {
      choices: preservedChoices,
      notice,
    }),
  };
}

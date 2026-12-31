/** Read-only picker review step for reconsidering one refused server offer before import. */

import type { Belt, ToolServerItem } from "../../core/src/belt-reader.ts";
import {
  planServerOffers,
  type KnownServer,
  type ServerOffer,
  type ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  buildServerRefusalRemainder,
  type ExcludedServerEntry,
  type PendingServerOffer,
  type PreservedServerEntry,
  type ServerOfferAnswer,
  type SetupNeededServer,
} from "../../core/src/server-refusal-remainder.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  readServerOfferChoices,
  serverOfferSourceIdentity,
  serverOfferDetailsView,
  type ServerOfferChoice,
} from "./server-offer-details.ts";

export const SERVER_REFUSAL_RECONSIDER_BACK_ACTION =
  "back-from-server-refusal-reconsideration";

export type ReconsideredToolEntry = {
  readonly itemIndex: number;
  readonly server: string;
  readonly tool: string;
  readonly toolIndex: number;
};

export type ReconsideredServerTarget =
  | {
      readonly index: number;
      readonly itemIndex: number;
      readonly server: string;
      readonly kind: "runs-program";
      readonly address: string;
      readonly package: string;
      readonly version: string;
      readonly command: readonly string[];
      readonly tools: readonly string[];
    }
  | {
      readonly index: number;
      readonly itemIndex: number;
      readonly server: string;
      readonly kind: "contacts-address";
      readonly address: string;
      readonly url: string;
      readonly host: string;
      readonly tools: readonly string[];
    };

export type ServerRefusalReconsiderationOptions = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
  readonly values: ActionValues;
  readonly offerIndex: number;
  /** Optional snapshot of the offer plan from when the earlier choices were made. */
  readonly expectedPlan?: ServerPlan;
};

export type ServerRefusalReconsiderationInvalidReason =
  | "invalid-choices"
  | "offer-revised"
  | "invalid-offer-index"
  | "offer-not-refused";

export type ServerRefusalReconsiderationResult =
  | {
      readonly status: "proposed";
      readonly proposedOnly: true;
      readonly plan: ServerPlan;
      readonly previousChoices: readonly ServerOfferChoice[];
      readonly reconsideredChoices: readonly ServerOfferChoice[];
      readonly target: ReconsideredServerTarget;
      readonly movedToNeedsSetup: readonly ReconsideredToolEntry[];
      readonly remainingExcluded: readonly ExcludedServerEntry[];
      readonly remainingPending: readonly PendingServerOffer[];
      readonly otherNeedsSetup: readonly SetupNeededServer[];
      readonly preservedSkills: readonly string[];
      readonly presentServers: readonly PreservedServerEntry[];
      readonly view: PickerView;
    }
  | {
      readonly status: "invalid";
      readonly proposedOnly: true;
      readonly reason: ServerRefusalReconsiderationInvalidReason;
      readonly message: string;
      readonly previousChoices: readonly ServerOfferChoice[];
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function cloneChoice(choice: ServerOfferChoice): ServerOfferChoice {
  return {
    index: choice.index,
    server: choice.server,
    kind: choice.kind,
    source: choice.source,
    decision: choice.decision,
  };
}

function planKey(plan: ServerPlan): string {
  return JSON.stringify({
    present: plan.present,
    offers: plan.offers.map((offer) =>
      offer.kind === "runs-program"
        ? {
            server: offer.server,
            kind: offer.kind,
            package: offer.package,
            version: offer.version,
            command: offer.command,
            tools: offer.tools,
          }
        : {
            server: offer.server,
            kind: offer.kind,
            url: offer.url,
            host: offer.host,
            tools: offer.tools,
          },
    ),
    blocked: plan.blocked.map((entry) => ({
      server: entry.server,
      reason: entry.reason,
    })),
  });
}

function verbatimAddress(
  offer: ServerOffer,
  item: ToolServerItem | undefined,
): string {
  if (offer.kind === "runs-program") {
    if (item?.package !== undefined) return item.package;
    const ecosystem = offer.command[0] === "docker" ? "oci" : "npm";
    return `${ecosystem}:${offer.package}@${offer.version}`;
  }
  return item?.url ?? offer.url;
}

function buildTarget(
  index: number,
  itemIndex: number,
  offer: ServerOffer,
  item: ToolServerItem | undefined,
): ReconsideredServerTarget {
  const address = verbatimAddress(offer, item);
  if (offer.kind === "runs-program") {
    return {
      index,
      itemIndex,
      server: offer.server,
      kind: "runs-program",
      address,
      package: offer.package,
      version: offer.version,
      command: [...offer.command],
      tools: [...offer.tools],
    };
  }
  return {
    index,
    itemIndex,
    server: offer.server,
    kind: "contacts-address",
    address,
    url: offer.url,
    host: offer.host,
    tools: [...offer.tools],
  };
}

function invalidResult(
  plan: ServerPlan,
  reason: ServerRefusalReconsiderationInvalidReason,
  message: string,
  previousChoices: readonly ServerOfferChoice[],
  view?: PickerView,
): ServerRefusalReconsiderationResult {
  const cloned = previousChoices.map(cloneChoice);
  return {
    status: "invalid",
    proposedOnly: true,
    reason,
    message,
    previousChoices: cloned,
    view:
      view ??
      serverOfferDetailsView(plan, {
        choices: cloned,
        notice: message,
      }),
  };
}

function listSection(
  title: string,
  rows: readonly ViewNode[],
  emptyText: string,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, title),
    rows.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...rows.map((row) => el("li", {}, row))),
  );
}

function renderCodeList(tools: readonly string[]): ViewNode[] {
  if (tools.length === 0) return ["no listed tools"];
  const nodes: ViewNode[] = [];
  tools.forEach((tool, index) => {
    if (index > 0) nodes.push(", ");
    nodes.push(el("code", {}, cleanText(tool)));
  });
  return nodes;
}

function renderTargetDetails(target: ReconsideredServerTarget): ViewNode[] {
  if (target.kind === "runs-program") {
    const commandNodes: ViewNode =
      target.command.length === 0
        ? el("dd", {}, "No command arguments supplied.")
        : el(
            "dd",
            {},
            el(
              "ol",
              {},
              ...target.command.map((arg) =>
                el("li", {}, el("code", {}, cleanText(arg))),
              ),
            ),
          );
    return [
      el("p", {}, el("strong", {}, "Runs a program on this computer")),
      el(
        "dl",
        {},
        el("dt", {}, "Server"),
        el("dd", {}, cleanText(target.server)),
        el("dt", {}, "Exact package and version"),
        el("dd", {}, el("code", {}, cleanText(target.address))),
        el("dt", {}, "Package"),
        el("dd", {}, el("code", {}, cleanText(target.package))),
        el("dt", {}, "Version"),
        el("dd", {}, el("code", {}, cleanText(target.version))),
        el("dt", {}, "Command arguments (shown as inert text, not executed)"),
        commandNodes,
      ),
    ];
  }
  return [
    el("p", {}, el("strong", {}, "Contacts an HTTPS address")),
    el(
      "dl",
      {},
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(target.server)),
      el("dt", {}, "Exact HTTPS address (shown as inert text, not contacted)"),
      el("dd", {}, el("code", {}, cleanText(target.address))),
      el("dt", {}, "Host"),
      el("dd", {}, el("code", {}, cleanText(target.host))),
    ),
  ];
}

function answersFromChoices(
  choices: readonly ServerOfferChoice[],
): Map<string, ServerOfferAnswer> {
  return new Map<string, ServerOfferAnswer>(
    choices.map((choice) => [choice.server, choice.decision]),
  );
}

/**
 * Preview changing exactly one refused server offer to "add" (needs setup)
 * while leaving all other choices, unanswered offers, omissions, and skills
 * untouched. Performs no installation, credential collection, connection, or
 * approval write.
 */
export function reconsiderRefusedServer(
  options: ServerRefusalReconsiderationOptions,
): ServerRefusalReconsiderationResult {
  const toolItems = options.belt.items.filter((item) => item.kind === "tool");
  const plan = planServerOffers(toolItems, options.known);
  const choiceResult = readServerOfferChoices(options.values, plan);

  if (choiceResult.status === "invalid") {
    return invalidResult(
      plan,
      "invalid-choices",
      choiceResult.message,
      choiceResult.choices,
      choiceResult.view,
    );
  }

  const previousChoices = choiceResult.choices.map(cloneChoice);

  if (
    options.expectedPlan !== undefined &&
    planKey(options.expectedPlan) !== planKey(plan)
  ) {
    return invalidResult(
      plan,
      "offer-revised",
      "The offer changed since your earlier review. Start a fresh review before comparing changes.",
      plan.offers.map((offer, index) => ({
        index,
        server: offer.server,
        kind: offer.kind,
        decision: "unanswered" as const,
        source: serverOfferSourceIdentity(offer),
      })),
    );
  }

  if (
    !Number.isInteger(options.offerIndex) ||
    options.offerIndex < 0 ||
    options.offerIndex >= plan.offers.length
  ) {
    return invalidResult(
      plan,
      "invalid-offer-index",
      "The selected offer could not be found in this review.",
      previousChoices,
    );
  }

  const targetChoice = previousChoices[options.offerIndex]!;
  if (targetChoice.decision !== "refuse") {
    return invalidResult(
      plan,
      "offer-not-refused",
      targetChoice.decision === "unanswered"
        ? `Server ${cleanText(targetChoice.server)} is unanswered, not refused. Unanswered offers remain separate from refusals.`
        : `Server ${cleanText(targetChoice.server)} is not currently refused.`,
      previousChoices,
    );
  }

  const reconsideredChoices: ServerOfferChoice[] = previousChoices.map(
    (choice, index) =>
      index === options.offerIndex
        ? { ...cloneChoice(choice), decision: "add" }
        : cloneChoice(choice),
  );

  const reconsideredRemainder = buildServerRefusalRemainder({
    belt: options.belt,
    known: options.known,
    answers: answersFromChoices(reconsideredChoices),
  });

  const targetOffer = plan.offers[options.offerIndex]!;
  const setupEntry = reconsideredRemainder.needsSetup.find(
    (entry) => entry.server === targetOffer.server,
  );
  const itemIndex = setupEntry?.itemIndex ?? -1;
  const rawItem = itemIndex >= 0 ? options.belt.items[itemIndex] : undefined;
  const targetItem =
    rawItem !== undefined && rawItem.kind === "tool" ? rawItem : undefined;

  const target = buildTarget(
    options.offerIndex,
    itemIndex,
    targetOffer,
    targetItem,
  );

  const movedToNeedsSetup: ReconsideredToolEntry[] = (
    setupEntry?.tools ?? targetOffer.tools
  ).map((tool, toolIndex) => ({
    itemIndex,
    server: targetOffer.server,
    tool,
    toolIndex,
  }));

  const otherNeedsSetup = reconsideredRemainder.needsSetup.filter(
    (entry) => entry.server !== targetOffer.server,
  );

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Preview only. No server is installed, started, contacted, granted permission, or saved, no keys or credentials are collected, and backing out preserves your earlier choices.",
    ),
    el(
      "section",
      {},
      el("h2", {}, `Reconsidering: ${cleanText(target.server)}`),
      ...renderTargetDetails(target),
      el(
        "p",
        {},
        "Changing only this refused answer to add moves its tools to needs separate setup; it is still not installed.",
      ),
    ),
    listSection(
      "Tools moving to needs setup",
      movedToNeedsSetup.map((entry) =>
        el(
          "span",
          {},
          el("strong", {}, cleanText(entry.server)),
          `: `,
          el("code", {}, cleanText(entry.tool)),
          ` (entry ${entry.toolIndex + 1})`,
        ),
      ),
      "No tools are listed for this server.",
    ),
    listSection(
      "Remaining omissions",
      reconsideredRemainder.excluded.map((entry) =>
        el(
          "span",
          {},
          el("strong", {}, cleanText(entry.server)),
          ` (${entry.reason}): `,
          ...renderCodeList(entry.tools),
          ` — ${cleanText(entry.message)}`,
        ),
      ),
      "No other omissions remain.",
    ),
    listSection(
      "Still unanswered (kept distinct from refusals)",
      reconsideredRemainder.pendingOffers.map((entry) =>
        el(
          "span",
          {},
          el("strong", {}, cleanText(entry.server)),
          `: `,
          ...renderCodeList(entry.tools),
          ` — ${cleanText(entry.message)}`,
        ),
      ),
      "No offers remain unanswered.",
    ),
    listSection(
      "Other servers already needing setup",
      otherNeedsSetup.map((entry) =>
        el(
          "span",
          {},
          el("strong", {}, cleanText(entry.server)),
          `: `,
          ...renderCodeList(entry.tools),
        ),
      ),
      "No other servers are marked for setup.",
    ),
    listSection(
      "Preserved skills",
      reconsideredRemainder.preservedSkills.map((name) =>
        el("strong", {}, cleanText(name)),
      ),
      "No skills in this belt.",
    ),
    actionForm(
      SERVER_REFUSAL_RECONSIDER_BACK_ACTION,
      { offerIndex: String(options.offerIndex) },
      el("button", { type: "submit" }, "Back and keep earlier choices"),
    ),
  ];

  const announcement = `Preview: changing ${cleanText(target.server)} would move ${movedToNeedsSetup.length} ${movedToNeedsSetup.length === 1 ? "tool" : "tools"} to needs setup; ${reconsideredRemainder.excluded.length} ${reconsideredRemainder.excluded.length === 1 ? "omission remains" : "omissions remain"}; ${reconsideredRemainder.pendingOffers.length} unanswered.`;

  return {
    status: "proposed",
    proposedOnly: true,
    plan,
    previousChoices,
    reconsideredChoices,
    target,
    movedToNeedsSetup,
    remainingExcluded: reconsideredRemainder.excluded,
    remainingPending: reconsideredRemainder.pendingOffers,
    otherNeedsSetup,
    preservedSkills: reconsideredRemainder.preservedSkills,
    presentServers: reconsideredRemainder.presentServers,
    view: {
      title: `Reconsider refused server: ${cleanText(target.server)}`,
      body,
      announcement,
    },
  };
}

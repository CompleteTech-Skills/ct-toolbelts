/** Read-only plain-language summary of tentative ServerOffer choices before answering. */

import type { ServerOffer } from "../../core/src/missing-server-offer.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  serverOfferSourceIdentity,
  type ServerOfferChoice,
  type ServerOfferDecision,
} from "./server-offer-details.ts";

export type ServerOfferExecutionStatus =
  "proposed-add" | "refused" | "unanswered";

type ServerOfferExecutionBase = {
  readonly index: number;
  readonly server: string;
  readonly source: string;
  readonly decision: ServerOfferDecision;
  readonly status: ServerOfferExecutionStatus;
  readonly staleChoiceIgnored: boolean;
  readonly tools: readonly string[];
};

export type ProgramLaunchSummaryItem = ServerOfferExecutionBase & {
  readonly kind: "runs-program";
  readonly package: string;
  readonly version: string;
  readonly command: readonly string[];
};

export type AddressContactSummaryItem = ServerOfferExecutionBase & {
  readonly kind: "contacts-address";
  readonly url: string;
  readonly host: string;
};

export type ServerOfferExecutionItem =
  ProgramLaunchSummaryItem | AddressContactSummaryItem;

export type ServerOfferExecutionSummary = {
  readonly readOnly: true;
  readonly proposedOnly: true;
  readonly programLaunches: readonly ProgramLaunchSummaryItem[];
  readonly addressContacts: readonly AddressContactSummaryItem[];
  readonly counts: {
    readonly total: number;
    readonly proposedAdd: number;
    readonly refused: number;
    readonly unanswered: number;
    readonly programLaunches: number;
    readonly addressContacts: number;
    readonly staleChoicesIgnored: number;
  };
  readonly sharedDestinations: readonly string[];
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function isValidDecision(value: unknown): value is ServerOfferDecision {
  return value === "add" || value === "refuse" || value === "unanswered";
}

function decisionToStatus(
  decision: ServerOfferDecision,
): ServerOfferExecutionStatus {
  switch (decision) {
    case "add":
      return "proposed-add";
    case "refuse":
      return "refused";
    default:
      return "unanswered";
  }
}

function destinationKey(offer: ServerOffer): string {
  return offer.kind === "runs-program"
    ? `${offer.package}@${offer.version}`
    : offer.url;
}

function statusDescription(
  kind: ServerOffer["kind"],
  status: ServerOfferExecutionStatus,
): string {
  switch (status) {
    case "proposed-add":
      return kind === "runs-program"
        ? "Proposed to add (program not yet run or installed)"
        : "Proposed to add (address not yet contacted)";
    case "refused":
      return "Refused (explicitly declined)";
    default:
      return "Unanswered (no choice recorded)";
  }
}

function plural(count: number, singular: string, many: string): string {
  return `${count} ${count === 1 ? singular : many}`;
}

function renderTools(tools: readonly string[]): ViewNode {
  if (tools.length === 0) {
    return el("p", {}, "Affected tools: None listed.");
  }
  return el(
    "div",
    {},
    el("p", {}, "Affected tools:"),
    el(
      "ul",
      {},
      ...tools.map((tool) => el("li", {}, el("code", {}, cleanText(tool)))),
    ),
  );
}

function renderProgramLaunchItem(item: ProgramLaunchSummaryItem): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Choice"),
    el(
      "dd",
      {},
      statusDescription(item.kind, item.status),
      item.staleChoiceIgnored
        ? " A previous selection did not match this offer and was ignored."
        : "",
    ),
    el("dt", {}, "Package"),
    el("dd", {}, el("code", {}, cleanText(item.package))),
    el("dt", {}, "Version"),
    el("dd", {}, el("code", {}, cleanText(item.version))),
    el("dt", {}, "Proposed command (inert text, not executed)"),
    item.command.length === 0
      ? el("dd", {}, "No command arguments supplied.")
      : el(
          "dd",
          {},
          el(
            "ol",
            {},
            ...item.command.map((arg) =>
              el("li", {}, el("code", {}, cleanText(arg))),
            ),
          ),
        ),
  ];

  return el(
    "li",
    {},
    el("h3", {}, `Offer ${item.index + 1}: ${cleanText(item.server)}`),
    el("dl", {}, ...details),
    renderTools(item.tools),
  );
}

function renderAddressContactItem(item: AddressContactSummaryItem): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Choice"),
    el(
      "dd",
      {},
      statusDescription(item.kind, item.status),
      item.staleChoiceIgnored
        ? " A previous selection did not match this offer and was ignored."
        : "",
    ),
    el("dt", {}, "HTTPS address (inert text, not contacted)"),
    el("dd", {}, el("code", {}, cleanText(item.url))),
    el("dt", {}, "Host"),
    el("dd", {}, el("code", {}, cleanText(item.host))),
  ];

  return el(
    "li",
    {},
    el("h3", {}, `Offer ${item.index + 1}: ${cleanText(item.server)}`),
    el("dl", {}, ...details),
    renderTools(item.tools),
  );
}

function matchChoices(
  offers: readonly ServerOffer[],
  choices: readonly ServerOfferChoice[] | undefined,
): {
  readonly resolved: ReadonlyArray<{
    readonly source: string;
    readonly decision: ServerOfferDecision;
    readonly staleChoiceIgnored: boolean;
  }>;
  readonly staleChoicesIgnored: number;
} {
  const sources = offers.map((offer) => serverOfferSourceIdentity(offer));
  const buckets: ServerOfferChoice[][] = offers.map(() => []);
  let staleChoicesIgnored = 0;

  if (choices !== undefined) {
    for (const choice of choices) {
      if (
        choice === null ||
        typeof choice !== "object" ||
        !Number.isInteger(choice.index) ||
        choice.index < 0 ||
        choice.index >= offers.length
      ) {
        staleChoicesIgnored += 1;
        continue;
      }

      const offer = offers[choice.index];
      const expectedSource = sources[choice.index];
      if (
        choice.server !== offer.server ||
        choice.kind !== offer.kind ||
        choice.source !== expectedSource ||
        !isValidDecision(choice.decision)
      ) {
        staleChoicesIgnored += 1;
        continue;
      }

      buckets[choice.index].push(choice);
    }
  }

  const resolved = offers.map((_, index) => {
    const matches = buckets[index];
    if (matches.length === 0) {
      return {
        source: sources[index],
        decision: "unanswered" as const,
        staleChoiceIgnored: false,
      };
    }
    if (matches.length > 1) {
      const firstDecision = matches[0].decision;
      const allSame = matches.every(
        (entry) => entry.decision === firstDecision,
      );
      if (!allSame) {
        staleChoicesIgnored += matches.length;
        return {
          source: sources[index],
          decision: "unanswered" as const,
          staleChoiceIgnored: true,
        };
      }
      staleChoicesIgnored += matches.length - 1;
      return {
        source: sources[index],
        decision: firstDecision,
        staleChoiceIgnored: false,
      };
    }
    return {
      source: sources[index],
      decision: matches[0].decision,
      staleChoiceIgnored: false,
    };
  });

  // Mark individual offers whose index received an invalid/stale choice entry.
  const staleIndices = new Set<number>();
  if (choices !== undefined) {
    for (const choice of choices) {
      if (
        choice !== null &&
        typeof choice === "object" &&
        Number.isInteger(choice.index) &&
        choice.index >= 0 &&
        choice.index < offers.length
      ) {
        const offer = offers[choice.index];
        const expectedSource = sources[choice.index];
        if (
          choice.server !== offer.server ||
          choice.kind !== offer.kind ||
          choice.source !== expectedSource ||
          !isValidDecision(choice.decision)
        ) {
          staleIndices.add(choice.index);
        }
      }
    }
  }

  return {
    resolved: resolved.map((entry, index) => ({
      ...entry,
      staleChoiceIgnored: entry.staleChoiceIgnored || staleIndices.has(index),
    })),
    staleChoicesIgnored,
  };
}

/** Build a read-only summary of tentative server choices without side effects. */
export function serverOfferExecutionSummary(
  offers: readonly ServerOffer[],
  choices?: readonly ServerOfferChoice[],
): ServerOfferExecutionSummary {
  const { resolved, staleChoicesIgnored } = matchChoices(offers, choices);

  const programLaunches: ProgramLaunchSummaryItem[] = [];
  const addressContacts: AddressContactSummaryItem[] = [];
  const destinationCounts = new Map<string, number>();

  let proposedAdd = 0;
  let refused = 0;
  let unanswered = 0;

  for (let index = 0; index < offers.length; index += 1) {
    const offer = offers[index];
    const matched = resolved[index];
    const status = decisionToStatus(matched.decision);
    const dest = destinationKey(offer);
    destinationCounts.set(dest, (destinationCounts.get(dest) ?? 0) + 1);

    if (status === "proposed-add") proposedAdd += 1;
    else if (status === "refused") refused += 1;
    else unanswered += 1;

    if (offer.kind === "runs-program") {
      programLaunches.push({
        index,
        server: offer.server,
        kind: "runs-program",
        source: matched.source,
        decision: matched.decision,
        status,
        staleChoiceIgnored: matched.staleChoiceIgnored,
        package: offer.package,
        version: offer.version,
        command: [...offer.command],
        tools: [...offer.tools],
      });
    } else {
      addressContacts.push({
        index,
        server: offer.server,
        kind: "contacts-address",
        source: matched.source,
        decision: matched.decision,
        status,
        staleChoiceIgnored: matched.staleChoiceIgnored,
        url: offer.url,
        host: offer.host,
        tools: [...offer.tools],
      });
    }
  }

  const sharedDestinations = [...destinationCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([dest]) => dest);

  const counts = {
    total: offers.length,
    proposedAdd,
    refused,
    unanswered,
    programLaunches: programLaunches.length,
    addressContacts: addressContacts.length,
    staleChoicesIgnored,
  };

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only preview. Nothing is installed, executed, or contacted, no credentials are collected, and no settings are changed.",
    ),
    el(
      "p",
      {},
      `${plural(counts.total, "server offer", "server offers")}: ${plural(counts.proposedAdd, "proposed addition", "proposed additions")}, ${plural(counts.refused, "explicit refusal", "explicit refusals")}, ${plural(counts.unanswered, "unanswered offer", "unanswered offers")}.`,
    ),
  ];

  if (staleChoicesIgnored > 0) {
    body.push(
      el(
        "p",
        {},
        `${plural(staleChoicesIgnored, "stale or conflicting selection was", "stale or conflicting selections were")} ignored and not applied to current offers.`,
      ),
    );
  }

  if (sharedDestinations.length > 0) {
    body.push(
      el(
        "p",
        {},
        "Multiple servers share a destination. Each server keeps its own separate choice; refusing one does not refuse or answer another.",
      ),
    );
  }

  body.push(
    el(
      "section",
      {},
      el("h2", {}, "Proposed program launches"),
      programLaunches.length === 0
        ? el("p", {}, "None.")
        : el("ul", {}, ...programLaunches.map(renderProgramLaunchItem)),
    ),
    el(
      "section",
      {},
      el("h2", {}, "Proposed HTTPS address contacts"),
      addressContacts.length === 0
        ? el("p", {}, "None.")
        : el("ul", {}, ...addressContacts.map(renderAddressContactItem)),
    ),
  );

  const announcementParts = [
    `${plural(counts.programLaunches, "program launch", "program launches")}`,
    `${plural(counts.addressContacts, "HTTPS address contact", "HTTPS address contacts")}`,
    `${counts.proposedAdd} proposed to add`,
    `${counts.refused} explicitly refused`,
    `${counts.unanswered} unanswered`,
  ];
  if (staleChoicesIgnored > 0) {
    announcementParts.push(
      `${plural(staleChoicesIgnored, "stale selection", "stale selections")} ignored`,
    );
  }

  return {
    readOnly: true,
    proposedOnly: true,
    programLaunches,
    addressContacts,
    counts,
    sharedDestinations,
    view: {
      title: "Review combined effect of server choices",
      body,
      announcement: `${announcementParts.join("; ")}. Read-only preview.`,
    },
  };
}

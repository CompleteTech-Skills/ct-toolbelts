/** Local, proposed-only comparison of two answers to one missing-server review. */

import type { ServerPlan } from "../../core/src/missing-server-offer.ts";
import {
  serverOfferDetailsView,
  type ServerOfferChoice,
  type ServerOfferDecision,
} from "./server-offer-details.ts";
import { el, type PickerView } from "./picker-view.ts";

export type ServerOfferDraft = {
  readonly plan: ServerPlan;
  readonly choices: readonly ServerOfferChoice[];
};

export type ServerOfferDraftChange =
  | "newly-refused"
  | "withdrawn-proposal"
  | "unchanged-answer"
  | "unanswered"
  | "changed-answer";

export type ServerOfferDraftDifferenceRow = {
  readonly index: number;
  readonly server: string;
  readonly address: string;
  readonly tools: readonly string[];
  readonly previous: ServerOfferDecision;
  readonly current: ServerOfferDecision;
  readonly change: ServerOfferDraftChange;
};

export type ServerOfferDraftDifferencesResult =
  | {
      readonly status: "proposed";
      readonly proposedOnly: true;
      readonly rows: readonly ServerOfferDraftDifferenceRow[];
      readonly view: PickerView;
    }
  | {
      readonly status: "invalid";
      readonly proposedOnly: true;
      readonly message: string;
      readonly view: PickerView;
    };

function requestKey(plan: ServerPlan): string {
  return JSON.stringify(plan);
}

function decisionMap(
  plan: ServerPlan,
  choices: readonly ServerOfferChoice[],
): Map<number, ServerOfferDecision> | undefined {
  if (choices.length !== plan.offers.length) return undefined;
  const result = new Map<number, ServerOfferDecision>();
  for (const choice of choices) {
    const offer = plan.offers[choice.index];
    if (
      offer === undefined ||
      !Number.isInteger(choice.index) ||
      result.has(choice.index) ||
      choice.server !== offer.server ||
      choice.kind !== offer.kind ||
      (choice.decision !== "add" &&
        choice.decision !== "refuse" &&
        choice.decision !== "unanswered")
    ) {
      return undefined;
    }
    result.set(choice.index, choice.decision);
  }
  return result.size === plan.offers.length ? result : undefined;
}

function offerAddress(offer: ServerPlan["offers"][number]): string {
  if (offer.kind === "contacts-address") return offer.url;
  const ecosystem = offer.command[0] === "docker" ? "oci" : "npm";
  return `${ecosystem}:${offer.package}@${offer.version}`;
}

function classify(
  previous: ServerOfferDecision,
  current: ServerOfferDecision,
): ServerOfferDraftChange {
  if (current === "refuse" && previous !== "refuse") return "newly-refused";
  if (previous === "add" && current === "unanswered")
    return "withdrawn-proposal";
  if (previous === current && current !== "unanswered")
    return "unchanged-answer";
  if (current === "unanswered") return "unanswered";
  return "changed-answer";
}

function rowView(row: ServerOfferDraftDifferenceRow) {
  const label = row.change.replaceAll("-", " ");
  const capitalizedLabel = `${label[0]?.toUpperCase() ?? ""}${label.slice(1)}`;
  return el(
    "li",
    {},
    el("h3", {}, row.server),
    el(
      "p",
      {},
      `Change: ${capitalizedLabel}. Previous: ${row.previous}; current: ${row.current}.`,
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Exact package version or HTTPS address"),
      el("dd", {}, el("code", {}, row.address)),
      el("dt", {}, "Affected tools"),
      el(
        "dd",
        {},
        row.tools.length === 0 ? "None listed." : row.tools.join(", "),
      ),
    ),
  );
}

function invalidResult(plan: ServerPlan, message: string) {
  return {
    status: "invalid" as const,
    proposedOnly: true as const,
    message,
    view: serverOfferDetailsView(plan, { notice: message }),
  };
}

/** Compare parsed drafts tied to the same plan; no choice here authorizes an action. */
export function serverOfferDraftDifferences(
  before: ServerOfferDraft,
  after: ServerOfferDraft,
): ServerOfferDraftDifferencesResult {
  if (requestKey(before.plan) !== requestKey(after.plan)) {
    return invalidResult(
      after.plan,
      "The requested servers or addresses changed. Start a fresh review before comparing these drafts.",
    );
  }

  const previous = decisionMap(before.plan, before.choices);
  const current = decisionMap(after.plan, after.choices);
  if (previous === undefined || current === undefined) {
    return invalidResult(
      after.plan,
      "These proposed choices do not match the offer review. Submit the review again.",
    );
  }

  const rows = before.plan.offers.map((offer, index) => {
    const previousDecision = previous.get(index) ?? "unanswered";
    const currentDecision = current.get(index) ?? "unanswered";
    return {
      index,
      server: offer.server,
      address: offerAddress(offer),
      tools: [...offer.tools],
      previous: previousDecision,
      current: currentDecision,
      change: classify(previousDecision, currentDecision),
    };
  });

  const view: PickerView = {
    title: "Changes to proposed server answers",
    body: [
      el(
        "p",
        {},
        "Local comparison of two proposed responses to the same missing-server review. This records no consent and makes no changes.",
      ),
      rows.length === 0
        ? el("p", {}, "No missing-server offers to compare.")
        : el("ul", {}, ...rows.map(rowView)),
    ],
    announcement: `${rows.length} missing-server ${rows.length === 1 ? "offer" : "offers"} compared; proposed only.`,
  };

  return { status: "proposed", proposedOnly: true, rows, view };
}

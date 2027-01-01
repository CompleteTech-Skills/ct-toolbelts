/** In-memory keyboard review of one missing server at a time. */
import { randomUUID } from "node:crypto";
import type { ServerPlan } from "../../core/src/missing-server-offer.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
  type ServerOfferChoice,
} from "./server-offer-details.ts";

export type ServerOfferNavigationState = {
  readonly status: "review" | "invalid" | "cancelled";
  readonly proposedOnly: true;
  readonly focusedIndex: number | null;
  readonly unansweredCount: number;
  readonly choices: readonly ServerOfferChoice[];
  readonly view: PickerView;
};

function resume(
  plan: ServerPlan,
  draft: readonly ServerOfferChoice[],
): readonly ServerOfferChoice[] {
  return plan.offers.map((offer, index) => {
    const source = serverOfferSourceIdentity(offer);
    const matches = draft.filter(
      (choice) =>
        choice.index === index &&
        choice.server === offer.server &&
        choice.kind === offer.kind &&
        choice.source === source,
    );
    const decision = matches.length === 1 ? matches[0].decision : "unanswered";
    return {
      index,
      server: offer.server,
      kind: offer.kind,
      source,
      decision:
        decision === "add" || decision === "refuse" ? decision : "unanswered",
    };
  });
}

function unansweredFrom(
  choices: readonly ServerOfferChoice[],
  index: number,
  step: -1 | 1,
): number {
  for (let offset = 1; offset < choices.length; offset++) {
    const candidate = (index + step * offset + choices.length) % choices.length;
    if (choices[candidate].decision === "unanswered") return candidate;
  }
  return index;
}

function button(value: string, label: string) {
  // The picker restores keyboard focus by id after a form update.
  return el(
    "button",
    { type: "submit", id: `server-review-${value}`, name: "move", value },
    label,
  );
}

function serverLabel(choice: ServerOfferChoice): string {
  return choice.server.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function navigationView(
  plan: ServerPlan,
  choices: readonly ServerOfferChoice[],
  focused: ServerOfferChoice | undefined,
  previewId: string,
  remaining: number,
  notice: string,
): PickerView {
  const progress = !focused
    ? "No missing servers to offer."
    : remaining === 0
      ? "All offers have a proposed answer. You can still change an answer."
      : `${remaining} of ${choices.length} ${choices.length === 1 ? "offer" : "offers"} unanswered.`;
  const position = focused
    ? `Offer ${focused.index + 1} of ${choices.length}, ${serverLabel(focused)}.`
    : "";
  const announcement = [notice, progress, position].filter(Boolean).join(" ");
  const details = serverOfferDetailsView(plan, {
    choices,
    previewId,
    notice: announcement,
  });

  // Keep the original field names, labels and execution details. Only the focused
  // fieldset submits a radio value. The other proposals stay in the controller.
  function scopeForm(node: ViewNode): ViewNode {
    if (typeof node === "string") return node;
    if (node.tag !== "form")
      return { ...node, children: node.children.map(scopeForm) };
    let index = 0;
    const children = node.children.filter((child) => {
      if (typeof child === "string") return true;
      if (child.tag === "fieldset") return index++ === focused?.index;
      return child.tag !== "button" || focused !== undefined;
    });
    if (remaining > 0) {
      children.push(
        button("previous", "Previous unanswered offer"),
        button("next", "Next unanswered offer"),
      );
    }
    children.push(button("cancel", "Cancel review"));
    const others = choices.filter((choice) => choice !== focused);
    if (others.length > 0) {
      children.push(
        el("h3", {}, "Other offers"),
        el(
          "ul",
          {},
          ...others.map((choice) => {
            const answer =
              choice.decision === "refuse"
                ? "Do not add"
                : choice.decision === "add"
                  ? "Propose adding"
                  : "Unanswered";
            return el(
              "li",
              {},
              button(
                serverOfferFieldName(choice.index),
                `Revisit offer ${choice.index + 1}, ${serverLabel(choice)} (${answer})`,
              ),
            );
          }),
        ),
      );
    }
    return { ...node, children };
  }
  return { ...details, body: details.body.map(scopeForm), announcement };
}

function single(values: ActionValues, key: string): string | undefined {
  const field = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : undefined;
}

/** Resume a parsed draft. Every rendered form belongs to one review step only. */
export function createServerOfferUnansweredNavigation(
  initialPlan: ServerPlan,
  draft: readonly ServerOfferChoice[] = [],
) {
  let plan = structuredClone(initialPlan);
  let choices = resume(plan, draft);
  let focus =
    choices.find((choice) => choice.decision === "unanswered")?.index ?? 0;
  let previewId = randomUUID();
  let cancelled = false;
  let notice = "";

  function snapshot(error?: string): ServerOfferNavigationState {
    const remaining = choices.filter(
      (choice) => choice.decision === "unanswered",
    ).length;
    const message = "Server review cancelled. No proposals were kept.";
    return {
      status: cancelled ? "cancelled" : error ? "invalid" : "review",
      proposedOnly: true,
      focusedIndex: choices[focus]?.index ?? null,
      unansweredCount: remaining,
      choices: choices.map((choice) => ({ ...choice })),
      view: cancelled
        ? {
            title: "Review missing servers",
            body: [el("p", {}, message)],
            announcement: message,
          }
        : navigationView(
            plan,
            choices,
            choices[focus],
            previewId,
            remaining,
            error ?? notice,
          ),
    };
  }

  function handle(values: ActionValues): ServerOfferNavigationState {
    if (cancelled) return snapshot();
    if (
      !values ||
      typeof values !== "object" ||
      Array.isArray(values) ||
      single(values, "action") !== SERVER_OFFER_REVIEW_ACTION ||
      single(values, "previewId") !== previewId
    ) {
      return snapshot("This form does not match the current review.");
    }
    const field = serverOfferFieldName(focus);
    if (
      Object.keys(values).some(
        (key) => !["action", "previewId", "move", field].includes(key),
      ) ||
      (Object.hasOwn(values, field) && single(values, field) === undefined)
    ) {
      return snapshot("Submit one choice for the current offer.");
    }
    const move = single(values, "move");
    if (move === "cancel") {
      choices = [];
      cancelled = true;
      return snapshot();
    }
    if (!choices[focus]) return snapshot("There is no offer to review.");
    const target = choices.find(
      (choice) =>
        choice.index !== focus && serverOfferFieldName(choice.index) === move,
    );
    if (move === "previous" || move === "next") {
      if (!choices.some((choice) => choice.decision === "unanswered"))
        return snapshot("No unanswered offers remain.");
    } else if (!target && Object.hasOwn(values, "move")) {
      return snapshot("Choose a valid review action.");
    }

    // Merge only the displayed edit before searching, so a newly answered
    // offer is immediately skipped and a refusal stays an explicit proposal.
    const fields: Record<string, readonly string[]> = { action: values.action };
    for (const choice of choices) {
      if (choice.decision !== "unanswered")
        fields[serverOfferFieldName(choice.index)] = [choice.decision];
    }
    if (Object.hasOwn(values, field)) fields[field] = values[field];
    const result = readServerOfferChoices(fields, plan);
    if (result.status === "invalid") return snapshot(result.message);

    choices = result.choices;
    if (target) focus = target.index;
    else if (move === "previous" || move === "next") {
      focus = unansweredFrom(choices, focus, move === "next" ? 1 : -1);
    }
    previewId = randomUUID();
    notice = "";
    return snapshot();
  }

  function replacePlan(next: ServerPlan): ServerOfferNavigationState {
    if (cancelled) return snapshot();
    plan = structuredClone(next);
    choices = resume(plan, []);
    focus = 0;
    previewId = randomUUID();
    notice = "The server plan changed. Review the new offers from the start.";
    return snapshot();
  }

  return { current: () => snapshot(), handle, replacePlan };
}

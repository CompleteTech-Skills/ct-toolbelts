/** Human-readable picker screen for reviewing missing servers from a ServerPlan. */

import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const SERVER_OFFER_REVIEW_ACTION = "review-server-offers";
export const SERVER_OFFER_CHOICE_FORM_ID = "server-offer-choice-form";

export type ServerOfferDecision = "add" | "refuse" | "unanswered";

export type ServerOfferChoice = {
  readonly index: number;
  readonly server: string;
  readonly kind: ServerOffer["kind"];
  readonly source: string;
  readonly decision: ServerOfferDecision;
};

export type ServerOfferDetailsOptions = {
  /** Previous proposed choices to reflect on re-render without locking out other offers. */
  readonly choices?: readonly ServerOfferChoice[];
  /** Preview binding included in the form when used by a review loop. */
  readonly previewId?: string;
  /** Optional notice shown above the sections. */
  readonly notice?: string | null;
};

export type ServerOfferChoiceResult =
  | {
      readonly status: "proposed";
      readonly proposedOnly: true;
      readonly choices: readonly ServerOfferChoice[];
      readonly hasUnanswered: boolean;
      readonly hasRefused: boolean;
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

type BlockedServer = ServerPlan["blocked"][number];

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

/** Return the form field name for the offer at the given index. */
export function serverOfferFieldName(index: number): string {
  return `offer-${index}`;
}

/** Stable identity for the complete offered source, including command and tools. */
export function serverOfferSourceIdentity(offer: ServerOffer): string {
  return offer.kind === "runs-program"
    ? JSON.stringify([
        "package",
        offer.package,
        offer.version,
        offer.command,
        [...offer.tools].sort(),
      ])
    : JSON.stringify(["url", offer.url, [...offer.tools].sort()]);
}

function decisionLabel(decision: ServerOfferDecision): string {
  switch (decision) {
    case "add":
      return "Propose adding";
    case "refuse":
      return "Do not add";
    default:
      return "Unanswered";
  }
}

function blockedReasonText(reason: BlockedServer["reason"]): string {
  switch (reason) {
    case "no-address":
      return "Blocked: no package or HTTPS address was provided, so this server cannot be offered safely.";
    case "name-in-use":
      return "Blocked: another server already uses this name with a different address, so it will not be replaced.";
    case "bad-address":
      return "Blocked: the supplied package or HTTPS address is not valid or is ambiguous.";
  }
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

function renderTools(tools: readonly string[]): ViewNode {
  if (tools.length === 0) {
    return el("p", {}, "Tools: No tools listed.");
  }
  return el(
    "div",
    {},
    el("p", {}, "Tools:"),
    el(
      "ul",
      {},
      ...tools.map((tool) => el("li", {}, el("code", {}, cleanText(tool)))),
    ),
  );
}

function renderOfferDetails(offer: ServerOffer): ViewNode[] {
  if (offer.kind === "runs-program") {
    const commandNodes: ViewNode =
      offer.command.length === 0
        ? el("dd", {}, "No command arguments supplied.")
        : el(
            "dd",
            {},
            el(
              "ol",
              {},
              ...offer.command.map((arg) =>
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
        el("dd", {}, cleanText(offer.server)),
        el("dt", {}, "Package"),
        el("dd", {}, el("code", {}, cleanText(offer.package))),
        el("dt", {}, "Version"),
        el("dd", {}, el("code", {}, cleanText(offer.version))),
        el("dt", {}, "Command arguments (shown as inert text, not executed)"),
        commandNodes,
      ),
      renderTools(offer.tools),
    ];
  }

  return [
    el("p", {}, el("strong", {}, "Contacts an HTTPS address")),
    el(
      "dl",
      {},
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(offer.server)),
      el("dt", {}, "HTTPS address (shown as inert text, not contacted)"),
      el("dd", {}, el("code", {}, cleanText(offer.url))),
      el("dt", {}, "Host"),
      el("dd", {}, el("code", {}, cleanText(offer.host))),
    ),
    renderTools(offer.tools),
  ];
}

function choiceForIndex(
  choices: readonly ServerOfferChoice[] | undefined,
  index: number,
  offer: ServerOffer,
): ServerOfferDecision {
  if (choices === undefined) return "unanswered";
  const match = choices.find(
    (entry) =>
      entry.index === index &&
      entry.server === offer.server &&
      entry.kind === offer.kind &&
      entry.source === serverOfferSourceIdentity(offer),
  );
  return match === undefined ? "unanswered" : match.decision;
}

function renderOfferFieldset(
  offer: ServerOffer,
  index: number,
  currentDecision: ServerOfferDecision,
  hasChoices: boolean,
): ViewNode {
  const fieldName = serverOfferFieldName(index);
  const addId = `${fieldName}-add`;
  const refuseId = `${fieldName}-refuse`;

  const addAttrs: Record<string, string | true> = {
    type: "radio",
    id: addId,
    name: fieldName,
    value: "add",
  };
  const refuseAttrs: Record<string, string | true> = {
    type: "radio",
    id: refuseId,
    name: fieldName,
    value: "refuse",
  };
  if (currentDecision === "add") {
    addAttrs.checked = true;
  } else if (currentDecision === "refuse") {
    refuseAttrs.checked = true;
  }

  const children: ViewNode[] = [
    el("legend", {}, `Offer ${index + 1}: ${cleanText(offer.server)}`),
    ...renderOfferDetails(offer),
  ];

  if (hasChoices) {
    children.push(
      el("p", {}, `Current proposed choice: ${decisionLabel(currentDecision)}`),
    );
  }

  children.push(
    el(
      "div",
      {},
      el("input", addAttrs),
      " ",
      el("label", { for: addId }, "Propose adding this server"),
    ),
    el(
      "div",
      {},
      el("input", refuseAttrs),
      " ",
      el("label", { for: refuseId }, "Do not add this server"),
    ),
  );

  return el("fieldset", {}, ...children);
}

function renderBlockedSection(blocked: readonly BlockedServer[]): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, "Blocked servers"),
    blocked.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...blocked.map((entry) =>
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

function renderPresentSection(present: readonly string[]): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, "Already present"),
    present.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...present.map((server) =>
            el(
              "li",
              {},
              el("strong", {}, cleanText(server)),
              ": already configured, so no new offer is needed.",
            ),
          ),
        ),
  );
}

/** Keep external Inspect buttons associated with the review form and its hidden fields. */
function choiceForm(...args: Parameters<typeof actionForm>): ViewNode {
  const form = actionForm(...args);
  return {
    ...form,
    attrs: { ...form.attrs, id: SERVER_OFFER_CHOICE_FORM_ID },
  };
}

/** Build a PickerView reviewing a ServerPlan without installing, contacting, or saving anything. */
export function serverOfferDetailsView(
  plan: ServerPlan,
  options?: ServerOfferDetailsOptions,
): PickerView {
  const hasChoices = options?.choices !== undefined;
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "This screen records a proposed choice only. Nothing is installed, started, contacted, granted permission, or saved here, no keys or credentials are collected, and no agent settings are changed.",
    ),
  ];

  if (typeof options?.notice === "string") {
    const cleanedNotice = cleanText(options.notice.trim());
    if (cleanedNotice.length > 0) {
      body.push(el("p", {}, cleanedNotice));
    }
  }

  const offerCount = plan.offers.length;
  if (offerCount === 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Missing servers"),
        el("p", {}, "No missing servers to offer."),
        actionForm(
          SERVER_OFFER_REVIEW_ACTION,
          options?.previewId === undefined
            ? {}
            : { previewId: options.previewId },
          el("button", { type: "submit" }, "Continue with remainder"),
        ),
      ),
    );
  } else {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Missing servers"),
        el(
          "p",
          {},
          "Each server has its own separate choice. Refusing one server leaves the other offers available.",
        ),
        choiceForm(
          SERVER_OFFER_REVIEW_ACTION,
          options?.previewId === undefined
            ? {}
            : { previewId: options.previewId },
          ...plan.offers.map((offer, index) =>
            renderOfferFieldset(
              offer,
              index,
              choiceForIndex(options?.choices, index, offer),
              hasChoices,
            ),
          ),
          el("button", { type: "submit" }, "Save proposed choices"),
        ),
      ),
    );
  }

  body.push(
    renderBlockedSection(plan.blocked),
    renderPresentSection(plan.present),
  );

  const announcement =
    offerCount === 0
      ? `No missing servers to offer; ${plan.blocked.length} blocked; ${plan.present.length} already present.`
      : `${offerCount} ${offerCount === 1 ? "missing server" : "missing servers"} to review; ${plan.blocked.length} blocked; ${plan.present.length} already present.`;

  return {
    title: "Review missing servers",
    body,
    announcement,
  };
}

/** Read proposed per-offer choices from form values without side effects or defaults to add. */
export function readServerOfferChoices(
  values: ActionValues,
  plan: ServerPlan,
): ServerOfferChoiceResult {
  const emptyChoices: ServerOfferChoice[] = plan.offers.map((offer, index) => ({
    index,
    server: offer.server,
    kind: offer.kind,
    source: serverOfferSourceIdentity(offer),
    decision: "unanswered",
  }));

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted action is not valid.";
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
  if (!action.ok || action.value !== SERVER_OFFER_REVIEW_ACTION) {
    const message = "The submitted action is not valid.";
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

  const choices: ServerOfferChoice[] = [];
  const invalidFields: string[] = [];

  for (let index = 0; index < plan.offers.length; index += 1) {
    const offer = plan.offers[index];
    const fieldName = serverOfferFieldName(index);
    const raw = singleValue(values, fieldName);

    if (!raw.ok) {
      invalidFields.push(fieldName);
      choices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: "unanswered",
      });
      continue;
    }

    if (raw.value === undefined) {
      choices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: "unanswered",
      });
      continue;
    }

    if (raw.value === "add" || raw.value === "refuse") {
      choices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: raw.value,
      });
      continue;
    }

    invalidFields.push(fieldName);
    choices.push({
      index,
      server: offer.server,
      kind: offer.kind,
      source: serverOfferSourceIdentity(offer),
      decision: "unanswered",
    });
  }

  if (invalidFields.length > 0) {
    const message =
      "One or more server choices were not valid. No invalid choice was treated as adding a server.";
    return {
      status: "invalid",
      proposedOnly: true,
      message,
      invalidFields,
      choices,
      view: serverOfferDetailsView(plan, { choices, notice: message }),
    };
  }

  const unansweredCount = choices.filter(
    (entry) => entry.decision === "unanswered",
  ).length;
  const refusedCount = choices.filter(
    (entry) => entry.decision === "refuse",
  ).length;

  const noticeParts = ["Proposed choices recorded for review only."];
  if (unansweredCount > 0) {
    noticeParts.push(
      `${unansweredCount} ${unansweredCount === 1 ? "offer" : "offers"} still unanswered.`,
    );
  }
  if (refusedCount > 0) {
    noticeParts.push("Other offers remain available after a refusal.");
  }

  return {
    status: "proposed",
    proposedOnly: true,
    choices,
    hasUnanswered: unansweredCount > 0,
    hasRefused: refusedCount > 0,
    view: serverOfferDetailsView(plan, {
      choices,
      notice: noticeParts.join(" "),
    }),
  };
}

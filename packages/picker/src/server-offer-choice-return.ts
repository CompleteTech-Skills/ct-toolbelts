/** In-memory navigation between missing-server offer choices and affected-tools inspection. */

import type { Belt } from "../../core/src/belt-reader.ts";
import {
  planServerOffers,
  type KnownServer,
  type ServerOffer,
  type ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  SERVER_OFFER_CHOICE_FORM_ID,
  SERVER_OFFER_REVIEW_ACTION,
  readServerOfferChoices,
  serverOfferDetailsView,
  serverOfferFieldName,
  serverOfferSourceIdentity,
  type ServerOfferChoice,
  type ServerOfferDecision,
} from "./server-offer-details.ts";
import {
  serverOfferRemainderPreview,
  type ServerOfferRemainderPreview,
} from "./server-offer-remainder-preview.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const SERVER_OFFER_INSPECT_ACTION = "inspect-server-offer-tools";
export const SERVER_OFFER_RETURN_ACTION = "return-to-server-offer-choice";
export { SERVER_OFFER_CHOICE_FORM_ID };

export type OfferReviewReason =
  | "new-offer"
  | "version-changed"
  | "destination-changed"
  | "tools-changed"
  | "definition-changed";

export type OfferProposalSnapshot = {
  readonly server: string;
  readonly kind: ServerOffer["kind"];
  readonly package?: string;
  readonly version?: string;
  readonly command?: readonly string[];
  readonly url?: string;
  readonly host?: string;
  readonly tools: readonly string[];
  readonly toolFingerprints: readonly string[];
  readonly decision: ServerOfferDecision;
};

export type NeedsReviewOffer = {
  readonly index: number;
  readonly server: string;
  readonly reason: OfferReviewReason;
  readonly previousDecision: ServerOfferDecision | null;
  readonly previousDestination: string | null;
  readonly currentDestination: string;
  readonly previousTools: readonly string[] | null;
  readonly currentTools: readonly string[];
};

export type RemovedOfferSnapshot = {
  readonly server: string;
  readonly destination: string;
  readonly tools: readonly string[];
  readonly previousDecision: ServerOfferDecision;
};

export type ServerOfferReturnState = {
  readonly snapshots: readonly OfferProposalSnapshot[];
  readonly inspectedOfferIndex: number | null;
  readonly inspectedServer: string | null;
};

export type ServerOfferChoiceReturnOptions = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
  readonly state?: ServerOfferReturnState;
  readonly notice?: string | null;
};

export type ServerOfferChoiceScreenResult = {
  readonly screen: "choice";
  readonly proposedOnly: true;
  readonly plan: ServerPlan;
  readonly choices: readonly ServerOfferChoice[];
  readonly state: ServerOfferReturnState;
  readonly carriedCount: number;
  readonly needsReview: readonly NeedsReviewOffer[];
  readonly removed: readonly RemovedOfferSnapshot[];
  readonly hasUnanswered: boolean;
  readonly hasRefused: boolean;
  readonly returnTarget: {
    readonly index: number;
    readonly server: string;
    readonly fieldName: string;
    readonly decision: ServerOfferDecision;
  } | null;
  readonly view: PickerView;
};

export type ServerOfferInspectOptions = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
  readonly values: ActionValues;
  readonly offerIndex: number;
  readonly state?: ServerOfferReturnState;
};

export type ServerOfferToolsInspectionResult =
  | {
      readonly screen: "inspect-tools";
      readonly status: "proposed";
      readonly proposedOnly: true;
      readonly inspectedIndex: number;
      readonly inspectedServer: string;
      readonly inspectedDecision: ServerOfferDecision;
      readonly inspectedTools: readonly string[];
      readonly returnLabel: string;
      readonly state: ServerOfferReturnState;
      readonly choices: readonly ServerOfferChoice[];
      readonly preview: ServerOfferRemainderPreview;
      readonly view: PickerView;
    }
  | {
      readonly screen: "inspect-tools";
      readonly status: "invalid";
      readonly proposedOnly: true;
      readonly message: string;
      readonly state: ServerOfferReturnState;
      readonly choices: readonly ServerOfferChoice[];
      readonly view: PickerView;
    };

export type ServerOfferReturnOptions = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
  readonly state: ServerOfferReturnState;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function decisionSummary(decision: ServerOfferDecision): string {
  switch (decision) {
    case "add":
      return "proposed: add";
    case "refuse":
      return "proposed: do not add";
    default:
      return "unanswered";
  }
}

function offerDestinationLabel(offer: ServerOffer): string {
  if (offer.kind === "contacts-address") return offer.url;
  const ecosystem = offer.command[0] === "docker" ? "oci" : "npm";
  return `${ecosystem}:${offer.package}@${offer.version}`;
}

function snapshotDestinationLabel(snapshot: OfferProposalSnapshot): string {
  if (snapshot.kind === "contacts-address") return snapshot.url ?? "";
  const ecosystem = snapshot.command?.[0] === "docker" ? "oci" : "npm";
  return `${ecosystem}:${snapshot.package ?? ""}@${snapshot.version ?? ""}`;
}

function offerDestinationKey(offer: ServerOffer): string {
  if (offer.kind === "contacts-address") {
    return JSON.stringify(["contacts-address", offer.url, offer.host]);
  }
  return JSON.stringify([
    "runs-program",
    offer.package,
    offer.version,
    offer.command,
  ]);
}

function snapshotDestinationKey(snapshot: OfferProposalSnapshot): string {
  if (snapshot.kind === "contacts-address") {
    return JSON.stringify([
      "contacts-address",
      snapshot.url ?? "",
      snapshot.host ?? "",
    ]);
  }
  return JSON.stringify([
    "runs-program",
    snapshot.package ?? "",
    snapshot.version ?? "",
    snapshot.command ?? [],
  ]);
}

function fingerprintsForOffer(belt: Belt, offer: ServerOffer): string[] {
  const normalizedOfferUrl =
    offer.kind === "contacts-address" ? offer.url : null;
  const source = belt.items.find(
    (item) =>
      item.kind === "tool" &&
      item.server === offer.server &&
      (offer.kind === "runs-program"
        ? item.package ===
          `${offer.command[0] === "docker" ? "oci" : "npm"}:${offer.package}@${offer.version}`
        : (() => {
            if (item.url === undefined) return false;
            try {
              return new URL(item.url).href === normalizedOfferUrl;
            } catch {
              return false;
            }
          })()),
  );
  if (source?.kind !== "tool") return offer.tools.map(() => "");
  return offer.tools.map(
    (name) =>
      source.tools.find((tool) => tool.name === name)?.fingerprint ?? "",
  );
}

function offerIdentityKey(offer: ServerOffer, belt: Belt): string {
  const fingerprints = fingerprintsForOffer(belt, offer);
  return JSON.stringify([
    offer.server,
    offerDestinationKey(offer),
    offer.tools.map((name, index) => [name, fingerprints[index]]),
  ]);
}

function snapshotIdentityKey(snapshot: OfferProposalSnapshot): string {
  return JSON.stringify([
    snapshot.server,
    snapshotDestinationKey(snapshot),
    snapshot.tools.map((name, index) => [
      name,
      snapshot.toolFingerprints[index] ?? "",
    ]),
  ]);
}

function snapshotFromOffer(
  offer: ServerOffer,
  decision: ServerOfferDecision,
  toolFingerprints: readonly string[],
): OfferProposalSnapshot {
  if (offer.kind === "runs-program") {
    return {
      server: offer.server,
      kind: offer.kind,
      package: offer.package,
      version: offer.version,
      command: [...offer.command],
      tools: [...offer.tools],
      toolFingerprints: [...toolFingerprints],
      decision,
    };
  }
  return {
    server: offer.server,
    kind: offer.kind,
    url: offer.url,
    host: offer.host,
    tools: [...offer.tools],
    toolFingerprints: [...toolFingerprints],
    decision,
  };
}

function emptyState(): ServerOfferReturnState {
  return {
    snapshots: [],
    inspectedOfferIndex: null,
    inspectedServer: null,
  };
}

function planForBelt(belt: Belt, known: readonly KnownServer[]): ServerPlan {
  const toolItems = belt.items.filter((item) => item.kind === "tool");
  return planServerOffers(toolItems, known);
}

function normalizeDecision(value: unknown): ServerOfferDecision {
  if (value === "add" || value === "refuse") return value;
  return "unanswered";
}

function classifyMismatch(
  previous: OfferProposalSnapshot,
  current: ServerOffer,
  belt: Belt,
): OfferReviewReason {
  if (
    previous.kind === "runs-program" &&
    current.kind === "runs-program" &&
    previous.package === current.package &&
    previous.version !== current.version
  ) {
    return "version-changed";
  }
  if (
    snapshotDestinationKey(previous) === offerDestinationKey(current) &&
    JSON.stringify(previous.tools) === JSON.stringify(current.tools)
  ) {
    const previousFingerprints = previous.toolFingerprints;
    const currentFingerprints = fingerprintsForOffer(belt, current);
    if (
      previousFingerprints.length !== previous.tools.length ||
      currentFingerprints.length !== current.tools.length ||
      previousFingerprints.some((fingerprint) => fingerprint.length === 0) ||
      currentFingerprints.some((fingerprint) => fingerprint.length === 0) ||
      JSON.stringify(previousFingerprints) !==
        JSON.stringify(currentFingerprints)
    ) {
      return "definition-changed";
    }
  }
  if (snapshotDestinationKey(previous) !== offerDestinationKey(current)) {
    return "destination-changed";
  }
  return "tools-changed";
}

function reasonLabel(reason: OfferReviewReason): string {
  switch (reason) {
    case "new-offer":
      return "New offer added since you left.";
    case "version-changed":
      return "Version changed; previous proposal cleared and needs another look.";
    case "destination-changed":
      return "Package, command, or address changed; previous proposal cleared and needs another look.";
    case "tools-changed":
      return "Affected tools changed; previous proposal cleared and needs another look.";
    case "definition-changed":
      return "Tool definition changed; previous proposal cleared and needs another look.";
  }
}

function inspectButtonLabel(offer: ServerOffer, index: number): string {
  return `Inspect affected tools for Offer ${index + 1}: ${cleanText(offer.server)}`;
}

function buildReturnLabel(
  offer: ServerOffer,
  index: number,
  decision: ServerOfferDecision,
): string {
  return `Return to Offer ${index + 1}: ${cleanText(offer.server)} (${decisionSummary(decision)})`;
}

function reconcileSnapshots(
  plan: ServerPlan,
  belt: Belt,
  state: ServerOfferReturnState | undefined,
): {
  choices: ServerOfferChoice[];
  carriedCount: number;
  needsReview: NeedsReviewOffer[];
  removed: RemovedOfferSnapshot[];
} {
  const saved = state?.snapshots ?? [];
  const unused = new Set<number>(saved.map((_, index) => index));
  const exactPools = new Map<string, number[]>();
  const serverPools = new Map<string, number[]>();

  for (let i = 0; i < saved.length; i += 1) {
    const entry = saved[i]!;
    const exactKey = snapshotIdentityKey(entry);
    const exactList = exactPools.get(exactKey) ?? [];
    exactList.push(i);
    exactPools.set(exactKey, exactList);

    const serverList = serverPools.get(entry.server) ?? [];
    serverList.push(i);
    serverPools.set(entry.server, serverList);
  }

  const matchedSnapshotByIndex = new Map<number, number>();
  const choices: ServerOfferChoice[] = [];
  let carriedCount = 0;

  // Pass 1: match unchanged offers by exact server, destination, and tools.
  for (let index = 0; index < plan.offers.length; index += 1) {
    const offer = plan.offers[index]!;
    const fingerprints = fingerprintsForOffer(belt, offer);
    const hasCompleteFingerprints = fingerprints.every(
      (fingerprint) => fingerprint.length > 0,
    );
    const pool = hasCompleteFingerprints
      ? exactPools.get(offerIdentityKey(offer, belt))
      : undefined;
    const matchIndex = pool?.find((candidate) => unused.has(candidate));
    if (matchIndex !== undefined) {
      unused.delete(matchIndex);
      matchedSnapshotByIndex.set(index, matchIndex);
      const snapshot = saved[matchIndex]!;
      carriedCount += 1;
      choices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: normalizeDecision(snapshot.decision),
      });
    } else {
      choices.push({
        index,
        server: offer.server,
        kind: offer.kind,
        source: serverOfferSourceIdentity(offer),
        decision: "unanswered",
      });
    }
  }

  // Pass 2: identify offers that changed or are new and need another look.
  const needsReview: NeedsReviewOffer[] = [];
  if (state !== undefined && saved.length > 0) {
    for (let index = 0; index < plan.offers.length; index += 1) {
      if (matchedSnapshotByIndex.has(index)) continue;
      const offer = plan.offers[index]!;
      const pool = serverPools.get(offer.server);
      const previousIndex = pool?.find((candidate) => unused.has(candidate));
      if (previousIndex !== undefined) {
        unused.delete(previousIndex);
        const previous = saved[previousIndex]!;
        needsReview.push({
          index,
          server: offer.server,
          reason: classifyMismatch(previous, offer, belt),
          previousDecision: normalizeDecision(previous.decision),
          previousDestination: snapshotDestinationLabel(previous),
          currentDestination: offerDestinationLabel(offer),
          previousTools: [...previous.tools],
          currentTools: [...offer.tools],
        });
      } else {
        needsReview.push({
          index,
          server: offer.server,
          reason: "new-offer",
          previousDecision: null,
          previousDestination: null,
          currentDestination: offerDestinationLabel(offer),
          previousTools: null,
          currentTools: [...offer.tools],
        });
      }
    }
  }

  // Remaining unused snapshots represent removed offers.
  const removed: RemovedOfferSnapshot[] = [];
  for (const snapshotIndex of unused) {
    const entry = saved[snapshotIndex]!;
    removed.push({
      server: entry.server,
      destination: snapshotDestinationLabel(entry),
      tools: [...entry.tools],
      previousDecision: normalizeDecision(entry.decision),
    });
  }

  return { choices, carriedCount, needsReview, removed };
}

function renderNeedsReviewSection(
  needsReview: readonly NeedsReviewOffer[],
  removed: readonly RemovedOfferSnapshot[],
): ViewNode | null {
  if (needsReview.length === 0 && removed.length === 0) return null;

  const items: ViewNode[] = [];
  for (const entry of needsReview) {
    const details: ViewNode[] = [
      el("strong", {}, `Offer ${entry.index + 1}: ${cleanText(entry.server)}`),
      ` — ${reasonLabel(entry.reason)}`,
    ];
    if (entry.previousDestination !== null) {
      details.push(
        el(
          "p",
          {},
          `Previous: `,
          el("code", {}, cleanText(entry.previousDestination)),
          ` (${decisionSummary(entry.previousDecision ?? "unanswered")}). Current: `,
          el("code", {}, cleanText(entry.currentDestination)),
          ".",
        ),
      );
    } else {
      details.push(
        el(
          "p",
          {},
          `Current: `,
          el("code", {}, cleanText(entry.currentDestination)),
          ".",
        ),
      );
    }
    items.push(el("li", {}, ...details));
  }

  for (const entry of removed) {
    items.push(
      el(
        "li",
        {},
        el("strong", {}, cleanText(entry.server)),
        ` — Removed from this plan (${decisionSummary(entry.previousDecision)} was not carried over). Destination was `,
        el("code", {}, cleanText(entry.destination)),
        ".",
      ),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, "Proposals that need another look"),
    el(
      "p",
      {},
      "Offers that changed or were removed do not keep earlier proposals. Every changed offer starts unanswered.",
    ),
    el("ul", {}, ...items),
  );
}

function renderInspectControls(plan: ServerPlan): ViewNode | null {
  if (plan.offers.length === 0) return null;
  return el(
    "section",
    {},
    el("h2", {}, "Inspect affected tools"),
    el(
      "p",
      {},
      "Leave this review temporarily to inspect which tools an offer affects. Returning restores unchanged proposals only and never turns an unanswered choice into consent.",
    ),
    el(
      "ul",
      {},
      ...plan.offers.map((offer, index) => {
        const label = inspectButtonLabel(offer, index);
        return el(
          "li",
          {},
          el(
            "button",
            {
              type: "submit",
              id: `${serverOfferFieldName(index)}-inspect`,
              form: SERVER_OFFER_CHOICE_FORM_ID,
              name: "offerIndex",
              value: String(index),
              "aria-label": label,
            },
            label,
          ),
        );
      }),
    ),
  );
}

function renderNotice(
  needsReview: readonly NeedsReviewOffer[],
  removed: readonly RemovedOfferSnapshot[],
  customNotice: string | null | undefined,
): string | null {
  const parts: string[] = [];
  if (typeof customNotice === "string" && customNotice.trim().length > 0) {
    parts.push(cleanText(customNotice.trim()));
  }
  if (needsReview.length > 0) {
    parts.push(
      `${needsReview.length} ${needsReview.length === 1 ? "proposal needs" : "proposals need"} another look because the offer changed.`,
    );
  }
  if (removed.length > 0) {
    parts.push(
      `${removed.length} previously reviewed ${removed.length === 1 ? "server was" : "servers were"} removed from this plan.`,
    );
  }
  return parts.length === 0 ? null : parts.join(" ");
}

/** Snapshot parsed proposed choices in memory without installing, contacting, or saving anything. */
export function captureServerOfferReturnState(
  plan: ServerPlan,
  choices: readonly ServerOfferChoice[],
  belt: Belt,
  inspectedOfferIndex: number | null = null,
): ServerOfferReturnState {
  const snapshots: OfferProposalSnapshot[] = plan.offers.map((offer, index) => {
    const match = choices.find(
      (entry) =>
        entry.index === index &&
        entry.server === offer.server &&
        entry.kind === offer.kind &&
        entry.source === serverOfferSourceIdentity(offer),
    );
    return snapshotFromOffer(
      offer,
      match === undefined ? "unanswered" : normalizeDecision(match.decision),
      fingerprintsForOffer(belt, offer),
    );
  });

  const validIndex =
    inspectedOfferIndex !== null &&
    Number.isInteger(inspectedOfferIndex) &&
    inspectedOfferIndex >= 0 &&
    inspectedOfferIndex < plan.offers.length
      ? inspectedOfferIndex
      : null;

  return {
    snapshots,
    inspectedOfferIndex: validIndex,
    inspectedServer:
      validIndex === null ? null : plan.offers[validIndex]!.server,
  };
}

/** Render the missing-server choice screen with inspect controls and reconciled proposals. */
export function openServerOfferChoiceScreen(
  options: ServerOfferChoiceReturnOptions,
): ServerOfferChoiceScreenResult {
  const plan = planForBelt(options.belt, options.known);
  const { choices, carriedCount, needsReview, removed } = reconcileSnapshots(
    plan,
    options.belt,
    options.state,
  );
  const hasChoices = options.state !== undefined;
  const notice = renderNotice(needsReview, removed, options.notice);
  const baseView = serverOfferDetailsView(plan, {
    choices: hasChoices ? choices : undefined,
    notice,
  });

  const extraNodes: ViewNode[] = [];
  const reviewSection = renderNeedsReviewSection(needsReview, removed);
  if (reviewSection !== null) {
    extraNodes.push(reviewSection);
  }
  const inspectControls = renderInspectControls(plan);
  if (inspectControls !== null) {
    extraNodes.push(inspectControls);
  }

  let returnTarget: ServerOfferChoiceScreenResult["returnTarget"] = null;
  if (options.state?.inspectedServer != null) {
    const matchIndex = plan.offers.findIndex(
      (offer) => offer.server === options.state!.inspectedServer,
    );
    if (matchIndex !== -1) {
      const offer = plan.offers[matchIndex]!;
      returnTarget = {
        index: matchIndex,
        server: offer.server,
        fieldName: serverOfferFieldName(matchIndex),
        decision: choices[matchIndex]!.decision,
      };
    }
  }

  const nextState = captureServerOfferReturnState(
    plan,
    choices,
    options.belt,
    returnTarget?.index ?? null,
  );

  const hasUnanswered = choices.some(
    (entry) => entry.decision === "unanswered",
  );
  const hasRefused = choices.some((entry) => entry.decision === "refuse");

  const announcementParts: string[] = [];
  if (baseView.announcement !== null) {
    announcementParts.push(baseView.announcement);
  }
  if (needsReview.length > 0) {
    announcementParts.push(
      `${needsReview.length} ${needsReview.length === 1 ? "proposal needs" : "proposals need"} another look.`,
    );
  }
  if (removed.length > 0) {
    announcementParts.push(
      `${removed.length} ${removed.length === 1 ? "server was" : "servers were"} removed.`,
    );
  }
  if (returnTarget !== null) {
    announcementParts.push(
      `Returned to Offer ${returnTarget.index + 1}: ${cleanText(returnTarget.server)} (${decisionSummary(returnTarget.decision)}).`,
    );
  }

  return {
    screen: "choice",
    proposedOnly: true,
    plan,
    choices,
    state: nextState,
    carriedCount,
    needsReview,
    removed,
    hasUnanswered,
    hasRefused,
    returnTarget,
    view: {
      title: baseView.title,
      body: [...baseView.body, ...extraNodes],
      announcement: announcementParts.join(" "),
    },
  };
}

function normalizeActionForPreview(values: ActionValues):
  | {
      ok: true;
      normalized: ActionValues;
    }
  | {
      ok: false;
    } {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return { ok: false };
  }
  if (
    values.action === undefined &&
    Array.isArray(values.offerIndex) &&
    values.offerIndex.length === 1
  ) {
    return {
      ok: true,
      normalized: {
        ...values,
        action: [SERVER_OFFER_REVIEW_ACTION],
      },
    };
  }
  const rawAction = values.action;
  if (!Array.isArray(rawAction) || rawAction.length !== 1) {
    return { ok: false };
  }
  if (
    rawAction[0] !== SERVER_OFFER_INSPECT_ACTION &&
    rawAction[0] !== SERVER_OFFER_REVIEW_ACTION
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    normalized: {
      ...values,
      action: [SERVER_OFFER_REVIEW_ACTION],
    },
  };
}

/** Leave the missing-server proposal temporarily to inspect its affected tools via remainder preview. */
export function inspectServerOfferTools(
  options: ServerOfferInspectOptions,
): ServerOfferToolsInspectionResult {
  const plan = planForBelt(options.belt, options.known);
  const currentState = options.state ?? emptyState();
  const normalizedAction = normalizeActionForPreview(options.values);

  if (!normalizedAction.ok) {
    const message = "The submitted action is not valid.";
    const reconciled = reconcileSnapshots(plan, options.belt, currentState);
    return {
      screen: "inspect-tools",
      status: "invalid",
      proposedOnly: true,
      message,
      state: currentState,
      choices: reconciled.choices,
      view: serverOfferDetailsView(plan, {
        choices: reconciled.choices,
        notice: message,
      }),
    };
  }

  if (
    !Number.isInteger(options.offerIndex) ||
    options.offerIndex < 0 ||
    options.offerIndex >= plan.offers.length
  ) {
    const message = "The selected server offer does not exist in this plan.";
    const reconciled = reconcileSnapshots(plan, options.belt, currentState);
    return {
      screen: "inspect-tools",
      status: "invalid",
      proposedOnly: true,
      message,
      state: currentState,
      choices: reconciled.choices,
      view: serverOfferDetailsView(plan, {
        choices: reconciled.choices,
        notice: message,
      }),
    };
  }

  const reconciledChoices = reconcileSnapshots(
    plan,
    options.belt,
    currentState,
  );
  const submittedChoices = Object.keys(normalizedAction.normalized).some(
    (key) => key.startsWith("offer-"),
  )
    ? readServerOfferChoices(normalizedAction.normalized, plan)
    : {
        status: "proposed" as const,
        proposedOnly: true as const,
        choices: reconciledChoices.choices,
        hasUnanswered: reconciledChoices.choices.some(
          (entry) => entry.decision === "unanswered",
        ),
        hasRefused: reconciledChoices.choices.some(
          (entry) => entry.decision === "refuse",
        ),
        view: serverOfferDetailsView(plan, {
          choices: reconciledChoices.choices,
        }),
      };
  const choiceResult = submittedChoices;
  if (choiceResult.status === "invalid") {
    const nextState = captureServerOfferReturnState(
      plan,
      choiceResult.choices,
      options.belt,
      options.offerIndex,
    );
    return {
      screen: "inspect-tools",
      status: "invalid",
      proposedOnly: true,
      message: choiceResult.message,
      state: nextState,
      choices: choiceResult.choices,
      view: choiceResult.view,
    };
  }

  const previewValues = Object.keys(normalizedAction.normalized).some((key) =>
    key.startsWith("offer-"),
  )
    ? normalizedAction.normalized
    : {
        ...normalizedAction.normalized,
        ...Object.fromEntries(
          reconciledChoices.choices
            .filter((entry) => entry.decision !== "unanswered")
            .map((entry) => [
              serverOfferFieldName(entry.index),
              [entry.decision],
            ]),
        ),
      };
  const previewResult = serverOfferRemainderPreview({
    belt: options.belt,
    known: options.known,
    values: previewValues,
  });

  if (previewResult.status === "invalid") {
    const nextState = captureServerOfferReturnState(
      plan,
      previewResult.choices,
      options.belt,
      options.offerIndex,
    );
    return {
      screen: "inspect-tools",
      status: "invalid",
      proposedOnly: true,
      message: previewResult.message,
      state: nextState,
      choices: previewResult.choices,
      view: previewResult.view,
    };
  }

  const offer = plan.offers[options.offerIndex]!;
  const choice = choiceResult.choices[options.offerIndex]!;
  const returnLabel = buildReturnLabel(
    offer,
    options.offerIndex,
    choice.decision,
  );
  const nextState = captureServerOfferReturnState(
    plan,
    choiceResult.choices,
    options.belt,
    options.offerIndex,
  );

  const affectedToolsSection = el(
    "section",
    {},
    el(
      "h2",
      {},
      `Affected tools for Offer ${options.offerIndex + 1}: ${cleanText(offer.server)}`,
    ),
    el(
      "p",
      {},
      `Destination: `,
      el("code", {}, cleanText(offerDestinationLabel(offer))),
      `. Current status: ${decisionSummary(choice.decision)}. Leaving to inspect this preview does not grant consent.`,
    ),
    offer.tools.length === 0
      ? el("p", {}, "No tools listed for this offer.")
      : el(
          "ul",
          {},
          ...offer.tools.map((tool) =>
            el("li", {}, el("code", {}, cleanText(tool))),
          ),
        ),
    actionForm(
      SERVER_OFFER_RETURN_ACTION,
      {
        returnTo: serverOfferFieldName(options.offerIndex),
        offerIndex: String(options.offerIndex),
      },
      el(
        "button",
        {
          type: "submit",
          id: `${serverOfferFieldName(options.offerIndex)}-return`,
          "aria-label": returnLabel,
        },
        returnLabel,
      ),
    ),
  );

  return {
    screen: "inspect-tools",
    status: "proposed",
    proposedOnly: true,
    inspectedIndex: options.offerIndex,
    inspectedServer: offer.server,
    inspectedDecision: choice.decision,
    inspectedTools: [...offer.tools],
    returnLabel,
    state: nextState,
    choices: choiceResult.choices,
    preview: previewResult,
    view: {
      title: `Inspect tools for ${cleanText(offer.server)}`,
      body: [affectedToolsSection, ...previewResult.view.body],
      announcement: `${offer.tools.length} affected ${offer.tools.length === 1 ? "tool" : "tools"} for ${cleanText(offer.server)} (${decisionSummary(choice.decision)}). Use ${returnLabel} to go back.`,
    },
  };
}

/** Return to the missing-server choice screen, carrying proposed choices only for unchanged offers. */
export function returnToServerOfferChoices(
  options: ServerOfferReturnOptions,
): ServerOfferChoiceScreenResult {
  return openServerOfferChoiceScreen({
    belt: options.belt,
    known: options.known,
    state: options.state,
    notice:
      "Returned to missing-server review. Proposals are carried only for unchanged offers; unanswered offers stay unanswered.",
  });
}

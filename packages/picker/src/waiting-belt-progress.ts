/** Read-only progress for the download and load requests of one belt revision. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type WaitingBeltRequestKey = {
  beltName: string;
  revision: string;
  itemId: string;
  version: string;
  kind: WaitingRequest["kind"];
  operation: WaitingRequest["operation"];
  requestId: string;
};

export type WaitingBeltProgressStep = {
  kind: WaitingRequest["kind"];
  operation: WaitingRequest["operation"];
  requestId: string;
  status: "approved" | "refused" | "unanswered";
  elapsedMs: number | null;
};

export type WaitingBeltProgressItem = {
  itemId: string;
  version: string;
  steps: readonly WaitingBeltProgressStep[];
  outstanding: number;
  refused: number;
  unanswered: number;
};

export type WaitingBeltProgress = {
  beltName: string;
  revision: string;
  items: readonly WaitingBeltProgressItem[];
  totals: Readonly<{
    outstanding: number;
    refused: number;
    unanswered: number;
  }>;
};

function time(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function keyOf(
  key: Pick<
    WaitingBeltRequestKey,
    "requestId" | "itemId" | "version" | "kind" | "operation"
  >,
): string {
  return JSON.stringify([
    key.requestId,
    key.itemId,
    key.version,
    key.kind,
    key.operation,
  ]);
}

// JavaScript regexes lack Bidi_Class. Cover the Unicode ranges reserved for
// right-to-left scripts, including presentation forms and supplementary blocks.
const rtlText =
  /[\u0590-\u08ff\u200f\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

// The queue compares identifiers exactly. Use ASCII escapes if normalization
// or bidirectional layout could hide a difference in the original code points.
function displayIdentifier(value: string): string {
  const toEscape =
    rtlText.test(value) || value !== value.normalize("NFC")
      ? /[\\\p{White_Space}\p{Cc}\P{ASCII}]/gu
      : /[\\\p{White_Space}\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu;
  return value.replace(toEscape, (character) =>
    character === "\\"
      ? "\\\\"
      : `\\u{${character.codePointAt(0)!.toString(16)}}`,
  );
}

/** Summarize supplied keys for exactly one belt revision without changing queue state. */
export function summarizeWaitingBeltProgress(input: {
  beltName: string;
  revision: string;
  keys: readonly WaitingBeltRequestKey[];
  requests: readonly WaitingRequest[];
  referenceAt?: string;
}): WaitingBeltProgress {
  const reference = time(input.referenceAt);
  const unique = new Map<string, WaitingBeltRequestKey>();
  for (const key of input.keys) {
    if (key.beltName !== input.beltName || key.revision !== input.revision)
      continue;
    const identity = keyOf(key);
    if (!unique.has(identity)) unique.set(identity, key);
  }

  const byKey = new Map<string, WaitingRequest[]>();
  for (const request of input.requests) {
    const identity = keyOf({ ...request, requestId: request.id });
    const matches = byKey.get(identity) ?? [];
    matches.push(request);
    byKey.set(identity, matches);
  }

  const grouped = new Map<string, WaitingBeltProgressStep[]>();
  for (const key of unique.values()) {
    const matches = byKey.get(keyOf(key)) ?? [];
    matches.sort(
      (a, b) =>
        (time(b.askedAt) ?? Number.NEGATIVE_INFINITY) -
          (time(a.askedAt) ?? Number.NEGATIVE_INFINITY) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    const request = matches[0];
    const status =
      request === undefined || request.status === "waiting"
        ? "unanswered"
        : request.status;
    const asked = request === undefined ? null : time(request.askedAt);
    const elapsedMs =
      request?.status === "waiting" &&
      reference !== null &&
      asked !== null &&
      asked <= reference
        ? reference - asked
        : null;
    const itemIdentity = JSON.stringify([key.itemId, key.version]);
    const steps = grouped.get(itemIdentity) ?? [];
    steps.push({
      kind: key.kind,
      operation: key.operation,
      requestId: key.requestId,
      status,
      elapsedMs,
    });
    grouped.set(itemIdentity, steps);
  }

  const items: WaitingBeltProgressItem[] = [];
  for (const identity of grouped.keys()) {
    const [itemId, version] = JSON.parse(identity) as [string, string];
    const steps = grouped.get(identity)!;
    const refused = steps.filter((step) => step.status === "refused").length;
    const unanswered = steps.filter(
      (step) => step.status === "unanswered",
    ).length;
    items.push({
      itemId,
      version,
      steps: Object.freeze(steps.map((step) => Object.freeze(step))),
      outstanding: refused + unanswered,
      refused,
      unanswered,
    });
  }
  const frozenItems = Object.freeze(items.map((item) => Object.freeze(item)));
  const refused = items.reduce((total, item) => total + item.refused, 0);
  const unanswered = items.reduce((total, item) => total + item.unanswered, 0);
  return Object.freeze({
    beltName: input.beltName,
    revision: input.revision,
    items: frozenItems,
    totals: Object.freeze({
      outstanding: refused + unanswered,
      refused,
      unanswered,
    }),
  });
}

const kindLabels: Record<WaitingRequest["kind"], string> = {
  approval: "Approval",
  score: "Score warning",
  flagged: "Flagged item",
};

function stepView(step: WaitingBeltProgressStep): ViewNode {
  const operation = step.operation === "download" ? "Download" : "Load";
  const state =
    step.status === "approved"
      ? "approved"
      : step.status === "refused"
        ? "refused"
        : "unanswered";
  const duration =
    step.elapsedMs === null ? "" : ` · waiting ${step.elapsedMs} ms`;
  return el(
    "li",
    {},
    `${operation} · ${kindLabels[step.kind]} · Request ${displayIdentifier(step.requestId)} — ${state}${duration}`,
  );
}

/** Render progress as plain read-only text; no request actions are attached. */
export function waitingBeltProgressView(
  progress: WaitingBeltProgress,
): PickerView {
  const beltName = displayIdentifier(progress.beltName);
  const revision = displayIdentifier(progress.revision);
  const body: ViewNode[] = [
    el("h2", {}, `Pending progress for ${beltName}`),
    el("p", {}, `Revision ${revision}.`),
    el(
      "p",
      {},
      `${progress.totals.outstanding} outstanding steps: ${progress.totals.refused} refused and ${progress.totals.unanswered} unanswered.`,
    ),
    el("p", {}, "Elapsed time does not imply consent."),
  ];
  if (progress.items.length === 0) {
    body.push(el("p", {}, "No pending request steps for this belt revision."));
  } else {
    for (const item of progress.items) {
      body.push(
        el(
          "section",
          {},
          el(
            "h3",
            {},
            `${displayIdentifier(item.itemId)} · ${displayIdentifier(item.version)}`,
          ),
          el("ul", {}, ...item.steps.map(stepView)),
        ),
      );
    }
  }
  return {
    title: "Pending belt progress",
    body,
    announcement: `${progress.totals.outstanding} outstanding steps for ${beltName} revision ${revision}.`,
  };
}

/**
 * Offline review step for pending source list entries. Composes the existing
 * informational source change view with native picker controls and translates a
 * deliberate selection into a proposed next SourceState using acceptSource on
 * supplied fixture data only. Never enables services, persists settings,
 * contacts sites, or modifies connector policies.
 */

import { createHash } from "node:crypto";
import {
  acceptSource,
  type SourceEntry,
  type SourceState,
} from "../../connectors/src/source-list.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  sourceChangeView,
  type SourceChangeViewInput,
} from "./source-change-view.ts";

export const ACCEPT_SOURCE_ACTION = "accept-source";
export const LEAVE_SOURCE_PENDING_ACTION = "leave-pending";
export const CANCEL_SOURCE_REVIEW_ACTION = "cancel-source-review";

export type SourceReviewChangeKind = "new-source" | "address-changed";

export type SourceReviewRejectionReason =
  | "invalid-action"
  | "invalid-selection"
  | "revision-changed"
  | "source-removed"
  | "entry-changed";

export type SourceReviewOptions = {
  /** Only IDs the user explicitly opted into after registration is explained. */
  optIns?: ReadonlySet<string>;
};

export type SourceReviewActionResult =
  | {
      status: "accepted";
      sourceId: string;
      revision: number;
      changeKind: SourceReviewChangeKind;
      nextState: SourceState;
      message: string;
    }
  | {
      status: "left-pending";
      sourceId: string;
      revision: number;
      changeKind: SourceReviewChangeKind;
      nextState: null;
      message: string;
    }
  | {
      status: "cancelled";
      nextState: null;
      message: string;
    }
  | {
      status: "rejected";
      reason: SourceReviewRejectionReason;
      nextState: null;
      message: string;
    };

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/;

/** Compute a deterministic SHA-256 digest covering every field of a SourceEntry. */
export function sourceEntryDigest(entry: SourceEntry): string {
  const canonical = JSON.stringify([
    entry.id,
    entry.name,
    entry.connector,
    entry.baseUrl,
    entry.enabled,
    entry.saveResults,
    entry.dailyLimit ?? null,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

function singleValue(values: ActionValues, key: string): string | undefined {
  const list = Object.hasOwn(values, key) ? values[key] : undefined;
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return typeof list[0] === "string" ? list[0] : undefined;
}

function parseRevision(raw: string): number | undefined {
  if (!INTEGER_PATTERN.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function enabledLabel(entry: SourceEntry): string {
  if (!entry.enabled) return "Disabled";
  if (entry.connector === "lobehub") {
    return "Disabled by default (separate opt-in required)";
  }
  return "Enabled";
}

function renderPendingReviewControl(
  entry: SourceEntry,
  active: SourceEntry | undefined,
  revision: number,
): ViewNode {
  const changeKind: SourceReviewChangeKind =
    active === undefined ? "new-source" : "address-changed";
  const digest = sourceEntryDigest(entry);
  const hidden = {
    sourceId: entry.id,
    revision: String(revision),
    changeKind,
    entryDigest: digest,
  };

  const legendText =
    changeKind === "new-source"
      ? `New site: ${entry.name} (${entry.id}) — revision ${revision}`
      : `Changed address: ${entry.name} (${entry.id}) — revision ${revision}`;

  const acceptLabel =
    changeKind === "new-source"
      ? `Accept new source ${entry.name} (${entry.id}) at revision ${revision}`
      : `Accept changed address for ${entry.name} (${entry.id}) at revision ${revision}`;

  const details: ViewNode[] = [
    el("dt", {}, "Change type"),
    el(
      "dd",
      {},
      changeKind === "new-source"
        ? "New site (not currently active)"
        : active !== undefined && active.connector !== entry.connector
          ? "Changed address or connector (replaces active entry)"
          : "Changed address (replaces active entry)",
    ),
  ];
  if (active !== undefined) {
    details.push(
      el("dt", {}, "Current active address"),
      el("dd", {}, el("code", {}, active.baseUrl)),
    );
  }
  details.push(
    el("dt", {}, "Proposed address"),
    el("dd", {}, el("code", {}, entry.baseUrl)),
    el("dt", {}, "Connector"),
    el("dd", {}, el("code", {}, entry.connector)),
    el("dt", {}, "Status when accepted"),
    el("dd", {}, enabledLabel(entry)),
    el("dt", {}, "Save results"),
    el("dd", {}, entry.saveResults ? "Yes" : "No"),
  );
  if (entry.dailyLimit !== undefined) {
    details.push(
      el("dt", {}, "Daily limit"),
      el("dd", {}, String(entry.dailyLimit)),
    );
  }

  return el(
    "fieldset",
    {},
    el("legend", {}, legendText),
    el("dl", {}, ...details),
    actionForm(
      ACCEPT_SOURCE_ACTION,
      hidden,
      el("button", { type: "submit" }, acceptLabel),
    ),
    actionForm(
      LEAVE_SOURCE_PENDING_ACTION,
      hidden,
      el("button", { type: "submit" }, `Leave ${entry.name} pending`),
    ),
  );
}

/**
 * Compose the informational source change view with native offline review
 * controls for each pending entry in state.waiting.
 */
export function sourceReviewView(input: SourceChangeViewInput): PickerView {
  const baseView = sourceChangeView(input);
  const { state } = input;
  if (state.waiting.length === 0) {
    return baseView;
  }

  const activeById = new Map<string, SourceEntry>(
    state.list.sources.map((source) => [source.id, source]),
  );
  const revision = state.list.revision;

  const controlsSection = el(
    "section",
    { "aria-label": "Review pending sources" },
    el("h2", {}, "Review pending sources"),
    el(
      "p",
      {},
      `Revision ${revision}: choose whether to accept a pending source or leave it pending. Nothing is saved or enabled outside the returned state.`,
    ),
    ...state.waiting.map((entry) =>
      renderPendingReviewControl(entry, activeById.get(entry.id), revision),
    ),
    actionForm(
      CANCEL_SOURCE_REVIEW_ACTION,
      { revision: String(revision) },
      el("button", { type: "submit" }, "Cancel review"),
    ),
  );

  return {
    title: baseView.title,
    body: [...baseView.body, controlsSection],
    announcement: baseView.announcement,
  };
}

/**
 * Validate a submitted review action against the current SourceState fixture.
 * Rechecks revision, pending entry presence, change kind, and entry digest
 * before calling acceptSource on a clone of currentState.
 */
export function resolveSourceReviewAction(
  values: ActionValues,
  currentState: SourceState,
  options?: SourceReviewOptions,
): SourceReviewActionResult {
  const action = singleValue(values, "action");
  if (
    action !== ACCEPT_SOURCE_ACTION &&
    action !== LEAVE_SOURCE_PENDING_ACTION &&
    action !== CANCEL_SOURCE_REVIEW_ACTION
  ) {
    return {
      status: "rejected",
      reason: "invalid-action",
      nextState: null,
      message: "Unsupported or missing source review action.",
    };
  }

  if (action === CANCEL_SOURCE_REVIEW_ACTION) {
    return {
      status: "cancelled",
      nextState: null,
      message: "Source review cancelled. All pending entries remain unchanged.",
    };
  }

  const sourceId = singleValue(values, "sourceId");
  const rawRevision = singleValue(values, "revision");
  const changeKind = singleValue(values, "changeKind");
  const entryDigest = singleValue(values, "entryDigest");

  const revision =
    rawRevision === undefined ? undefined : parseRevision(rawRevision);
  if (
    sourceId === undefined ||
    sourceId.length === 0 ||
    revision === undefined ||
    (changeKind !== "new-source" && changeKind !== "address-changed") ||
    entryDigest === undefined ||
    !DIGEST_PATTERN.test(entryDigest)
  ) {
    return {
      status: "rejected",
      reason: "invalid-selection",
      nextState: null,
      message: "The submitted source selection is missing or invalid.",
    };
  }

  if (revision !== currentState.list.revision) {
    return {
      status: "rejected",
      reason: "revision-changed",
      nextState: null,
      message:
        "The source list revision changed since this view was displayed. Review the updated list before choosing again.",
    };
  }

  const matches = currentState.waiting.filter((entry) => entry.id === sourceId);
  if (matches.length === 0) {
    return {
      status: "rejected",
      reason: "source-removed",
      nextState: null,
      message:
        "That pending source is no longer waiting for review. No change was made.",
    };
  }
  if (matches.length > 1) {
    return {
      status: "rejected",
      reason: "entry-changed",
      nextState: null,
      message:
        "Multiple pending entries share that source ID. Review the source list before choosing again.",
    };
  }

  const entry = matches[0];
  const currentChangeKind: SourceReviewChangeKind =
    currentState.list.sources.some((source) => source.id === sourceId)
      ? "address-changed"
      : "new-source";
  if (
    currentChangeKind !== changeKind ||
    sourceEntryDigest(entry) !== entryDigest
  ) {
    return {
      status: "rejected",
      reason: "entry-changed",
      nextState: null,
      message:
        "The pending source changed since this view was displayed. Review the updated entry before choosing again.",
    };
  }

  if (action === LEAVE_SOURCE_PENDING_ACTION) {
    return {
      status: "left-pending",
      sourceId,
      revision,
      changeKind,
      nextState: null,
      message: `${entry.name} (${entry.id}) was left pending.`,
    };
  }

  const nextState = acceptSource(
    structuredClone(currentState),
    sourceId,
    options?.optIns,
  );
  return {
    status: "accepted",
    sourceId,
    revision,
    changeKind,
    nextState,
    message:
      changeKind === "new-source"
        ? `Proposed accepting new source ${entry.name} (${entry.id}) at revision ${revision}.`
        : `Proposed accepting changed address for ${entry.name} (${entry.id}) at revision ${revision}.`,
  };
}

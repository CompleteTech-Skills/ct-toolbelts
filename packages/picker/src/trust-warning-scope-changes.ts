/** Read-only picker explanation when moving a selection between skill, provider, and source trust. */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import {
  trustWarning,
  type TrustLevel,
  type TrustWarning,
} from "../../core/src/trust-levels.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type TrustScopeSelectionTarget = {
  readonly selectionId: string;
  readonly scope: TrustLevel;
  readonly targetId: string;
  readonly label: string;
  readonly available: boolean;
  readonly unavailableReason?: string | null;
  readonly skill?: {
    readonly skillId: string;
    readonly skillName: string;
    readonly repo: string;
    readonly path: string;
  };
  readonly publisher?:
    | {
        readonly status: "official";
        readonly providerId: string;
        readonly name: string;
      }
    | {
        readonly status: "unofficial" | "unknown";
        readonly name?: string;
      };
  readonly source?: {
    readonly sourceId: string;
    readonly name: string;
  };
};

export type TrustWarningScopeExplanation = {
  readonly selectionId: string;
  readonly scope: TrustLevel;
  readonly targetId: string;
  readonly label: string;
  readonly scopeIdentity: string;
  readonly targetKey: string;
  readonly warning: TrustWarning;
  readonly warningSummary: string;
  readonly sourceCoverageNote: string | null;
  readonly previousScopeIdentity: string | null;
  readonly previousWarning: TrustWarning | null;
  readonly retiredWarning: TrustWarning | null;
  readonly retiredWarningMessage: string | null;
  readonly labelsMatch: boolean;
  readonly scanPaused: boolean;
  readonly pausedReasons: readonly string[];
  readonly readOnly: true;
  readonly modifiesTrust: false;
  readonly grantsAccess: false;
};

export type TrustWarningScopeChangeState = {
  readonly target: TrustScopeSelectionTarget | null;
  readonly explanation: TrustWarningScopeExplanation | null;
};

export type TrustWarningScopeChangeOptions = {
  readonly decisions?: readonly ApprovalDecision[];
};

export type TrustWarningScopeChangeResult = {
  readonly status: "explained" | "cleared";
  readonly state: TrustWarningScopeChangeState;
  readonly explanation: TrustWarningScopeExplanation | null;
  readonly previousExplanationCleared: boolean;
  readonly unavailableReason: string | null;
  readonly scanPaused: boolean;
  readonly pausedReasons: readonly string[];
  readonly readOnly: true;
  readonly modifiesTrust: false;
  readonly grantsAccess: false;
  readonly announcement: string;
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function normalizeLabel(value: string): string {
  return cleanText(value).trim().replace(/\s+/g, " ").toLowerCase();
}

function assertNonBlank(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(
      `Trust scope target ${field} must be a non-empty string`,
    );
  }
}

function assertScope(scope: unknown): asserts scope is TrustLevel {
  if (scope !== "skill" && scope !== "provider" && scope !== "source") {
    throw new TypeError(`Unknown trust scope: ${String(scope)}`);
  }
}

function validateTarget(target: TrustScopeSelectionTarget): void {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Trust scope target must be an object");
  }
  assertNonBlank(target.selectionId, "selectionId");
  assertScope(target.scope);
  assertNonBlank(target.targetId, "targetId");
  assertNonBlank(target.label, "label");
  if (typeof target.available !== "boolean") {
    throw new TypeError("Trust scope target available flag must be a boolean");
  }
  if (target.skill !== undefined) {
    assertNonBlank(target.skill.skillId, "skill.skillId");
    assertNonBlank(target.skill.skillName, "skill.skillName");
    assertNonBlank(target.skill.repo, "skill.repo");
    assertNonBlank(target.skill.path, "skill.path");
  }
  if (target.publisher !== undefined) {
    if (
      target.publisher.status !== "official" &&
      target.publisher.status !== "unofficial" &&
      target.publisher.status !== "unknown"
    ) {
      throw new TypeError("Trust scope target publisher status is invalid");
    }
    if (target.publisher.status === "official") {
      assertNonBlank(target.publisher.providerId, "publisher.providerId");
      assertNonBlank(target.publisher.name, "publisher.name");
    }
  }
  if (target.source !== undefined) {
    assertNonBlank(target.source.sourceId, "source.sourceId");
    assertNonBlank(target.source.name, "source.name");
  }
}

function collectPausedReasons(
  decisions: readonly ApprovalDecision[] | undefined,
): readonly string[] {
  if (decisions === undefined) return Object.freeze([]);
  if (!Array.isArray(decisions)) {
    throw new TypeError("Supplied decisions must be an array");
  }
  const reasons: string[] = [];
  for (const decision of decisions) {
    if (
      decision === null ||
      typeof decision !== "object" ||
      Array.isArray(decision)
    ) {
      throw new TypeError("Each supplied decision must be an object");
    }
    if (decision.outcome === "paused") {
      const cleaned = cleanText(decision.reason).trim();
      const text =
        cleaned.length > 0
          ? cleaned
          : "Security scan failed; item remains paused.";
      if (!reasons.includes(text)) {
        reasons.push(text);
      }
    }
  }
  return Object.freeze(reasons);
}

function freezeWarning(warning: TrustWarning): TrustWarning {
  return Object.freeze({ level: warning.level, text: warning.text });
}

function warningSummaryFor(scope: TrustLevel, warning: TrustWarning): string {
  if (warning.level === "none" || warning.text === null) {
    if (scope === "skill") {
      return "Skill trust shows no warning.";
    }
    return "No warning applies to the current target.";
  }
  if (warning.level === "confirm") {
    return `Normal confirmation: ${warning.text}`;
  }
  return `Strong warning: ${warning.text}`;
}

function unavailabilityReasonFor(
  target: TrustScopeSelectionTarget,
): string | null {
  if (!target.available) {
    const custom =
      typeof target.unavailableReason === "string"
        ? cleanText(target.unavailableReason).trim()
        : "";
    return custom.length > 0
      ? custom
      : "The selected trust target is no longer available.";
  }
  if (target.scope === "provider" && target.publisher !== undefined) {
    if (target.publisher.status === "unknown") {
      return "Publisher evidence is unknown; provider trust is unavailable.";
    }
    if (target.publisher.status === "unofficial") {
      return "Publisher is not official; provider trust is unavailable.";
    }
  }
  return null;
}

function buildTargetKey(target: TrustScopeSelectionTarget): string {
  const parts = [
    target.selectionId,
    target.scope,
    target.targetId,
    target.skill
      ? `${target.skill.skillId}:${target.skill.repo}:${target.skill.path}`
      : "",
    target.publisher
      ? target.publisher.status === "official"
        ? `official:${target.publisher.providerId}`
        : target.publisher.status
      : "",
    target.source ? target.source.sourceId : "",
  ];
  return parts.join("|");
}

function formatScopeIdentity(target: TrustScopeSelectionTarget): string {
  const label = cleanText(target.label);
  const targetId = cleanText(target.targetId);
  if (target.scope === "skill") {
    if (target.skill !== undefined) {
      return `Skill trust: ${cleanText(target.skill.skillName)} (${cleanText(target.skill.repo)} / ${cleanText(target.skill.path)}, id: ${cleanText(target.skill.skillId)})`;
    }
    return `Skill trust: ${label} (id: ${targetId})`;
  }
  if (target.scope === "provider") {
    if (target.publisher?.status === "official") {
      return `Provider trust: ${cleanText(target.publisher.name)} (official provider id: ${cleanText(target.publisher.providerId)})`;
    }
    return `Provider trust: ${label} (id: ${targetId})`;
  }
  if (target.source !== undefined) {
    return `Source trust: ${cleanText(target.source.name)} (source id: ${cleanText(target.source.sourceId)})`;
  }
  return `Source trust: ${label} (source id: ${targetId})`;
}

function sameWarning(left: TrustWarning, right: TrustWarning): boolean {
  return left.level === right.level && left.text === right.text;
}

function buildView(
  status: "explained" | "cleared",
  explanation: TrustWarningScopeExplanation | null,
  previousExplanationCleared: boolean,
  unavailableReason: string | null,
  pausedReasons: readonly string[],
  announcement: string,
): PickerView {
  const body: ViewNode[] = [el("h2", {}, "Trust warning scope change")];

  if (status === "cleared") {
    body.push(
      el(
        "p",
        { role: "status" },
        unavailableReason ??
          "The selected trust target is no longer available.",
      ),
    );
    if (previousExplanationCleared) {
      body.push(
        el(
          "p",
          {},
          "The previous trust warning explanation has been cleared because the target is no longer available.",
        ),
      );
    }
  } else if (explanation !== null) {
    body.push(
      el(
        "p",
        {},
        "Current scope: ",
        el("strong", {}, explanation.scopeIdentity),
      ),
    );
    if (explanation.labelsMatch && explanation.previousScopeIdentity !== null) {
      body.push(
        el(
          "p",
          {},
          "The label matches the previous selection, so the full scope identity above is shown to distinguish it.",
        ),
      );
    }
    if (explanation.warning.level === "strong" && explanation.warning.text) {
      body.push(
        el("p", { class: "error" }, el("strong", {}, explanation.warning.text)),
      );
    } else if (
      explanation.warning.level === "confirm" &&
      explanation.warning.text
    ) {
      body.push(el("p", {}, explanation.warning.text));
    } else {
      body.push(el("p", {}, explanation.warningSummary));
    }
    if (explanation.sourceCoverageNote !== null) {
      body.push(el("p", {}, explanation.sourceCoverageNote));
    }
    if (
      explanation.retiredWarning !== null &&
      explanation.retiredWarningMessage !== null
    ) {
      body.push(el("p", { role: "status" }, explanation.retiredWarningMessage));
    }
  }

  if (pausedReasons.length > 0) {
    body.push(
      el(
        "div",
        { class: "error", role: "status" },
        el(
          "p",
          {},
          el(
            "strong",
            {},
            "Security scan failed: this item remains paused regardless of trust scope.",
          ),
        ),
        el("ul", {}, ...pausedReasons.map((reason) => el("li", {}, reason))),
      ),
    );
  }

  body.push(
    el(
      "p",
      {},
      "Read-only explanation. Moving between scopes does not modify trust or grant access.",
    ),
  );

  return Object.freeze({
    title: "Trust warning scope change",
    body: Object.freeze(body),
    announcement,
  });
}

/** Create an empty initial state with no active explanation. */
export function createTrustWarningScopeChangeState(): TrustWarningScopeChangeState {
  return Object.freeze({ target: null, explanation: null });
}

/**
 * Compute a read-only explanation when moving a selection between skill,
 * provider, and source trust. Uses `trustWarning` for the current target,
 * retires prior warnings when the target changes, clears the explanation when
 * the target is unavailable, and keeps failed scans visibly paused.
 */
export function explainTrustWarningScopeChange(
  previous: TrustWarningScopeChangeState | null,
  nextTarget: TrustScopeSelectionTarget | null,
  options: TrustWarningScopeChangeOptions = {},
): TrustWarningScopeChangeResult {
  const pausedReasons = collectPausedReasons(options.decisions);
  const scanPaused = pausedReasons.length > 0;
  const previousExplanation = previous?.explanation ?? null;

  if (nextTarget === null) {
    const reason = "The selected trust target is no longer available.";
    const previousExplanationCleared = previousExplanation !== null;
    const announcementParts = [
      reason,
      previousExplanationCleared
        ? "Previous trust warning explanation cleared."
        : "",
      scanPaused ? "Security scan failed; this item remains paused." : "",
    ].filter((part) => part.length > 0);
    const announcement = announcementParts.join(" ");
    const view = buildView(
      "cleared",
      null,
      previousExplanationCleared,
      reason,
      pausedReasons,
      announcement,
    );
    return Object.freeze({
      status: "cleared",
      state: Object.freeze({ target: null, explanation: null }),
      explanation: null,
      previousExplanationCleared,
      unavailableReason: reason,
      scanPaused,
      pausedReasons,
      readOnly: true,
      modifiesTrust: false,
      grantsAccess: false,
      announcement,
      view,
    });
  }

  validateTarget(nextTarget);
  const unavailableReason = unavailabilityReasonFor(nextTarget);
  if (unavailableReason !== null) {
    const previousExplanationCleared = previousExplanation !== null;
    const announcementParts = [
      unavailableReason,
      previousExplanationCleared
        ? "Previous trust warning explanation cleared."
        : "",
      scanPaused ? "Security scan failed; this item remains paused." : "",
    ].filter((part) => part.length > 0);
    const announcement = announcementParts.join(" ");
    const view = buildView(
      "cleared",
      null,
      previousExplanationCleared,
      unavailableReason,
      pausedReasons,
      announcement,
    );
    return Object.freeze({
      status: "cleared",
      state: Object.freeze({ target: null, explanation: null }),
      explanation: null,
      previousExplanationCleared,
      unavailableReason,
      scanPaused,
      pausedReasons,
      readOnly: true,
      modifiesTrust: false,
      grantsAccess: false,
      announcement,
      view,
    });
  }

  const warningName =
    nextTarget.scope === "provider" &&
    nextTarget.publisher?.status === "official"
      ? cleanText(nextTarget.publisher.name)
      : nextTarget.scope === "source" && nextTarget.source !== undefined
        ? cleanText(nextTarget.source.name)
        : cleanText(nextTarget.label);
  const warning = freezeWarning(trustWarning(nextTarget.scope, warningName));
  const warningSummary = warningSummaryFor(nextTarget.scope, warning);
  const scopeIdentity = formatScopeIdentity(nextTarget);
  const targetKey = buildTargetKey(nextTarget);

  const sourceCoverageNote =
    nextTarget.scope === "source"
      ? `Trusting source ${cleanText(nextTarget.source?.name ?? nextTarget.label)} (source id: ${cleanText(nextTarget.source?.sourceId ?? nextTarget.targetId)}) covers only listings from that source.`
      : null;

  const targetChanged =
    previousExplanation !== null && previousExplanation.targetKey !== targetKey;
  const labelsMatch =
    previousExplanation !== null &&
    targetChanged &&
    normalizeLabel(previousExplanation.label) ===
      normalizeLabel(nextTarget.label);

  let retiredWarning: TrustWarning | null = null;
  let retiredWarningMessage: string | null = null;
  if (
    previousExplanation !== null &&
    targetChanged &&
    previousExplanation.warning.text !== null &&
    (!sameWarning(previousExplanation.warning, warning) ||
      previousExplanation.targetKey !== targetKey)
  ) {
    retiredWarning = freezeWarning(previousExplanation.warning);
    retiredWarningMessage = `Previous warning no longer applies (${previousExplanation.scopeIdentity}): ${retiredWarning.text}`;
  }

  const explanation: TrustWarningScopeExplanation = Object.freeze({
    selectionId: cleanText(nextTarget.selectionId),
    scope: nextTarget.scope,
    targetId: cleanText(nextTarget.targetId),
    label: cleanText(nextTarget.label),
    scopeIdentity,
    targetKey,
    warning,
    warningSummary,
    sourceCoverageNote,
    previousScopeIdentity: previousExplanation?.scopeIdentity ?? null,
    previousWarning: previousExplanation
      ? freezeWarning(previousExplanation.warning)
      : null,
    retiredWarning,
    retiredWarningMessage,
    labelsMatch,
    scanPaused,
    pausedReasons,
    readOnly: true,
    modifiesTrust: false,
    grantsAccess: false,
  });

  const announcementParts = [
    scopeIdentity,
    warning.text ?? warningSummary,
    retiredWarningMessage ?? "",
    scanPaused ? "Security scan failed; this item remains paused." : "",
  ].filter((part) => part.length > 0);
  const announcement = announcementParts.join(" ");

  const view = buildView(
    "explained",
    explanation,
    false,
    null,
    pausedReasons,
    announcement,
  );

  return Object.freeze({
    status: "explained",
    state: Object.freeze({
      target: Object.freeze({ ...nextTarget }),
      explanation,
    }),
    explanation,
    previousExplanationCleared: false,
    unavailableReason: null,
    scanPaused,
    pausedReasons,
    readOnly: true,
    modifiesTrust: false,
    grantsAccess: false,
    announcement,
    view,
  });
}

/** Return the rendered read-only picker view for a scope-change result. */
export function renderTrustWarningScopeChangeView(
  result: TrustWarningScopeChangeResult,
): PickerView {
  return buildView(
    result.status,
    result.explanation,
    result.previousExplanationCleared,
    result.unavailableReason,
    result.pausedReasons,
    result.announcement,
  );
}

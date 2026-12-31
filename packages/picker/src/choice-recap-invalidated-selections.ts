/** Compare previous and current review subjects to explain invalidated approval choices. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  approvalChoiceRecapSection,
  type ApprovalChoiceRecapEntry,
} from "./approval-choice-recap.ts";
import { approvalChoices } from "./approval-choices.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type RecapSubjectEntry = {
  readonly reviewId?: string;
  readonly scope: ApprovalScope;
  readonly scopeLabel?: string;
  readonly subjectId: string;
  readonly subjectName: string;
  /** `null` or omitted means unanswered; unknown strings are stale values. */
  readonly setting?: ApprovalSetting | string | null;
};

export type InvalidatedChoiceKind =
  "newly-unanswered" | "removed" | "unavailable" | "unchanged";

export type InvalidatedChoiceItem = {
  readonly matchKey: string;
  readonly reviewId: string | null;
  readonly scope: ApprovalScope;
  readonly scopeLabel: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly kind: InvalidatedChoiceKind;
  readonly previousSetting: ApprovalSetting | string | null;
  readonly currentSetting: ApprovalSetting | string | null;
  /** Setting passed to the existing recap renderer (never carries a belt choice to a skill). */
  readonly displayedSetting: ApprovalSetting | string | null;
  readonly reason: string;
  readonly neverAskAvailable: boolean;
  readonly neverAskPreselected: false;
  readonly downloadNote: string | null;
  readonly sharedIdentityNote: string | null;
};

export type InvalidatedChoicesComparison = {
  readonly readOnly: true;
  readonly neverAskPreselected: false;
  readonly persistsChoices: false;
  readonly changesPermissions: false;
  readonly newlyUnanswered: readonly InvalidatedChoiceItem[];
  readonly removed: readonly InvalidatedChoiceItem[];
  readonly unavailable: readonly InvalidatedChoiceItem[];
  readonly unchanged: readonly InvalidatedChoiceItem[];
  readonly needsReconsiderationCount: number;
};

const scopeLabels: Readonly<Record<ApprovalScope, string>> = Object.freeze({
  skill: "Skill",
  belt: "Belt",
  provider: "Provider",
  source: "Source",
  organization: "Organization",
});

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function escapeForDisplay(value: string): string {
  // Escape literal percent signs too, so a space and the text "%20" stay distinct.
  const escaped = value.replace(
    /[%\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu,
    (character) =>
      // Lone surrogates have no UTF-8 representation. Preserve the code unit.
      /\p{Cs}/u.test(character)
        ? `%u${character.charCodeAt(0).toString(16).toUpperCase()}`
        : encodeURIComponent(character),
  );
  // Keep NFC text readable and expose the original spelling of equivalent forms.
  return escaped === escaped.normalize("NFC")
    ? escaped
    : escaped.replace(/\P{ASCII}/gu, encodeURIComponent);
}

function normalizeName(value: string): string {
  return cleanText(value).trim().replace(/\s+/g, " ").toLowerCase();
}

function assertNonBlank(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Recap subject ${field} must be a non-empty string`);
  }
}

type NormalizedEntry = {
  readonly matchKey: string;
  readonly reviewId: string | null;
  readonly scope: ApprovalScope;
  readonly scopeLabel: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly setting: ApprovalSetting | string | null;
};

function normalizeEntry(entry: RecapSubjectEntry): NormalizedEntry {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new TypeError("Recap subject entry must be an object");
  }
  approvalChoices(entry.scope);
  if (entry.reviewId !== undefined) {
    assertNonBlank(entry.reviewId, "reviewId");
  }
  assertNonBlank(entry.subjectId, "subjectId");
  assertNonBlank(entry.subjectName, "subjectName");
  if (entry.scopeLabel !== undefined) {
    assertNonBlank(entry.scopeLabel, "scopeLabel");
  }
  if (
    entry.setting !== undefined &&
    entry.setting !== null &&
    typeof entry.setting !== "string"
  ) {
    throw new TypeError("Recap subject setting must be a string or null");
  }
  const canonicalLabel = scopeLabels[entry.scope];
  const customLabel = cleanText(entry.scopeLabel ?? "").trim();
  const reviewId = entry.reviewId ?? null;
  const matchKey = JSON.stringify([reviewId, entry.scope, entry.subjectId]);
  return {
    matchKey,
    reviewId,
    scope: entry.scope,
    scopeLabel:
      customLabel && customLabel !== canonicalLabel
        ? `${canonicalLabel} (${customLabel})`
        : canonicalLabel,
    subjectId: entry.subjectId,
    subjectName: cleanText(entry.subjectName.trim()),
    setting: entry.setting ?? null,
  };
}

function indexEntries(
  entries: readonly RecapSubjectEntry[],
  side: string,
): Map<string, NormalizedEntry> {
  if (!Array.isArray(entries)) {
    throw new TypeError(`${side} recap entries must be an array`);
  }
  const byKey = new Map<string, NormalizedEntry>();
  for (const raw of entries) {
    const entry = normalizeEntry(raw);
    if (byKey.has(entry.matchKey)) {
      throw new TypeError(
        `Duplicate ${side} recap subject: ${entry.scope}:${escapeForDisplay(entry.subjectId)}`,
      );
    }
    byKey.set(entry.matchKey, entry);
  }
  return byKey;
}

function isOfferedSetting(
  scope: ApprovalScope,
  setting: ApprovalSetting | string,
): boolean {
  return approvalChoices(scope).some((choice) => choice.setting === setting);
}

function neverAskDownloadNote(scope: ApprovalScope): string | null {
  if (scope === "skill") return null;
  const neverAsk = approvalChoices(scope).find(
    (choice) => choice.setting === "never-ask",
  );
  if (!neverAsk) return null;
  return `${neverAsk.label}: ${neverAsk.sentence}`;
}

function findOtherScopeMatches(
  entry: NormalizedEntry,
  candidates: Iterable<NormalizedEntry>,
): readonly NormalizedEntry[] {
  const nameKey = normalizeName(entry.subjectName);
  const matches: NormalizedEntry[] = [];
  for (const candidate of candidates) {
    if (candidate.matchKey === entry.matchKey) continue;
    if (candidate.scope === entry.scope) continue;
    if (
      candidate.subjectId === entry.subjectId ||
      normalizeName(candidate.subjectName) === nameKey
    ) {
      matches.push(candidate);
    }
  }
  return matches;
}

const matchExplanation =
  "Entries match only when they have the same review ID, scope, and subject ID.";

function sharedIdentityNoteForCurrent(
  entry: NormalizedEntry,
  previousByKey: Map<string, NormalizedEntry>,
): string | null {
  const matches = findOtherScopeMatches(entry, previousByKey.values());
  if (matches.length === 0) return null;
  const hadBelt = matches.some((match) => match.scope === "belt");
  if (entry.scope === "skill" && hadBelt) {
    return "A former belt choice does not carry over to an individual skill, even when the label or ID matches. Never ask is unavailable for a single skill.";
  }
  const scopes = [...new Set(matches.map((match) => match.scopeLabel))].join(
    ", ",
  );
  return `A previous ${scopes} entry shares this label or ID. ${matchExplanation}`;
}

function sharedIdentityNoteForRemoved(
  entry: NormalizedEntry,
  currentByKey: Map<string, NormalizedEntry>,
): string | null {
  const matches = findOtherScopeMatches(entry, currentByKey.values());
  if (matches.length === 0) return null;
  const hasSkill = matches.some((match) => match.scope === "skill");
  if (entry.scope === "belt" && hasSkill) {
    return "This former belt choice is not applied to an individual skill, even when the label or ID matches.";
  }
  const scopes = [...new Set(matches.map((match) => match.scopeLabel))].join(
    ", ",
  );
  return `A current ${scopes} entry shares this label or ID, so this former choice was not moved to it.`;
}

function toItem(
  entry: NormalizedEntry,
  kind: InvalidatedChoiceKind,
  previousSetting: ApprovalSetting | string | null,
  currentSetting: ApprovalSetting | string | null,
  displayedSetting: ApprovalSetting | string | null,
  reason: string,
  sharedIdentityNote: string | null,
): InvalidatedChoiceItem {
  return Object.freeze({
    matchKey: entry.matchKey,
    reviewId: entry.reviewId,
    scope: entry.scope,
    scopeLabel: entry.scopeLabel,
    subjectId: entry.subjectId,
    subjectName: entry.subjectName,
    kind,
    previousSetting,
    currentSetting,
    displayedSetting,
    reason,
    neverAskAvailable: entry.scope !== "skill",
    neverAskPreselected: false as const,
    downloadNote: neverAskDownloadNote(entry.scope),
    sharedIdentityNote,
  });
}

/**
 * Compare previous and current review subjects by explicit reviewId, scope, and subjectId.
 * Never carries a belt choice onto an individual skill and never selects Never ask by default.
 */
export function compareInvalidatedChoiceRecaps(
  previousEntries: readonly RecapSubjectEntry[],
  currentEntries: readonly RecapSubjectEntry[],
): InvalidatedChoicesComparison {
  const previousByKey = indexEntries(previousEntries, "previous");
  const currentByKey = indexEntries(currentEntries, "current");

  const newlyUnanswered: InvalidatedChoiceItem[] = [];
  const removed: InvalidatedChoiceItem[] = [];
  const unavailable: InvalidatedChoiceItem[] = [];
  const unchanged: InvalidatedChoiceItem[] = [];

  for (const current of currentByKey.values()) {
    const previous = previousByKey.get(current.matchKey);
    const sharedNote = sharedIdentityNoteForCurrent(current, previousByKey);

    const currentSetting = current.setting;
    const displayedSetting =
      currentSetting === null ? null : escapeForDisplay(currentSetting);

    if (previous === undefined) {
      if (
        currentSetting !== null &&
        !isOfferedSetting(current.scope, currentSetting)
      ) {
        const reason =
          current.scope === "skill" && currentSetting === "never-ask"
            ? "Never ask is unavailable for an individual skill. Choose One time or One time plus updates."
            : `Choice "${displayedSetting}" is unavailable for this ${current.scope}. Choose an offered setting.`;
        unavailable.push(
          toItem(
            current,
            "unavailable",
            null,
            currentSetting,
            displayedSetting,
            reason,
            sharedNote,
          ),
        );
      } else {
        const reason =
          currentSetting === null
            ? `New ${current.scope} in this review. Choose an approval setting; Never ask is never selected by default.`
            : `New ${current.scope} in this review. Confirm this proposal before continuing.`;
        newlyUnanswered.push(
          toItem(
            current,
            "newly-unanswered",
            null,
            currentSetting,
            displayedSetting,
            reason,
            sharedNote,
          ),
        );
      }
      continue;
    }

    const previousSetting = previous.setting;

    if (currentSetting === null) {
      const reason =
        previousSetting !== null
          ? "This choice was cleared when the review reopened. Choose again before continuing."
          : "No choice was recorded yet. Choose an approval setting before continuing.";
      newlyUnanswered.push(
        toItem(
          current,
          "newly-unanswered",
          previousSetting,
          null,
          null,
          reason,
          sharedNote,
        ),
      );
      continue;
    }

    if (!isOfferedSetting(current.scope, currentSetting)) {
      const reason =
        current.scope === "skill" && currentSetting === "never-ask"
          ? "Never ask is unavailable for an individual skill. Review this entry before continuing."
          : `Stale or unavailable choice "${displayedSetting}" cannot be used for this ${current.scope}. Choose an offered setting.`;
      unavailable.push(
        toItem(
          current,
          "unavailable",
          previousSetting,
          currentSetting,
          displayedSetting,
          reason,
          sharedNote,
        ),
      );
      continue;
    }

    if (previousSetting === currentSetting) {
      unchanged.push(
        toItem(
          current,
          "unchanged",
          previousSetting,
          currentSetting,
          displayedSetting,
          "This entry matches the previous review and has the same valid proposal.",
          sharedNote,
        ),
      );
      continue;
    }

    const reason =
      previousSetting === null
        ? "Previously unanswered in the last review. Confirm this new proposal before continuing."
        : "Proposal differs from the previous review. Confirm the updated choice before continuing.";
    newlyUnanswered.push(
      toItem(
        current,
        "newly-unanswered",
        previousSetting,
        currentSetting,
        displayedSetting,
        reason,
        sharedNote,
      ),
    );
  }

  for (const previous of previousByKey.values()) {
    if (currentByKey.has(previous.matchKey)) continue;
    const previousSetting = previous.setting;
    removed.push(
      toItem(
        previous,
        "removed",
        previousSetting,
        null,
        previousSetting === null ? null : escapeForDisplay(previousSetting),
        `This ${previous.scope} is no longer in the reopened review. Its previous choice does not carry over to any other subject.`,
        sharedIdentityNoteForRemoved(previous, currentByKey),
      ),
    );
  }

  const needsReconsiderationCount = newlyUnanswered.length + unavailable.length;

  return Object.freeze({
    readOnly: true as const,
    neverAskPreselected: false as const,
    persistsChoices: false as const,
    changesPermissions: false as const,
    newlyUnanswered: Object.freeze(newlyUnanswered),
    removed: Object.freeze(removed),
    unavailable: Object.freeze(unavailable),
    unchanged: Object.freeze(unchanged),
    needsReconsiderationCount,
  });
}

function subjectLabel(item: InvalidatedChoiceItem): string {
  const subject = `${item.subjectName} (${escapeForDisplay(item.subjectId)})`;
  return item.reviewId === null
    ? `${subject}, no review ID`
    : `${subject}, review ID ${escapeForDisplay(item.reviewId)}`;
}

function toRecapEntries(
  items: readonly InvalidatedChoiceItem[],
): ApprovalChoiceRecapEntry[] {
  return items.map((item) => ({
    scope: item.scope,
    scopeLabel: item.scopeLabel,
    subjectName: subjectLabel(item),
    setting: item.displayedSetting,
  }));
}

// The current-choice renderer asks people to review stale settings before continuing.
// Removed subjects only show what was recorded in the previous review.
function removedChoiceRow(item: InvalidatedChoiceItem): ViewElement {
  const setting = item.displayedSetting;
  const choice = approvalChoices(item.scope).find(
    (candidate) => candidate.setting === setting,
  );
  let detail: string;
  if (setting === null) {
    detail = "No choice yet. This entry is unanswered.";
  } else if (choice) {
    detail = `${choice.label}. ${choice.sentence}`;
  } else if (item.scope === "skill" && setting === "never-ask") {
    detail = "Never ask is unavailable for an individual skill.";
  } else {
    detail = `Unavailable choice: ${setting}.`;
  }
  return el(
    "li",
    {},
    el("strong", {}, `${item.scopeLabel}: ${subjectLabel(item)}`),
    el("p", {}, detail),
  );
}

function renderGroup(
  id: string,
  heading: string,
  intro: string,
  items: readonly InvalidatedChoiceItem[],
): ViewElement {
  const children: ViewNode[] = [el("h3", { id }, heading)];

  if (items.length === 0) {
    children.push(el("p", {}, "None."));
    return el("section", { "aria-labelledby": id }, ...children);
  }

  children.push(el("p", {}, intro));
  if (items[0]?.kind === "removed") {
    children.push(el("ul", {}, ...items.map(removedChoiceRow)));
  } else {
    // Each group already has a heading. Repeating the standalone recap heading would duplicate its ID.
    const recap = approvalChoiceRecapSection(toRecapEntries(items));
    children.push(
      ...recap.children.filter(
        (child) => typeof child === "string" || child.tag !== "h2",
      ),
    );
  }

  const notes: ViewElement[] = [];
  for (const item of items) {
    const parts = [
      `${item.scopeLabel}: ${subjectLabel(item)} — ${item.reason}`,
    ];
    if (item.sharedIdentityNote !== null) {
      parts.push(item.sharedIdentityNote);
    }
    if (item.kind !== "removed" && item.downloadNote !== null) {
      parts.push(`If you choose ${item.downloadNote}`);
    }
    notes.push(el("li", {}, cleanText(parts.join(" "))));
  }

  children.push(el("ul", {}, ...notes));

  return el("section", { "aria-labelledby": id }, ...children);
}

/** Render a read-only section explaining invalidated choices separately from unchanged proposals. */
export function invalidatedChoicesRecapSection(
  comparison: InvalidatedChoicesComparison,
): ViewElement {
  if (
    comparison === null ||
    typeof comparison !== "object" ||
    !Array.isArray(comparison.newlyUnanswered) ||
    !Array.isArray(comparison.removed) ||
    !Array.isArray(comparison.unavailable) ||
    !Array.isArray(comparison.unchanged)
  ) {
    throw new TypeError("Invalidated choices comparison is required");
  }

  return el(
    "section",
    { "aria-labelledby": "invalidated-choices-heading" },
    el(
      "h2",
      { id: "invalidated-choices-heading" },
      "Approval choices in the reopened review",
    ),
    el(
      "p",
      {},
      `Read-only review recap. ${matchExplanation} If neither entry has a review ID, only the scope and subject ID need to match. Never ask is never selected by default, and nothing is saved or approved here.`,
    ),
    renderGroup(
      "invalidated-newly-unanswered-heading",
      "Newly unanswered choices",
      "These subjects need an answer before continuing.",
      comparison.newlyUnanswered,
    ),
    renderGroup(
      "invalidated-removed-heading",
      "Removed choices",
      "These subjects are shown for reference. No answer is needed.",
      comparison.removed,
    ),
    renderGroup(
      "invalidated-unavailable-heading",
      "Unavailable choices",
      "These saved or supplied values cannot be offered for the subject's scope.",
      comparison.unavailable,
    ),
    renderGroup(
      "invalidated-unchanged-heading",
      "Unchanged proposals",
      "These matched subjects keep the same valid proposal.",
      comparison.unchanged,
    ),
  );
}

/** Build the comparison and return a full read-only PickerView. */
export function invalidatedChoicesRecapView(
  previousEntries: readonly RecapSubjectEntry[],
  currentEntries: readonly RecapSubjectEntry[],
): PickerView {
  const comparison = compareInvalidatedChoiceRecaps(
    previousEntries,
    currentEntries,
  );
  const pending = comparison.needsReconsiderationCount;
  const removed = comparison.removed.length;
  const summary =
    pending === 0
      ? "No approval choices need reconsideration."
      : `${pending} approval ${pending === 1 ? "choice needs" : "choices need"} reconsideration. Never ask is not selected by default.`;
  const removalSummary =
    removed === 0
      ? ""
      : ` ${removed} ${removed === 1 ? "subject was" : "subjects were"} removed from the review.`;

  return {
    title: "Reopened review choice recap",
    body: [invalidatedChoicesRecapSection(comparison)],
    announcement: summary + removalSummary,
  };
}

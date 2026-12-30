/** Read-only disambiguation comparison for approval choices across equally named targets. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  buildApprovalChoiceExamples,
  type ApprovalChoiceExamples,
  type ApprovalChoiceExampleTarget,
} from "./approval-choice-examples.ts";
import { approvalChoices } from "./approval-choices.ts";
import type { ApprovalScopeTarget } from "./approval-scope-form.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type ApprovalChoiceExampleOverrides = Partial<
  Pick<
    ApprovalChoiceExampleTarget,
    | "approvedVersion"
    | "nextVersion"
    | "itemId"
    | "siblingItemId"
    | "siblingItemName"
  >
>;

export type ApprovalChoiceDisambiguationOptions = {
  readonly headingLevel?: 2 | 3;
  readonly examplesByTargetKey?: Readonly<
    Record<string, ApprovalChoiceExampleOverrides>
  >;
};

export type DisambiguationCollisionKind =
  | "unique"
  | "same-name-different-scope"
  | "same-name-same-scope"
  | "same-name-mixed";

export type ApprovalChoiceDisambiguationEntry = {
  readonly targetKey: string;
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly scopeLabel: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly heading: string;
  readonly headingId: string;
  readonly current: ApprovalSetting | null;
  readonly currentLabel: string;
  readonly currentNote: string;
  readonly neverAskAvailable: boolean;
  readonly neverAskPreselected: false;
  readonly preselectedSetting: null;
  readonly sharesDisplayName: boolean;
  readonly sameNameCount: number;
  readonly collisionKind: DisambiguationCollisionKind;
  readonly choiceCount: number;
  readonly examples: ApprovalChoiceExamples;
  readonly choiceSentenceIds: Readonly<Record<string, string>>;
};

export type ApprovalChoiceDisambiguationComparison = {
  readonly readOnly: true;
  readonly allowsBulkApproval: false;
  readonly savesPreferences: false;
  readonly changesPermissions: false;
  readonly neverAskPreselected: false;
  readonly entryCount: number;
  readonly hasSharedDisplayNames: boolean;
  readonly entries: readonly ApprovalChoiceDisambiguationEntry[];
};

const validSettings = new Set<string>([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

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

function assertNonBlank(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Approval target ${field} must be a non-empty string`);
  }
}

function assertTarget(target: ApprovalScopeTarget): void {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Approval target must be an object");
  }
  // Validates scope via approvalChoices and reuses its TypeError contract.
  approvalChoices(target.scope);
  assertNonBlank(target.reviewId, "reviewId");
  assertNonBlank(target.subjectId, "subjectId");
  assertNonBlank(target.subjectName, "subjectName");
  if (
    target.current !== null &&
    (typeof target.current !== "string" || !validSettings.has(target.current))
  ) {
    throw new TypeError(
      `Unknown current approval setting: ${String(target.current)}`,
    );
  }
}

function settingLabel(scope: ApprovalScope, setting: ApprovalSetting): string {
  return (
    approvalChoices(scope).find((choice) => choice.setting === setting)
      ?.label ??
    approvalChoices("belt").find((choice) => choice.setting === setting)
      ?.label ??
    setting
  );
}

function normalizeNameKey(name: string): string {
  return cleanText(name).trim().replace(/\s+/g, " ").toLowerCase();
}

function targetDomPrefix(targetKey: string): string {
  return `approval-compare-${Buffer.from(targetKey, "utf8").toString("hex")}`;
}

/** Return the stable identity key for a supplied approval scope target. */
export function approvalTargetKey(
  target: Pick<ApprovalScopeTarget, "reviewId" | "scope" | "subjectId">,
): string {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Approval target must be an object");
  }
  approvalChoices(target.scope);
  assertNonBlank(target.reviewId, "reviewId");
  assertNonBlank(target.subjectId, "subjectId");
  return JSON.stringify([target.reviewId, target.scope, target.subjectId]);
}

function classifyCollision(
  group: readonly ApprovalScopeTarget[],
  scope: ApprovalScope,
): DisambiguationCollisionKind {
  if (group.length <= 1) return "unique";
  const hasSameScopePeer =
    group.filter((other) => other.scope === scope).length > 1;
  const hasDifferentScopePeer = group.some((other) => other.scope !== scope);
  if (hasSameScopePeer && hasDifferentScopePeer) return "same-name-mixed";
  if (hasSameScopePeer) return "same-name-same-scope";
  return "same-name-different-scope";
}

function currentChoiceNote(
  scope: ApprovalScope,
  current: ApprovalSetting | null,
  label: string,
): string {
  if (current === null) {
    return "Current choice: None saved yet. Nothing is preselected.";
  }
  if (scope === "skill" && current === "never-ask") {
    return `Current choice: ${label}. This choice is unavailable for a single skill; only One time and One time plus updates apply.`;
  }
  return `Current choice: ${label}. This stays independent of other targets and is not changed here.`;
}

function collisionNotice(entry: ApprovalChoiceDisambiguationEntry): string {
  switch (entry.collisionKind) {
    case "same-name-same-scope":
      return `Another ${entry.scope} in this review also uses the display name "${entry.subjectName}". Compare by target ID: ${entry.subjectId}.`;
    case "same-name-different-scope":
      return `Another scope in this review also uses the display name "${entry.subjectName}". Check the scope (${entry.scopeLabel}) and target ID (${entry.subjectId}) before choosing.`;
    case "same-name-mixed":
      return `Multiple targets across scopes and within ${entry.scopeLabel} share the display name "${entry.subjectName}". Check both the scope and target ID (${entry.subjectId}).`;
    case "unique":
      return `Scope: ${entry.scopeLabel}. Target ID: ${entry.subjectId}.`;
  }
}

/** Build a read-only comparison distinguishing equally named approval targets across scopes. */
export function buildApprovalChoiceDisambiguation(
  targets: readonly ApprovalScopeTarget[],
  options: ApprovalChoiceDisambiguationOptions = {},
): ApprovalChoiceDisambiguationComparison {
  if (!Array.isArray(targets)) {
    throw new TypeError("Approval targets must be an array");
  }
  const targetList: readonly ApprovalScopeTarget[] = targets;

  const seenKeys = new Set<string>();
  const byName = new Map<string, ApprovalScopeTarget[]>();

  for (const target of targetList) {
    assertTarget(target);
    const key = approvalTargetKey(target);
    if (seenKeys.has(key)) {
      throw new TypeError(
        `Duplicate approval target in comparison: ${target.scope}:${target.subjectId}`,
      );
    }
    seenKeys.add(key);

    const nameKey = normalizeNameKey(target.subjectName);
    const group = byName.get(nameKey);
    if (group) {
      group.push(target);
    } else {
      byName.set(nameKey, [target]);
    }
  }

  const overridesMap = options.examplesByTargetKey;

  const entries: ApprovalChoiceDisambiguationEntry[] = targetList.map(
    (target) => {
      const targetKey = approvalTargetKey(target);
      const domPrefix = targetDomPrefix(targetKey);
      const scopeLabel = scopeLabels[target.scope];
      const displayName = cleanText(target.subjectName);
      const displayId = cleanText(target.subjectId);
      const nameGroup = byName.get(normalizeNameKey(target.subjectName)) ?? [
        target,
      ];
      const collisionKind = classifyCollision(nameGroup, target.scope);
      const sharesDisplayName = nameGroup.length > 1;

      const overrides =
        overridesMap !== undefined && Object.hasOwn(overridesMap, targetKey)
          ? overridesMap[targetKey]
          : undefined;

      const examples = buildApprovalChoiceExamples({
        scope: target.scope,
        subjectId: target.subjectId,
        subjectName: target.subjectName,
        ...overrides,
      });

      const choiceSentenceIds: Record<string, string> = {};
      for (const row of examples.rows) {
        choiceSentenceIds[row.setting] =
          `${domPrefix}-choice-${row.setting}-note`;
      }

      const currentLabel =
        target.current === null
          ? "None saved yet"
          : settingLabel(target.scope, target.current);

      return Object.freeze({
        targetKey,
        reviewId: target.reviewId,
        scope: target.scope,
        scopeLabel,
        subjectId: displayId,
        subjectName: displayName,
        heading: `${scopeLabel}: ${displayName} (${displayId})`,
        headingId: `${domPrefix}-heading`,
        current: target.current,
        currentLabel,
        currentNote: currentChoiceNote(
          target.scope,
          target.current,
          currentLabel,
        ),
        neverAskAvailable: target.scope !== "skill",
        neverAskPreselected: false as const,
        preselectedSetting: null,
        sharesDisplayName,
        sameNameCount: nameGroup.length,
        collisionKind,
        choiceCount: examples.rows.length,
        examples,
        choiceSentenceIds: Object.freeze(choiceSentenceIds),
      });
    },
  );

  return Object.freeze({
    readOnly: true as const,
    allowsBulkApproval: false as const,
    savesPreferences: false as const,
    changesPermissions: false as const,
    neverAskPreselected: false as const,
    entryCount: entries.length,
    hasSharedDisplayNames: entries.some((entry) => entry.sharesDisplayName),
    entries: Object.freeze(entries),
  });
}

function renderEntrySection(
  entry: ApprovalChoiceDisambiguationEntry,
  entryHeadingTag: "h3" | "h4",
): ViewElement {
  const domPrefix = targetDomPrefix(entry.targetKey);
  const scenarios = entry.examples.rows[0]?.scenarios ?? [];

  const rows = entry.examples.rows.map((row) => {
    const sentenceId = entry.choiceSentenceIds[row.setting]!;
    return el(
      "tr",
      {},
      el(
        "th",
        { scope: "row", "aria-describedby": sentenceId },
        el("strong", {}, row.label),
        " ",
        el("span", { id: sentenceId }, row.sentence),
      ),
      ...row.scenarios.map((scenario) => el("td", {}, scenario.summary)),
    );
  });

  const children: ViewNode[] = [
    el(entryHeadingTag, { id: entry.headingId }, entry.heading),
    el("p", {}, collisionNotice(entry)),
    el("p", { id: `${domPrefix}-current` }, entry.currentNote),
    el(
      "table",
      { "aria-labelledby": entry.headingId },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Available choice"),
          ...scenarios.map((scenario) =>
            el("th", { scope: "col" }, scenario.label),
          ),
        ),
      ),
      el("tbody", {}, ...rows),
    ),
    el("p", { id: `${domPrefix}-download-note` }, entry.examples.downloadNote),
    el(
      "div",
      { role: "note" },
      el("p", {}, entry.examples.failedCheck.summary),
      el("p", {}, entry.examples.failedCheck.reason),
    ),
  ];

  return el(
    "section",
    {
      "aria-labelledby": entry.headingId,
      "data-scope": entry.scope,
      "data-subject-id": entry.subjectId,
      "data-review-id": entry.reviewId,
      "data-target-key": domPrefix,
    },
    ...children,
  );
}

/** Render a read-only comparison section suitable for placing alongside single-target forms. */
export function approvalChoiceDisambiguationSection(
  targets: readonly ApprovalScopeTarget[],
  options: ApprovalChoiceDisambiguationOptions = {},
): ViewElement {
  const comparison = buildApprovalChoiceDisambiguation(targets, options);
  const sectionHeadingTag = options.headingLevel === 3 ? "h3" : "h2";
  const entryHeadingTag = options.headingLevel === 3 ? "h4" : "h3";

  const body: ViewNode[] = [
    el(sectionHeadingTag, {}, "Compare approval choices by scope and target"),
    el(
      "p",
      {},
      "Read-only comparison only. No bulk approval, saved preferences, or permission changes happen here. Never ask is never preselected.",
    ),
  ];

  if (comparison.hasSharedDisplayNames) {
    body.push(
      el(
        "p",
        { role: "note" },
        "Some targets share a display name. Check each heading's scope and target ID so each choice stays paired with the right target.",
      ),
    );
  }

  if (comparison.entryCount === 0) {
    body.push(el("p", {}, "No approval targets to compare."));
  } else {
    for (const entry of comparison.entries) {
      body.push(renderEntrySection(entry, entryHeadingTag));
    }
  }

  return el("section", {}, ...body);
}

/** Render the read-only disambiguation comparison as a full PickerView. */
export function approvalChoiceDisambiguationView(
  targets: readonly ApprovalScopeTarget[],
  options: ApprovalChoiceDisambiguationOptions = {},
): PickerView {
  return {
    title: "Compare approval targets",
    body: [approvalChoiceDisambiguationSection(targets, options)],
    announcement: null,
  };
}

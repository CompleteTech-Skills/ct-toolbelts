/** Review one trust scope for an exact skill and return a proposal only. */

import type { TrustLevel } from "../../core/src/trust-levels.ts";
import { trustWarning } from "../../core/src/trust-levels.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type TrustScopeReviewTarget = {
  readonly reviewId: string;
  readonly skillId: string;
  readonly skillName: string;
  readonly repo: string;
  readonly path: string;
  readonly provider:
    | {
        readonly status: "verified";
        readonly id: string;
        readonly name: string;
      }
    | { readonly status: "unknown" };
  readonly sources: readonly string[];
};

export type ProposedTrustSelection = {
  readonly reviewId: string;
  readonly scope: TrustLevel;
  readonly subjectId: string;
  readonly subjectName: string;
};

export type TrustScopeSelectionResult =
  | { readonly status: "proposed"; readonly proposal: ProposedTrustSelection }
  | { readonly status: "invalid"; readonly message: string };

export const TRUST_SCOPE_REVIEW_ACTION = "propose-trust-scope";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`Trust review ${field} must be a non-empty string`);
  }
}

function assertTarget(target: TrustScopeReviewTarget): void {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Trust review target must be an object");
  }
  for (const [field, value] of Object.entries({
    reviewId: target.reviewId,
    skillId: target.skillId,
    skillName: target.skillName,
    repo: target.repo,
    path: target.path,
  })) {
    assertText(value, field);
  }
  if (
    target.provider === null ||
    typeof target.provider !== "object" ||
    (target.provider.status !== "unknown" &&
      target.provider.status !== "verified")
  ) {
    throw new TypeError("Trust review provider attribution is invalid");
  }
  if (target.provider.status === "verified") {
    assertText(target.provider.id, "provider id");
    assertText(target.provider.name, "provider name");
  }
  if (
    !Array.isArray(target.sources) ||
    target.sources.some(
      (source) => typeof source !== "string" || source.trim() === "",
    ) ||
    new Set(target.sources).size !== target.sources.length
  ) {
    throw new TypeError("Trust review needs distinct, named listing sources");
  }
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : null;
}

function warningNode(level: "provider" | "source", name: string): ViewNode {
  const warning = trustWarning(level, name).text;
  return warning === null
    ? el("p", {}, "No extra source warning.")
    : el("p", { class: "error" }, el("strong", {}, warning));
}

function scopeChoice(
  scope: TrustLevel,
  label: string,
  disabled = false,
): ViewNode {
  return el(
    "label",
    {},
    el("input", {
      type: "radio",
      name: "scope",
      value: scope,
      ...(disabled ? { disabled: true } : {}),
    }),
    label,
  );
}

/** Render exact target identity, trust scope choices, and the source attribution warning. */
export function trustScopeReviewView(
  target: TrustScopeReviewTarget,
): PickerView {
  assertTarget(target);
  const sources = target.sources.map(cleanText);
  const sourceChoices = sources.map((source, index) =>
    el(
      "label",
      {},
      el("input", {
        type: "radio",
        name: "source",
        value: target.sources[index]!,
      }),
      "Trust this listing source: ",
      source,
    ),
  );
  const body: ViewNode[] = [
    el("h2", {}, "Review trust scope"),
    el(
      "p",
      {},
      "Exact skill: ",
      el("strong", {}, cleanText(target.skillName)),
      " — ",
      cleanText(target.repo),
      " / ",
      cleanText(target.path),
      " (",
      cleanText(target.skillId),
      ")",
    ),
    actionForm(
      TRUST_SCOPE_REVIEW_ACTION,
      { reviewId: target.reviewId },
      el(
        "fieldset",
        {},
        el("legend", {}, "Choose one trust scope"),
        scopeChoice("skill", "Trust this one skill"),
        target.provider.status === "verified"
          ? el(
              "div",
              {},
              scopeChoice(
                "provider",
                `Trust verified provider ${cleanText(target.provider.name)}`,
              ),
              el(
                "p",
                {},
                "Verified provider identity: ",
                cleanText(target.provider.id),
              ),
              warningNode("provider", cleanText(target.provider.name)),
            )
          : el(
              "div",
              {},
              scopeChoice("provider", "Trust provider (unavailable)", true),
              el(
                "p",
                { class: "error" },
                el("strong", {}, "Provider attribution is missing."),
                " An unknown provider cannot be selected as verified.",
              ),
            ),
        scopeChoice(
          "source",
          "Trust one listing source",
          target.sources.length === 0,
        ),
      ),
      el(
        "fieldset",
        {},
        el(
          "legend",
          {},
          target.sources.length === 0
            ? "Listing sources"
            : target.sources.length > 1
              ? "Choose the particular listing source"
              : "Listing source",
        ),
        ...(sourceChoices.length > 0
          ? sourceChoices
          : [
              el(
                "p",
                { class: "error" },
                "No listing source has verified matching membership and revision evidence.",
              ),
            ]),
        ...sources.map((source) => warningNode("source", source)),
      ),
      el("button", { type: "submit" }, "Propose trust selection"),
    ),
  ];
  return {
    title: "Review trust scope",
    body,
    announcement: `Review trust scope for ${cleanText(target.skillName)}. No trust has been saved.`,
  };
}

/** Validate a submitted choice against this review and emit a proposal only. */
export function readTrustScopeSelection(
  values: ActionValues,
  target: TrustScopeReviewTarget,
): TrustScopeSelectionResult {
  assertTarget(target);
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return {
      status: "invalid",
      message: "The submitted selection is invalid.",
    };
  }
  if (singleValue(values, "reviewId") !== target.reviewId) {
    return {
      status: "invalid",
      message: "This trust review is no longer current.",
    };
  }
  const scope = singleValue(values, "scope");
  if (scope !== "skill" && scope !== "provider" && scope !== "source") {
    return { status: "invalid", message: "Choose one available trust scope." };
  }
  if (scope === "skill") {
    return {
      status: "proposed",
      proposal: {
        reviewId: target.reviewId,
        scope,
        subjectId: target.skillId,
        subjectName: target.skillName,
      },
    };
  }
  if (scope === "provider") {
    if (target.provider.status !== "verified") {
      return {
        status: "invalid",
        message: "Provider attribution is missing; this target is unavailable.",
      };
    }
    return {
      status: "proposed",
      proposal: {
        reviewId: target.reviewId,
        scope,
        subjectId: target.provider.id,
        subjectName: target.provider.name,
      },
    };
  }
  const source = singleValue(values, "source");
  if (source === null || !target.sources.includes(source)) {
    return {
      status: "invalid",
      message: "Choose one listing source shown in this review.",
    };
  }
  return {
    status: "proposed",
    proposal: {
      reviewId: target.reviewId,
      scope,
      subjectId: source,
      subjectName: source,
    },
  };
}

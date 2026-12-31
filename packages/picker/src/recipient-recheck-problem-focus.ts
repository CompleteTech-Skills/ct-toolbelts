/** Follow one unavailable member across two supplied recipient reviews. */
import type {
  LoadableItem,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import { el, type PickerView } from "./picker-view.ts";
import { diffRecipientAvailability } from "./recipient-availability-diff.ts";
import {
  recipientChoiceView,
  type RecipientChoiceReview,
} from "./recipient-choice-screen.ts";

export type RecipientProblemSelection =
  | { readonly kind: "skill"; readonly repo: string; readonly path: string }
  | { readonly kind: "tool"; readonly server: string };

export type RecipientRecheckProblemFocus = {
  readonly status:
    "still-unavailable" | "reason-changed" | "cleared" | "missing";
  /** One-based position among the latest unavailable members, if still listed. */
  readonly position: number | null;
  readonly previousReason: UnavailableReason;
  readonly currentReason: UnavailableReason | null;
  readonly view: PickerView;
};

function cleanText(text: string): string {
  return text.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function describe(item: LoadableItem): string {
  return item.kind === "skill"
    ? `${item.name} (${item.repo}/${item.path})`
    : `Server ${item.server} (${item.tools.map((tool) => tool.name).join(", ")})`;
}

/**
 * The selected problem must come from the previous review. Only the current
 * choice screen supplies actions, even when the selection has disappeared.
 */
export function recipientRecheckProblemFocus<T extends LoadableItem>(
  previous: RecipientChoiceReview<T>,
  current: RecipientChoiceReview<T>,
  selection: RecipientProblemSelection,
): RecipientRecheckProblemFocus {
  if (
    previous.beltName !== current.beltName ||
    previous.beltVersion !== current.beltVersion
  ) {
    throw new RangeError(
      "Cannot follow a problem across different belts or versions.",
    );
  }

  function matches(item: LoadableItem): boolean {
    return item.kind === "skill"
      ? selection.kind === "skill" &&
          item.repo === selection.repo &&
          item.path === selection.path
      : selection.kind === "tool" && item.server === selection.server;
  }

  // Keep every match so the diff still rejects duplicate identities and
  // changed pins, even when unrelated members have joined or left the belt.
  function selectedReview(
    review: RecipientChoiceReview<T>,
  ): RecipientChoiceReview<T> {
    const { available, unavailable } = review.availability;
    return {
      ...review,
      availability: {
        ...review.availability,
        available: available.filter(matches),
        unavailable: unavailable.filter(({ item }) => matches(item)),
      },
    };
  }

  const before = selectedReview(previous);
  if (
    before.availability.unavailable.length !== 1 ||
    before.availability.available.length !== 0
  ) {
    throw new RangeError(
      "Select one unavailable member of the previous review.",
    );
  }

  const after = selectedReview(current);
  const [problem] = before.availability.unavailable;
  const [latest] = after.availability.unavailable;
  const { unavailable } = current.availability;
  const index = unavailable.indexOf(latest);

  function result(
    status: RecipientRecheckProblemFocus["status"],
    message: string,
    explanation: string,
  ): RecipientRecheckProblemFocus {
    const base = recipientChoiceView(current);
    const member = cleanText(describe(problem.item));
    const detail = cleanText(explanation);
    const section = el(
      "section",
      {},
      el("h2", {}, `Recheck for ${member}`),
      el("p", {}, message),
      el("p", {}, detail),
    );
    return {
      status,
      position: latest ? index + 1 : null,
      previousReason: problem.reason,
      currentReason: latest?.reason ?? null,
      view: {
        ...base,
        body: [section, ...base.body],
        announcement: [`${member}.`, message, detail, base.announcement].join(
          " ",
        ),
      },
    };
  }

  // The availability diff requires identical member sets. Absence from both
  // current lists says nothing about whether access has been restored.
  if (!latest && after.availability.available.length === 0) {
    return result(
      "missing",
      "This member is missing from the current belt.",
      `The previous check reported “${problem.message}”`,
    );
  }

  const diff = diffRecipientAvailability(before, after);
  if (!latest) {
    const [returned] = diff.returned;
    if (!returned) {
      throw new RangeError("The selected problem has no matching recovery.");
    }
    return result(
      "cleared",
      "This member is available again.",
      `The previous check reported “${returned.previousMessage}”`,
    );
  }

  const position = `Problem ${index + 1} of ${unavailable.length}.`;
  const [change] = diff.changedReasons;
  // A revised explanation alone is not a different reason.
  if (change && change.previousReason !== change.currentReason) {
    return result(
      "reason-changed",
      `Still unavailable. ${position}`,
      `The reason changed from “${change.previousReasonLabel}” to “${change.currentReasonLabel}”.`,
    );
  }
  return result(
    "still-unavailable",
    `Still unavailable for the same reason. ${position}`,
    latest.message,
  );
}

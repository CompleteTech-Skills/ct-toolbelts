/** Read-only comparison of updating an offered belt or saving it as a new belt. */

import { readBelt, type Belt } from "../../core/src/belt-reader.ts";
import {
  beltUpdateDestination,
  type BeltUpdateOffer,
} from "../../core/src/belt-update-offer.ts";
import type { SaveCandidate } from "../../core/src/save-question.ts";
import { updateOfferLimitDetails } from "./update-offer-limit-details.ts";
import {
  traceUpdateOfferOrigins,
  type UpdateOfferOriginTrace,
} from "./update-offer-origin-trace.ts";

const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_BELT_BYTES = 256 * 1024;
const textEncoder = new TextEncoder();

export type UpdateLimitChoiceComparison = {
  readonly readOnly: true;
  readonly cancelled: boolean;
  readonly originalRecord: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly text: string;
  };
  readonly shared: {
    readonly exceededLimits: readonly string[];
    readonly limits: ReturnType<typeof updateOfferLimitDetails>;
  };
  readonly update: {
    readonly available: boolean;
    readonly name: string;
    readonly version: string;
    readonly problem: string | null;
    readonly origins: UpdateOfferOriginTrace;
    readonly previewText: string | null;
  };
  readonly saveAsNew: {
    readonly available: boolean;
    readonly name: string;
    readonly version: "1.0.0";
    readonly problem: string | null;
    readonly nameProblem: "invalid-name" | "name-conflict" | null;
    readonly origins: UpdateOfferOriginTrace;
    readonly previewText: string | null;
  };
};

/** Compare both destinations from one offer and candidate list without writes. */
export function compareUpdateLimitChoices(options: {
  readonly belt: Belt;
  readonly offer: BeltUpdateOffer;
  readonly candidates: readonly SaveCandidate[];
  readonly proposedName: string;
  readonly existingNames?: readonly string[];
  readonly cancelled?: boolean;
}): UpdateLimitChoiceComparison {
  const { belt, offer, candidates, proposedName } = options;
  const limits = updateOfferLimitDetails(belt, offer);
  const updateCandidate = beltUpdateDestination(offer, belt);
  const forkCandidate = beltUpdateDestination(offer, belt, proposedName);
  const updateTooLarge =
    textEncoder.encode(updateCandidate.text).byteLength > MAX_BELT_BYTES;
  const forkTooLarge =
    textEncoder.encode(forkCandidate.text).byteLength > MAX_BELT_BYTES;
  const updateRead = readBelt(
    updateCandidate.text,
    updateCandidate.origin === "imported" ? "portable" : "local",
  );
  const forkRead = readBelt(
    forkCandidate.text,
    forkCandidate.origin === "imported" ? "portable" : "local",
  );
  const validationProblem = (result: typeof updateRead) =>
    result.ok
      ? null
      : result.problems
          .map(({ message, fix }) => [message, fix].filter(Boolean).join(" "))
          .join(" ");
  const updateValidationProblem = validationProblem(updateRead);
  const forkValidationProblem = validationProblem(forkRead);
  const exceededLimits = [...limits.exceeded];
  if (updateTooLarge && forkTooLarge) exceededLimits.push("belt-bytes");
  const sharedBlocked = limits.exceeded.length > 0;
  const updateProblem =
    offer.updateUnavailableReason ??
    (sharedBlocked
      ? `shared-format-limit:${limits.exceeded.join(",")}`
      : updateTooLarge
        ? "shared-format-limit:belt-bytes"
        : updateValidationProblem);
  const nameProblem = !VALID_NAME.test(proposedName)
    ? "invalid-name"
    : proposedName === offer.entry.name ||
        (options.existingNames ?? []).includes(proposedName)
      ? "name-conflict"
      : null;
  const saveAsNewProblem = sharedBlocked
    ? `shared-format-limit:${limits.exceeded.join(",")}`
    : forkTooLarge
      ? "shared-format-limit:belt-bytes"
      : forkValidationProblem;
  const updateDestination = updateProblem === null ? updateCandidate : null;
  const forkDestination =
    nameProblem === null &&
    !sharedBlocked &&
    !forkTooLarge &&
    forkValidationProblem === null
      ? forkCandidate
      : null;

  return {
    readOnly: true,
    cancelled: options.cancelled ?? false,
    originalRecord: {
      id: offer.entry.id,
      name: offer.entry.name,
      version: offer.entry.version,
      text: offer.entry.text,
    },
    shared: { exceededLimits, limits },
    update: {
      available: updateDestination !== null,
      name: offer.entry.name,
      version: offer.nextVersion,
      problem: updateProblem,
      origins: traceUpdateOfferOrigins(offer, candidates, { mode: "update" }),
      previewText: updateDestination?.text ?? null,
    },
    saveAsNew: {
      available: forkDestination !== null,
      name: proposedName,
      version: "1.0.0",
      problem: saveAsNewProblem,
      nameProblem,
      origins: traceUpdateOfferOrigins(offer, candidates, {
        mode: "save-as-new",
        proposedName,
      }),
      previewText: forkDestination?.text ?? null,
    },
  };
}

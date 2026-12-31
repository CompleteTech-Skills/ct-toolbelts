/** Accessible, read-only text for the proposed details of missing server offers. */

import type { ServerPlan } from "../../core/src/missing-server-offer.ts";
import { el, type ViewNode } from "./picker-view.ts";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function offerNodes(
  offer: ServerPlan["offers"][number],
  index: number,
): ViewNode {
  if (offer.kind === "runs-program") {
    const invocation =
      offer.command.length === 0
        ? [el("li", {}, "No executable or arguments were supplied.")]
        : offer.command.map((part, partIndex) =>
            el(
              "li",
              {},
              partIndex === 0 ? "Executable: " : `Argument ${partIndex}: `,
              el("code", {}, safeText(part)),
            ),
          );

    return el(
      "section",
      {},
      el("h3", {}, `Offer ${index + 1}: ${safeText(offer.server)}`),
      el("p", {}, "Package: ", el("code", {}, safeText(offer.package))),
      el("p", {}, "Version: ", el("code", {}, safeText(offer.version))),
      el(
        "p",
        {},
        "Proposed program invocation, shown as text only; nothing is started:",
      ),
      el("ol", {}, ...invocation),
      el("p", {}, "Affected tools:"),
      offer.tools.length === 0
        ? el("p", {}, "None listed.")
        : el(
            "ul",
            {},
            ...offer.tools.map((tool) =>
              el("li", {}, el("code", {}, safeText(tool))),
            ),
          ),
    );
  }

  return el(
    "section",
    {},
    el("h3", {}, `Offer ${index + 1}: ${safeText(offer.server)}`),
    el("p", {}, "HTTPS address: ", el("code", {}, safeText(offer.url))),
    el("p", {}, "Affected tools:"),
    offer.tools.length === 0
      ? el("p", {}, "None listed.")
      : el(
          "ul",
          {},
          ...offer.tools.map((tool) =>
            el("li", {}, el("code", {}, safeText(tool))),
          ),
        ),
  );
}

/** Build a readable breakdown from a plan without executing, contacting, or changing anything. */
export function serverOfferCommandReading(plan: ServerPlan): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, "Proposed server details"),
    ...plan.offers.map(offerNodes),
    el("h3", {}, "Blocked servers"),
    plan.blocked.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...plan.blocked.map((entry) =>
            el(
              "li",
              {},
              safeText(entry.server),
              ": blocked (",
              entry.reason,
              ").",
            ),
          ),
        ),
  );
}

/** Read-only detail view binding a planned offer to reviewed tool fingerprints. */

import {
  planServerOffers,
  type KnownServer,
  type OfferServer,
  type ServerOffer,
} from "../../core/src/missing-server-offer.ts";
import { el, type PickerView } from "./picker-view.ts";

export type ReviewedServer = Omit<OfferServer, "tools"> & {
  readonly tools: readonly {
    readonly name: string;
    readonly fingerprint: string;
  }[];
};

export type ServerOfferDefinitionReviewResult =
  | { readonly status: "matched"; readonly view: PickerView }
  | { readonly status: "refresh-required"; readonly view: PickerView };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const counts = new Map<string, number>();
  for (const name of left) counts.set(name, (counts.get(name) ?? 0) + 1);
  for (const name of right) {
    const count = counts.get(name);
    if (count === undefined) return false;
    if (count === 1) counts.delete(name);
    else counts.set(name, count - 1);
  }
  return counts.size === 0;
}

function sameOrigin(left: ServerOffer, right: ServerOffer): boolean {
  if (left.server !== right.server || left.kind !== right.kind) return false;
  if (left.kind === "contacts-address" && right.kind === "contacts-address") {
    return left.url === right.url;
  }
  if (left.kind === "runs-program" && right.kind === "runs-program") {
    return (
      left.package === right.package &&
      left.version === right.version &&
      left.command[0] === right.command[0]
    );
  }
  return false;
}

function address(offer: ServerOffer): string {
  if (offer.kind === "contacts-address") return offer.url;
  const ecosystem = offer.command[0] === "docker" ? "oci" : "npm";
  return `${ecosystem}:${offer.package}@${offer.version}`;
}

function refreshView(): ServerOfferDefinitionReviewResult {
  const message =
    "This offer no longer matches the reviewed server and tool definitions. Request a fresh review before opening these details.";
  return {
    status: "refresh-required",
    view: {
      title: "Tool definition details need a fresh review",
      body: [el("p", {}, message)],
      announcement: message,
    },
  };
}

function matchedView(
  offer: ServerOffer,
  server: ReviewedServer,
): ServerOfferDefinitionReviewResult {
  const tools = server.tools.map((tool) =>
    el(
      "li",
      {},
      el("p", {}, "Tool name: ", el("code", {}, clean(tool.name))),
      el(
        "p",
        {},
        "Recorded fingerprint: ",
        el("code", {}, clean(tool.fingerprint)),
      ),
    ),
  );
  const view: PickerView = {
    title: `Tool definitions for ${clean(server.server)}`,
    body: [
      el(
        "p",
        {},
        "Read-only details from the reviewed belt. No decision is recorded, and nothing is installed, executed, or contacted.",
      ),
      el(
        "dl",
        {},
        el("dt", {}, "Server"),
        el("dd", {}, clean(server.server)),
        el("dt", {}, "Package version or HTTPS address"),
        el("dd", {}, el("code", {}, clean(address(offer)))),
      ),
      el("ul", {}, ...tools),
      el(
        "p",
        {},
        "A recorded fingerprint identifies the reviewed tool definition; it cannot attest to remote behavior.",
      ),
    ],
    announcement: `${server.tools.length} reviewed tool definitions for ${clean(server.server)}. Read-only details.`,
  };
  return { status: "matched", view };
}

/** Re-plan the reviewed belt and show details only for one exact current offer. */
export function serverOfferDefinitionReview(
  offer: ServerOffer,
  reviewedServers: readonly ReviewedServer[],
  known: readonly KnownServer[],
): ServerOfferDefinitionReviewResult {
  const plan = planServerOffers(reviewedServers, known);
  const matches: ReviewedServer[] = [];
  for (const server of reviewedServers) {
    const replanned = planServerOffers([server], known).offers;
    if (
      replanned.some(
        (candidate) =>
          sameOrigin(candidate, offer) &&
          sameNames(candidate.tools, offer.tools),
      )
    ) {
      matches.push(server);
    }
  }

  // The full plan must still contain this offer; per-server matches alone could
  // otherwise disclose a server excluded by a changed, conflicting belt entry.
  const remainsOffered = plan.offers.some(
    (candidate) =>
      sameOrigin(candidate, offer) && sameNames(candidate.tools, offer.tools),
  );
  if (!remainsOffered || matches.length !== 1) return refreshView();
  return matchedView(offer, matches[0]!);
}

import { readBelt } from "../../core/src/belt-reader.ts";
import type { BeltUpdateOffer } from "../../core/src/belt-update-offer.ts";
import { beltUpdateMemberDiff } from "./belt-update-member-diff.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type UpdateOfferServerGroup = {
  readonly server: string;
  readonly package?: string;
  readonly url?: string;
  readonly existingTools: readonly string[];
  readonly addedTools: readonly string[];
};

export type UpdateOfferSharedServerReview = {
  readonly status: "ready" | "unavailable";
  readonly sharedServers: readonly UpdateOfferServerGroup[];
  readonly newServers: readonly UpdateOfferServerGroup[];
  readonly conflicts: readonly string[];
};

/**
 * Compare the original with the merged items that both save choices use.
 * The individual gained items omit origins, and a conflict label can also
 * name an accepted gain when a later definition disagrees with it.
 */
export function updateOfferSharedServerReview(
  offer: BeltUpdateOffer,
): UpdateOfferSharedServerReview {
  const { entry } = offer;
  const original = readBelt(
    entry.text,
    entry.origin === "imported" ? "portable" : "local",
  );
  if (
    !original.ok ||
    original.belt.name !== entry.name ||
    original.belt.version !== entry.version
  ) {
    return {
      status: "unavailable",
      sharedServers: [],
      newServers: [],
      conflicts: [...offer.conflicts],
    };
  }

  const diff = beltUpdateMemberDiff(
    original.belt,
    offer.items,
    offer.conflicts,
  );
  const sharedServers: UpdateOfferServerGroup[] = [];
  const newServers: UpdateOfferServerGroup[] = [];
  for (const { server, location, tools } of diff.addedTools) {
    const added = new Set(tools.map((tool) => tool.name));
    const groups = location === "existing-server" ? sharedServers : newServers;
    groups.push({
      server: server.server,
      ...(server.package !== undefined ? { package: server.package } : {}),
      ...(server.url !== undefined ? { url: server.url } : {}),
      existingTools: server.tools
        .map((tool) => tool.name)
        .filter((name) => !added.has(name)),
      addedTools: [...added],
    });
  }
  return {
    status: "ready",
    sharedServers,
    newServers,
    conflicts: diff.conflicts,
  };
}

function serverDetails(group: UpdateOfferServerGroup): ViewNode {
  const origin =
    group.package !== undefined
      ? el("p", {}, "Package ", el("code", {}, group.package))
      : group.url !== undefined
        ? el("p", {}, "Address ", el("code", {}, group.url))
        : el("p", {}, "Local server without a package or address.");
  return el(
    "section",
    {},
    el("h3", {}, group.server),
    origin,
    el(
      "dl",
      {},
      ...(group.existingTools.length
        ? [
            el("dt", {}, "Existing tools"),
            el("dd", {}, group.existingTools.join(", ")),
          ]
        : []),
      el("dt", {}, "Added tools"),
      el("dd", {}, group.addedTools.join(", ")),
    ),
  );
}

/** Display the comparison without any controls or links to servers. */
export function updateOfferSharedServerReviewView(
  offer: BeltUpdateOffer,
): PickerView {
  const review = updateOfferSharedServerReview(offer);
  const body: ViewNode[] = [];
  if (review.status === "unavailable") {
    body.push(
      el(
        "p",
        {},
        "Server comparison unavailable. The original belt could not be verified.",
      ),
    );
  } else {
    body.push(
      el("h2", {}, "Existing servers"),
      review.sharedServers.length
        ? el(
            "p",
            {},
            "Each server keeps one entry for both existing and added tools.",
          )
        : el("p", {}, "No existing servers gain tools."),
      ...review.sharedServers.map(serverDetails),
      el("h2", {}, "New servers"),
      ...(review.newServers.length
        ? review.newServers.map(serverDetails)
        : [el("p", {}, "No new servers.")]),
    );
  }
  body.push(el("h2", {}, "Conflicts"));
  if (review.conflicts.length) {
    body.push(
      el(
        "p",
        {},
        "The offer keeps the first definition of each server, tool or skill and skips later versions that conflict.",
      ),
      el("ul", {}, ...review.conflicts.map((label) => el("li", {}, label))),
    );
  } else {
    body.push(el("p", {}, "None."));
  }
  return {
    title: `Tool changes for ${offer.entry.name}`,
    body,
    announcement: null,
  };
}

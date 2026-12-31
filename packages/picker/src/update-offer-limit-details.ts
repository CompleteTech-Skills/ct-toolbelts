/** Capacity counts for the candidate produced by a belt update offer. */

import schema from "../../core/src/belt.schema.json" with { type: "json" };
import type { Belt } from "../../core/src/belt-reader.ts";
import type { BeltUpdateOffer } from "../../core/src/belt-update-offer.ts";
import { el, type PickerView } from "./picker-view.ts";

const MAX_BELT_ITEMS = schema.properties.items.maxItems;
const MAX_TOOLS_PER_SERVER = schema.$defs.toolServer.properties.tools.maxItems;

export type UpdateOfferServerLimit = {
  readonly name: string;
  readonly originalTools: number;
  readonly offeredTools: number;
  readonly limit: number;
  readonly exceeded: boolean;
};

export type UpdateOfferLimitDetails = {
  readonly topLevel: {
    readonly original: number;
    readonly offered: number;
    readonly limit: number;
    readonly exceeded: boolean;
  };
  readonly servers: readonly UpdateOfferServerLimit[];
  readonly exceeded: readonly string[];
};

/** Compare the original belt with the offer's actual merged candidate items. */
export function updateOfferLimitDetails(
  belt: Belt,
  offer: BeltUpdateOffer,
): UpdateOfferLimitDetails {
  const originalServers = new Map(
    belt.items
      .filter((item) => item.kind === "tool")
      .map((item) => [item.server, item.tools.length]),
  );
  const offeredServers = offer.items.filter((item) => item.kind === "tool");
  const servers = offeredServers
    .map((item) => ({
      name: item.server,
      originalTools: originalServers.get(item.server) ?? 0,
      offeredTools: item.tools.length,
      limit: MAX_TOOLS_PER_SERVER,
      exceeded: item.tools.length > MAX_TOOLS_PER_SERVER,
    }))
    .filter((item) => item.originalTools !== item.offeredTools);
  const topLevel = {
    original: belt.items.length,
    offered: offer.items.length,
    limit: MAX_BELT_ITEMS,
    exceeded: offer.items.length > MAX_BELT_ITEMS,
  };
  const exceeded: string[] = [];
  if (topLevel.exceeded) exceeded.push("belt-items");
  for (const server of servers) {
    if (server.exceeded) exceeded.push(`server-tools:${server.name}`);
  }

  return { topLevel, servers, exceeded };
}

/** Render a plain explanation of the format limits for an update candidate. */
export function updateOfferLimitDetailsView(
  belt: Belt,
  offer: BeltUpdateOffer,
): PickerView {
  const details = updateOfferLimitDetails(belt, offer);
  const body = [
    el("h2", {}, "Belt format capacity"),
    el(
      "p",
      {},
      `Belt items: ${details.topLevel.original} → ${details.topLevel.offered} of ${details.topLevel.limit}.`,
    ),
    ...(details.servers.length === 0
      ? [el("p", {}, "No server tool counts change in this offer.")]
      : [
          el(
            "ul",
            {},
            ...details.servers.map((server) =>
              el(
                "li",
                {},
                `${server.name}: named tools ${server.originalTools} → ${server.offeredTools} of ${server.limit}${server.exceeded ? " (limit exceeded)" : ""}.`,
              ),
            ),
          ),
        ]),
    ...(details.exceeded.length > 0
      ? [
          el(
            "p",
            { class: "error", role: "status" },
            `The merged offer exceeds: ${details.exceeded.join(", ")}.`,
          ),
        ]
      : [el("p", {}, "The merged offer is within the belt format limits.")]),
    el(
      "p",
      {},
      "Existing conflicts are listed separately and are not counted as gains.",
    ),
  ];

  return {
    title: "Update offer capacity",
    body,
    announcement:
      details.exceeded.length === 0
        ? "The merged offer is within belt format capacity."
        : `The merged offer exceeds ${details.exceeded.length} belt format limit${details.exceeded.length === 1 ? "" : "s"}.`,
  };
}

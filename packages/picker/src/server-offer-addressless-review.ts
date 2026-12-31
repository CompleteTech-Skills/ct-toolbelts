/** Read-only explanation of setup availability for servers in a reviewed belt. */

import type { Belt, ToolServerItem } from "../../core/src/belt-reader.ts";
import {
  planServerOffers,
  type KnownServer,
  type ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  serverOfferDetailsView,
  type ServerOfferDetailsOptions,
} from "./server-offer-details.ts";

export type ServerOfferAddresslessReviewGroup = {
  readonly server: string;
  readonly tools: readonly string[];
  readonly address?: string;
};

export type ServerOfferAddresslessReview = {
  readonly present: readonly ServerOfferAddresslessReviewGroup[];
  readonly addable: readonly ServerOfferAddresslessReviewGroup[];
  readonly localOnly: readonly ServerOfferAddresslessReviewGroup[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function toolServers(belt: Belt): ToolServerItem[] {
  return belt.items.filter(
    (item): item is ToolServerItem => item.kind === "tool",
  );
}

function planFor(belt: Belt, inventory: readonly KnownServer[]): ServerPlan {
  return planServerOffers(
    toolServers(belt).map((item) => ({
      server: item.server,
      package: item.package,
      url: item.url,
      tools: item.tools,
    })),
    inventory,
  );
}

/** Classify reviewed belt servers against the supplied current inventory. */
export function summarizeServerOfferAddresslessReview(
  belt: Belt,
  inventory: readonly KnownServer[],
): ServerOfferAddresslessReview {
  const servers = toolServers(belt);
  const plan = planFor(belt, inventory);
  const presentNames = new Set(plan.present);
  const offerByName = new Map(
    plan.offers.map((offer) => [offer.server, offer]),
  );
  const addresslessNames = new Set(
    plan.blocked
      .filter((entry) => entry.reason === "no-address")
      .map((entry) => entry.server),
  );

  const present: ServerOfferAddresslessReviewGroup[] = [];
  const addable: ServerOfferAddresslessReviewGroup[] = [];
  const localOnly: ServerOfferAddresslessReviewGroup[] = [];
  const seen = new Set<string>();
  for (const item of servers) {
    // A belt normally has one item per server. Keep duplicate names from
    // creating duplicated explanations when a reviewed belt is refreshed.
    if (seen.has(item.server)) continue;
    seen.add(item.server);
    const group = {
      server: item.server,
      tools: item.tools.map((tool) => tool.name),
    };
    if (presentNames.has(item.server)) {
      present.push(group);
      continue;
    }
    const offer = offerByName.get(item.server);
    if (offer !== undefined) {
      const address =
        offer.kind === "runs-program" ? `${item.package}` : `${item.url}`;
      addable.push({ ...group, address });
      continue;
    }
    if (addresslessNames.has(item.server)) localOnly.push(group);
  }
  return { present, addable, localOnly };
}

function renderGroups(
  heading: string,
  groups: readonly ServerOfferAddresslessReviewGroup[],
  emptyText: string,
  detail: (group: ServerOfferAddresslessReviewGroup) => string,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, heading),
    groups.length === 0
      ? el("p", {}, emptyText)
      : el(
          "ul",
          {},
          ...groups.map((group) =>
            el(
              "li",
              {},
              el("strong", {}, cleanText(group.server)),
              `: ${cleanText(detail(group))}`,
              group.tools.length === 0
                ? el("p", {}, "Tools: none listed.")
                : el(
                    "ul",
                    {},
                    ...group.tools.map((tool) =>
                      el("li", {}, el("code", {}, cleanText(tool))),
                    ),
                  ),
            ),
          ),
        ),
  );
}

/** Render the three setup-availability groups without changing offer choices. */
export function serverOfferAddresslessReview(
  belt: Belt,
  inventory: readonly KnownServer[],
): ViewNode {
  const summary = summarizeServerOfferAddresslessReview(belt, inventory);
  return el(
    "section",
    {},
    el("h2", {}, "Why some servers have no setup choice"),
    renderGroups(
      "Servers already present",
      summary.present,
      "None.",
      () => "already configured in the supplied inventory.",
    ),
    renderGroups(
      "Absent servers with an address",
      summary.addable,
      "None.",
      (group) =>
        `can be offered using ${group.address ?? "the supplied address"}.`,
    ),
    renderGroups(
      "Absent local-only servers",
      summary.localOnly,
      "None.",
      () =>
        "have no package or HTTPS address in this file, so they cannot be added from it.",
    ),
  );
}

/** Compose the explanation with the existing offer screen while preserving its fields and choices. */
export function serverOfferAddresslessReviewView(
  belt: Belt,
  inventory: readonly KnownServer[],
  options?: ServerOfferDetailsOptions,
): PickerView {
  const plan = planFor(belt, inventory);
  const base = serverOfferDetailsView(plan, options);
  return {
    ...base,
    body: [...base.body, serverOfferAddresslessReview(belt, inventory)],
  };
}

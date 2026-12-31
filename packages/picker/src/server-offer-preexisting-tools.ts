/** Separate tools from servers already present from servers needing review. */

import type { ServerPlan } from "../../core/src/missing-server-offer.ts";
import type { ServerOfferRemainderPreview } from "./server-offer-remainder-preview.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type NamedServerTools = {
  readonly server: string;
  readonly tools: readonly string[];
  readonly source: string | null;
  readonly reason: string;
};

export type ServerOfferPreexistingTools = {
  readonly existing: readonly NamedServerTools[];
  readonly pending: readonly NamedServerTools[];
  readonly refused: readonly NamedServerTools[];
  readonly addressless: readonly NamedServerTools[];
  readonly proposedAdditions: readonly NamedServerTools[];
  readonly otherBlocked: readonly NamedServerTools[];
  readonly view: PickerView;
};

function sourceFor(plan: ServerPlan, server: string): string | null {
  const offer = plan.offers.find((entry) => entry.server === server);
  if (offer === undefined) return null;
  return offer.kind === "runs-program"
    ? `Package ${offer.package}@${offer.version}`
    : `HTTPS address ${offer.url}`;
}

function renderSection(
  title: string,
  entries: readonly NamedServerTools[],
  empty: string,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, title),
    entries.length === 0
      ? el("p", {}, empty)
      : el(
          "ul",
          {},
          ...entries.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, entry.server),
              `: ${entry.tools.length === 0 ? "no listed tools" : entry.tools.join(", ")}. `,
              entry.reason,
              entry.source === null ? "" : ` ${entry.source}.`,
            ),
          ),
        ),
  );
}

/** Build named groups from the current plan and its matching proposed remainder. */
export function serverOfferPreexistingTools(
  plan: ServerPlan,
  preview: ServerOfferRemainderPreview,
): ServerOfferPreexistingTools {
  const beltTools = new Map(
    preview.remainder.items
      .filter((item) => item.kind === "tool")
      .map((item) => [item.server, item]),
  );
  const existing: NamedServerTools[] = preview.available.reduce<
    NamedServerTools[]
  >((entries, item) => {
    const found = entries.find((entry) => entry.server === item.server);
    if (found !== undefined) {
      entries[entries.indexOf(found)] = {
        ...found,
        tools: [...found.tools, item.tool],
      };
    } else {
      const beltItem = beltTools.get(item.server);
      const source = beltItem?.package ?? beltItem?.url ?? null;
      entries.push({
        server: item.server,
        tools: [item.tool],
        source:
          source === null
            ? null
            : `${beltItem?.package !== undefined ? "Package" : "HTTPS address"} ${source}`,
        reason:
          source === null
            ? "already configured under this name; the belt gives no address, so the source was not compared."
            : "already configured with a matching source; no new server setup question is needed.",
      });
    }
    return entries;
  }, []);
  const make = (
    server: string,
    tools: readonly string[],
    reason: string,
  ): NamedServerTools => ({
    server,
    tools: [...tools],
    source: sourceFor(plan, server),
    reason,
  });
  const pending = preview.pending.map((entry) =>
    make(
      entry.server,
      entry.tools,
      "the offer is unanswered and remains pending.",
    ),
  );
  const refused = preview.excluded
    .filter((entry) => entry.reason === "refused")
    .map((entry) =>
      make(
        entry.server,
        entry.tools,
        "the offer was refused, so these tools are excluded.",
      ),
    );
  const addressless = preview.excluded
    .filter((entry) => entry.reason === "no-address")
    .map((entry) =>
      make(
        entry.server,
        entry.tools,
        "no package or HTTPS address was supplied, so no setup question can be offered.",
      ),
    );
  const proposedAdditions = preview.needsSetup.map((entry) =>
    make(
      entry.server,
      entry.tools,
      "adding was proposed; separate setup is still required.",
    ),
  );
  const otherBlocked = preview.excluded
    .filter(
      (entry) => entry.reason !== "refused" && entry.reason !== "no-address",
    )
    .map((entry) => make(entry.server, entry.tools, entry.message));
  const groups = {
    existing,
    pending,
    refused,
    addressless,
    proposedAdditions,
    otherBlocked,
  };
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Existing inventory has no new setup question when the named server is already configured. A matching source is required only when the belt supplies an address. Pending, refused, addressless, and proposed additions remain separate from that inventory.",
    ),
    renderSection(
      "Already present",
      existing,
      "No tools are backed by a server already present.",
    ),
    renderSection("Pending offers", pending, "No offers are pending."),
    renderSection("Refused offers", refused, "No offers were refused."),
    renderSection(
      "Addressless servers",
      addressless,
      "No addressless servers are blocked.",
    ),
    renderSection(
      "Proposed additions needing setup",
      proposedAdditions,
      "No additions are proposed for setup.",
    ),
    renderSection(
      "Other blocked servers",
      otherBlocked,
      "No other servers are blocked.",
    ),
  ];
  return {
    ...groups,
    view: {
      title: "Existing tools and server setup review",
      body,
      announcement: `${existing.length} existing servers; ${pending.length} pending; ${refused.length} refused; ${addressless.length} addressless; ${proposedAdditions.length} proposed additions needing setup; ${otherBlocked.length} other blocked.`,
    },
  };
}

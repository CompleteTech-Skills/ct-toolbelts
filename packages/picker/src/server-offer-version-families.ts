import type { ServerPlan } from "../../core/src/missing-server-offer.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const blockedReasons = {
  "no-address": "No address or package supplied.",
  "bad-address": "Invalid address or package.",
  "name-in-use": "Name already in use for a different source.",
} satisfies Record<ServerPlan["blocked"][number]["reason"], string>;

function display(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function offerTable(
  heading: string,
  columns: readonly string[],
  rows: readonly ViewNode[],
): ViewElement {
  return el(
    "section",
    {},
    el("h3", {}, heading),
    el(
      "table",
      { "aria-label": heading },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          ...columns.map((label) => el("th", { scope: "col" }, label)),
        ),
      ),
      el("tbody", {}, ...rows),
    ),
  );
}

/** Compare a fresh planner snapshot in first-seen order. Offer numbers refer to this plan only. */
export function serverOfferVersionFamilies(plan: ServerPlan): ViewElement {
  const families = new Map<string, ViewElement[]>();
  const addresses: ViewElement[] = [];

  for (const [index, offer] of plan.offers.entries()) {
    const server = el(
      "th",
      { scope: "row" },
      `${index + 1}. ${display(offer.server)}`,
    );
    const tools = el(
      "td",
      {},
      offer.tools.map(display).join(", ") || "None listed",
    );
    if (offer.kind === "contacts-address") {
      addresses.push(
        el(
          "tr",
          {},
          server,
          el("td", {}, el("code", {}, display(offer.url))),
          tools,
        ),
      );
      continue;
    }

    // The planner keeps the full name but strips the npm: or oci: prefix.
    const source = offer.command[0] === "docker" ? "oci" : "npm";
    const identity = `${source}:${offer.package}`;
    let rows = families.get(identity);
    if (!rows) {
      rows = [];
      families.set(identity, rows);
    }
    rows.push(
      el(
        "tr",
        {},
        server,
        el("td", {}, el("code", {}, display(offer.version))),
        el("td", {}, el("code", {}, display(offer.command.join(" ")))),
        tools,
      ),
    );
  }

  const sections: ViewElement[] = [];
  for (const [identity, rows] of families) {
    sections.push(
      offerTable(
        display(identity),
        [
          "Offer and server",
          "Exact version",
          "Proposed command",
          "Affected tools",
        ],
        rows,
      ),
    );
  }
  if (addresses.length) {
    sections.push(
      offerTable(
        "HTTPS addresses",
        ["Offer and server", "Address", "Affected tools"],
        addresses,
      ),
    );
  }
  if (plan.blocked.length) {
    sections.push(
      el(
        "section",
        {},
        el("h3", {}, "Blocked servers"),
        el(
          "ul",
          {},
          ...plan.blocked.map(({ server, reason }) =>
            el(
              "li",
              {},
              el("strong", {}, display(server)),
              " — ",
              blockedReasons[reason],
            ),
          ),
        ),
      ),
    );
  }
  return el(
    "section",
    {},
    el("h2", {}, "Compare missing servers"),
    el(
      "p",
      {},
      plan.offers.length
        ? "Each server needs separate approval. This comparison runs no commands and contacts no servers."
        : "No missing servers to offer.",
    ),
    ...sections,
  );
}

/** Read-only overview of HTTPS hosts contacted by missing server offers. */

import type { ServerPlan } from "../../core/src/missing-server-offer.ts";
import { el, type ViewNode } from "./picker-view.ts";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

/** Compose one exact address and tool list per HTTPS offer, grouped by host. */
export function serverOfferHostReview(plan: ServerPlan): ViewNode {
  const hosts = new Map<
    string,
    Array<{ server: string; url: string; tools: readonly string[] }>
  >();

  for (const offer of plan.offers) {
    if (offer.kind !== "contacts-address") continue;
    const entries = hosts.get(offer.host) ?? [];
    entries.push({
      server: offer.server,
      url: offer.url,
      tools: offer.tools,
    });
    hosts.set(offer.host, entries);
  }

  if (hosts.size === 0) {
    return el(
      "section",
      {},
      el("h2", {}, "HTTPS host overview"),
      el("p", {}, "No missing HTTPS servers would contact a host."),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, "HTTPS host overview"),
    ...[...hosts].map(([host, entries]) => {
      const count = entries.length;
      return el(
        "section",
        {},
        el(
          "h3",
          {},
          `${count} missing HTTPS ${count === 1 ? "server" : "servers"} would contact this host: `,
          el("code", {}, clean(host)),
        ),
        el(
          "ul",
          {},
          ...entries.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, clean(entry.server)),
              " — proposed address ",
              el("code", {}, clean(entry.url)),
              "; affected tools: ",
              ...(entry.tools.length === 0
                ? ["none listed"]
                : entry.tools.flatMap((tool, index) =>
                    index === 0
                      ? [el("code", {}, clean(tool))]
                      : [", ", el("code", {}, clean(tool))],
                  )),
            ),
          ),
        ),
      );
    }),
  );
}

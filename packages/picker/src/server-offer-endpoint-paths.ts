/** Read-only overview of missing server offers, distinguishing HTTPS endpoint paths. */

import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { el, type ViewNode } from "./picker-view.ts";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function endpointPath(url: string): string {
  return new URL(url).pathname;
}

function differingPathTail(paths: readonly string[]): string | undefined {
  if (new Set(paths).size < 2) return undefined;
  let common = paths[0] ?? "";
  for (const path of paths.slice(1)) {
    let index = 0;
    while (
      index < common.length &&
      index < path.length &&
      common[index] === path[index]
    ) {
      index += 1;
    }
    common = common.slice(0, index);
  }
  const boundary = common.lastIndexOf("/");
  return common.slice(0, boundary + 1);
}

function addressNode(offer: ServerOffer, sharedPrefix?: string): ViewNode {
  if (offer.kind === "runs-program") {
    const kind = offer.command[0] === "npx" ? "npm" : "oci";
    return el(
      "code",
      {},
      `${kind}:${clean(offer.package)}@${clean(offer.version)}`,
    );
  }
  const url = clean(offer.url);
  if (sharedPrefix === undefined) return el("code", {}, url);
  const pathStart = url.indexOf("/", url.indexOf("://") + 3);
  const path = endpointPath(offer.url);
  const prefixLength = Math.min(sharedPrefix.length, path.length);
  const splitAt = pathStart < 0 ? url.length : pathStart + prefixLength;
  return el(
    "code",
    {},
    url.slice(0, splitAt),
    el("strong", {}, url.slice(splitAt)),
  );
}

/** Show the current plan's offers with exact addresses and path differences. */
export function serverOfferEndpointPaths(plan: ServerPlan): ViewNode {
  const byHost = new Map<
    string,
    Extract<ServerOffer, { kind: "contacts-address" }>[]
  >();
  for (const offer of plan.offers) {
    if (offer.kind !== "contacts-address") continue;
    const entries = byHost.get(offer.host) ?? [];
    entries.push(offer);
    byHost.set(offer.host, entries);
  }

  const prefixes = new Map<string, string | undefined>();
  for (const [host, offers] of byHost) {
    prefixes.set(
      host,
      differingPathTail(offers.map((offer) => endpointPath(offer.url))),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, "Server offers and endpoint paths"),
    plan.offers.length === 0
      ? el("p", {}, "No missing server offers are available.")
      : el(
          "ul",
          {},
          ...plan.offers.map((offer) =>
            el(
              "li",
              {},
              el("strong", {}, clean(offer.server)),
              " — address ",
              addressNode(
                offer,
                offer.kind === "contacts-address"
                  ? prefixes.get(offer.host)
                  : undefined,
              ),
              "; affected tools: ",
              ...(offer.tools.length === 0
                ? ["none listed"]
                : offer.tools.flatMap((tool, index) =>
                    index === 0
                      ? [el("code", {}, clean(tool))]
                      : [", ", el("code", {}, clean(tool))],
                  )),
            ),
          ),
        ),
  );
}

/** Read-only comparison of requested tool server addresses with local inventory. */

import type {
  KnownServer,
  OfferServer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import type { ServerOfferChoice } from "./server-offer-details.ts";
import { el, type ViewNode } from "./picker-view.ts";

type Address =
  | {
      readonly kind: "package";
      readonly name: string;
      readonly version: string;
    }
  | { readonly kind: "url"; readonly origin: string }
  | { readonly kind: "none" };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function address(server: {
  readonly package?: string;
  readonly url?: string;
}): Address {
  if (server.package !== undefined && server.url === undefined) {
    const colon = server.package.indexOf(":");
    const at = server.package.lastIndexOf("@");
    if (colon > 0 && at > colon + 1 && at < server.package.length - 1) {
      return {
        kind: "package",
        name: server.package.slice(colon + 1, at),
        version: server.package.slice(at + 1),
      };
    }
  }
  if (server.url !== undefined && server.package === undefined) {
    try {
      const parsed = new URL(server.url);
      if (
        parsed.protocol === "https:" &&
        parsed.username === "" &&
        parsed.password === ""
      ) {
        return { kind: "url", origin: parsed.origin };
      }
    } catch {
      // Invalid addresses are already classified by planServerOffers.
    }
  }
  return { kind: "none" };
}

function addressNodes(label: string, value: Address): ViewNode[] {
  if (value.kind === "package") {
    return [
      el("dt", {}, `${label} package`),
      el("dd", {}, el("code", {}, clean(value.name))),
      el("dt", {}, `${label} version`),
      el("dd", {}, el("code", {}, clean(value.version))),
    ];
  }
  if (value.kind === "url") {
    return [
      el("dt", {}, `${label} HTTPS origin`),
      el("dd", {}, el("code", {}, clean(value.origin))),
    ];
  }
  return [
    el("dt", {}, `${label} address`),
    el("dd", {}, "Addressless local server (no package or HTTPS address)."),
  ];
}

function statusFor(
  plan: ServerPlan,
  requested: OfferServer,
  local: readonly KnownServer[],
): string {
  if (plan.offers.some((offer) => offer.server === requested.server)) {
    return "No known server with this name; this server is offered separately.";
  }
  if (plan.blocked.some((entry) => entry.server === requested.server)) {
    return "Blocked by the existing server offer decision.";
  }
  const localNamed = local.filter((entry) => entry.server === requested.server);
  if (localNamed.length === 0) return "No known server with this name.";
  const wanted = address(requested);
  if (
    wanted.kind !== "none" &&
    localNamed.some((entry) => {
      const known = address(entry);
      if (known.kind !== wanted.kind) return false;
      if (known.kind === "package" && wanted.kind === "package") {
        return known.name === wanted.name && known.version === wanted.version;
      }
      return (
        known.kind === "url" &&
        wanted.kind === "url" &&
        known.origin === wanted.origin
      );
    })
  ) {
    return "Exact address match; already present.";
  }
  if (wanted.kind === "none" && localNamed.length > 0) {
    return "Addressless local server is already known by name.";
  }
  return "A server with this name is known at a different address.";
}

/** Build a read-only comparison section; choices only annotate rows and never filter them. */
export function serverOfferAddressComparison(
  plan: ServerPlan,
  requested: readonly OfferServer[],
  known: readonly KnownServer[],
  choices: readonly ServerOfferChoice[] = [],
): ViewNode {
  const rows = requested.map((entry) => {
    const requestedAddress = address(entry);
    const localEntries = known.filter((local) => local.server === entry.server);
    const offerIndex = plan.offers.findIndex(
      (offer) => offer.server === entry.server,
    );
    const selected = choices.find(
      (choice) => choice.index === offerIndex && choice.server === entry.server,
    );
    const children: ViewNode[] = [
      el("h3", {}, clean(entry.server)),
      el("p", {}, statusFor(plan, entry, known)),
    ];
    if (localEntries.length === 0) {
      children.push(
        el("dt", {}, "Known server"),
        el("dd", {}, "No local server with this name."),
      );
    } else {
      localEntries.forEach((local, localIndex) => {
        const prefix =
          localEntries.length > 1 ? `Known ${localIndex + 1}` : "Known";
        children.push(...addressNodes(prefix, address(local)));
      });
    }
    children.push(...addressNodes("Requested", requestedAddress));
    children.push(
      el("dt", {}, "Affected tools"),
      el(
        "dd",
        {},
        entry.tools.length === 0
          ? "None listed."
          : entry.tools.map((tool) => clean(tool.name)).join(", "),
      ),
    );
    if (offerIndex >= 0) {
      const proposed = selected?.decision ?? "unanswered";
      const decision =
        proposed === "refuse"
          ? "Do not add"
          : proposed === "add"
            ? "Propose adding"
            : "Unanswered";
      children.push(el("p", {}, `Current proposed choice: ${decision}.`));
    }
    return el("li", {}, el("dl", {}, ...children));
  });

  return el(
    "section",
    {},
    el("h2", {}, "Server address comparison"),
    el(
      "p",
      {},
      "Read-only comparison from the offer plan and supplied local inventory. No server is contacted or changed.",
    ),
    rows.length === 0
      ? el("p", {}, "No requested servers to compare.")
      : el("ul", {}, ...rows),
  );
}

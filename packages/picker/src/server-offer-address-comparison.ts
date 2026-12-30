/** Read-only comparison of requested tool server addresses with local inventory. */

import type {
  KnownServer,
  OfferServer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import beltSchema from "../../core/src/belt.schema.json" with { type: "json" };
import type { ServerOfferChoice } from "./server-offer-details.ts";
import { el, type ViewNode } from "./picker-view.ts";

type Address =
  | {
      readonly kind: "package";
      readonly ecosystem: "npm" | "oci";
      readonly name: string;
      readonly version: string;
    }
  | { readonly kind: "url"; readonly href: string; readonly display: string }
  | { readonly kind: "invalid" }
  | { readonly kind: "none" };

const packageField = beltSchema.$defs.toolServer.properties.package;
const urlField = beltSchema.$defs.toolServer.properties.url;
const packagePattern = new RegExp(packageField.pattern);
const urlPattern = new RegExp(urlField.pattern);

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
    if (
      server.package.length > packageField.maxLength ||
      !packagePattern.test(server.package)
    )
      return { kind: "invalid" };
    const colon = server.package.indexOf(":");
    const at = server.package.lastIndexOf("@");
    if (colon > 0 && at > colon + 1 && at < server.package.length - 1) {
      return {
        kind: "package",
        ecosystem: server.package.slice(0, colon) as "npm" | "oci",
        name: server.package.slice(colon + 1, at),
        version: server.package.slice(at + 1),
      };
    }
    return { kind: "invalid" };
  }
  if (server.url !== undefined && server.package === undefined) {
    if (
      server.url.length > urlField.maxLength ||
      !urlPattern.test(server.url)
    ) {
      return { kind: "invalid" };
    }
    try {
      const parsed = new URL(server.url);
      if (
        parsed.protocol === "https:" &&
        parsed.username === "" &&
        parsed.password === "" &&
        parsed.host !== ""
      ) {
        return {
          kind: "url",
          href: parsed.href,
          display: `${parsed.origin}${parsed.pathname}`,
        };
      }
    } catch {
      return { kind: "invalid" };
    }
    return { kind: "invalid" };
  }
  if (server.package !== undefined || server.url !== undefined)
    return { kind: "invalid" };
  return { kind: "none" };
}

function addressNodes(label: string, value: Address): ViewNode[] {
  if (value.kind === "package") {
    return [
      el("dt", {}, `${label} package`),
      el("dd", {}, el("code", {}, clean(`${value.ecosystem}:${value.name}`))),
      el("dt", {}, `${label} version`),
      el("dd", {}, el("code", {}, clean(value.version))),
    ];
  }
  if (value.kind === "url") {
    return [
      el("dt", {}, `${label} HTTPS address`),
      el("dd", {}, el("code", {}, clean(value.display))),
    ];
  }
  if (value.kind === "invalid") {
    return [
      el("dt", {}, `${label} address`),
      el("dd", {}, "Invalid package or HTTPS address."),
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
    const blocked = plan.blocked.find(
      (entry) => entry.server === requested.server,
    );
    switch (blocked?.reason) {
      case "bad-address":
        return "Blocked: the supplied package or HTTPS address is invalid.";
      case "no-address":
        return "Blocked: no package or HTTPS address was supplied.";
      case "name-in-use":
        return "Blocked: a server with this name is already present at a different address.";
    }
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
        return (
          known.ecosystem === wanted.ecosystem &&
          known.name === wanted.name &&
          known.version === wanted.version
        );
      }
      return (
        known.kind === "url" &&
        wanted.kind === "url" &&
        known.href === wanted.href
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
      (choice) =>
        choice.index === offerIndex &&
        choice.server === entry.server &&
        choice.kind === plan.offers[offerIndex]?.kind,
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

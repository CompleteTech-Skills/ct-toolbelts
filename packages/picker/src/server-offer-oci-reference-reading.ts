/** Read-only OCI image reference breakdown for offline missing-server review. */

import beltSchema from "../../core/src/belt.schema.json" with { type: "json" };
import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  serverOfferDetailsView,
  type ServerOfferDetailsOptions,
} from "./server-offer-details.ts";

export type OciReferenceParseResult =
  | {
      readonly ok: true;
      readonly declaration: string;
      readonly image: string;
      readonly versionTag: string;
      readonly imageReference: string;
    }
  | {
      readonly ok: false;
      readonly declaration: string;
      readonly reason: string;
    };

const packageSchema = beltSchema.$defs.toolServer.properties.package;
const packagePattern = new RegExp(packageSchema.pattern);
const packageMaxLength = packageSchema.maxLength;
const ociTagMaxLength = 128;

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function unsupportedReason(declaration: string): string {
  if (!declaration.startsWith("oci:")) {
    return "Not an OCI declaration; expected the oci: prefix.";
  }
  if (declaration.length > packageMaxLength) {
    return `Exceeds the ${packageMaxLength}-character package declaration limit.`;
  }
  const rest = declaration.slice("oci:".length);
  const at = rest.lastIndexOf("@");
  if (at <= 0 || at === rest.length - 1) {
    return "Expected oci:<image>@<version> with both an image name and an exact SemVer tag.";
  }
  const tag = rest.slice(at + 1);
  if (tag.includes("+")) {
    return "Build metadata (+) is not allowed in an OCI tag.";
  }
  if (tag.length > ociTagMaxLength) {
    return `OCI version tag exceeds the ${ociTagMaxLength}-character limit.`;
  }
  return "Declaration does not match the exact oci:<image>@<version> SemVer format from docs/belt-format.md.";
}

/** Parse an exact oci:<image>@<version> declaration offline without registry access. */
export function parseOciPackageReference(
  declaration: string,
): OciReferenceParseResult {
  if (typeof declaration !== "string") {
    return {
      ok: false,
      declaration: "",
      reason: "Declaration must be a string.",
    };
  }
  if (
    !declaration.startsWith("oci:") ||
    declaration.length > packageMaxLength ||
    !packagePattern.test(declaration)
  ) {
    return {
      ok: false,
      declaration,
      reason: unsupportedReason(declaration),
    };
  }
  const rest = declaration.slice("oci:".length);
  const at = rest.lastIndexOf("@");
  if (at <= 0 || at === rest.length - 1) {
    return {
      ok: false,
      declaration,
      reason: unsupportedReason(declaration),
    };
  }
  const image = rest.slice(0, at);
  const versionTag = rest.slice(at + 1);
  return {
    ok: true,
    declaration,
    image,
    versionTag,
    imageReference: `${image}:${versionTag}`,
  };
}

function isOciOffer(
  offer: ServerOffer,
): offer is Extract<ServerOffer, { kind: "runs-program" }> {
  return (
    offer.kind === "runs-program" &&
    (offer.command[0] === "docker" || offer.package.startsWith("oci:"))
  );
}

function declarationForOciOffer(
  offer: Extract<ServerOffer, { kind: "runs-program" }>,
): string {
  if (offer.package.startsWith("oci:")) {
    if (offer.package.includes("@")) {
      return offer.package;
    }
    return `${offer.package}@${offer.version}`;
  }
  return `oci:${offer.package}@${offer.version}`;
}

function renderAffectedTools(tools: readonly string[]): ViewNode {
  if (tools.length === 0) {
    return el("p", {}, "Tools affected by declining: None listed.");
  }
  return el(
    "div",
    {},
    el("p", {}, "Tools affected by declining:"),
    el(
      "ul",
      {},
      ...tools.map((tool) => el("li", {}, el("code", {}, cleanText(tool)))),
    ),
  );
}

function renderOciOfferNode(
  offer: Extract<ServerOffer, { kind: "runs-program" }>,
  index: number,
): ViewNode {
  const declaration = declarationForOciOffer(offer);
  const parsed = parseOciPackageReference(declaration);

  if (!parsed.ok) {
    return el(
      "section",
      {},
      el("h3", {}, `Offer ${index + 1}: ${cleanText(offer.server)}`),
      el("p", {}, "Unsupported OCI declaration; no image reference mapped."),
      el(
        "dl",
        {},
        el("dt", {}, "Server"),
        el("dd", {}, cleanText(offer.server)),
        el("dt", {}, "Literal belt declaration"),
        el("dd", {}, el("code", {}, cleanText(declaration))),
        el("dt", {}, "Reason"),
        el("dd", {}, cleanText(parsed.reason)),
      ),
      renderAffectedTools(offer.tools),
    );
  }

  return el(
    "section",
    {},
    el("h3", {}, `Offer ${index + 1}: ${cleanText(offer.server)}`),
    el(
      "dl",
      {},
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(offer.server)),
      el("dt", {}, "Literal belt declaration"),
      el("dd", {}, el("code", {}, cleanText(parsed.declaration))),
      el("dt", {}, "Mapped image reference"),
      el("dd", {}, el("code", {}, cleanText(parsed.imageReference))),
      el("dt", {}, "Image name"),
      el("dd", {}, el("code", {}, cleanText(parsed.image))),
      el("dt", {}, "Version tag"),
      el("dd", {}, el("code", {}, cleanText(parsed.versionTag))),
    ),
    el(
      "p",
      {},
      "Note: OCI tags can be moved, so this movable version tag is not a content digest and does not establish identical image contents.",
    ),
    renderAffectedTools(offer.tools),
  );
}

/** Build a presentation-only section showing OCI declaration-to-image-reference mappings. */
export function serverOfferOciReferenceReading(plan: ServerPlan): ViewNode {
  const ociEntries: Array<{
    offer: Extract<ServerOffer, { kind: "runs-program" }>;
    index: number;
  }> = [];
  const otherEntries: Array<{ offer: ServerOffer; index: number }> = [];

  for (let index = 0; index < plan.offers.length; index += 1) {
    const offer = plan.offers[index];
    if (isOciOffer(offer)) {
      ociEntries.push({ offer, index });
    } else {
      otherEntries.push({ offer, index });
    }
  }

  const children: ViewNode[] = [
    el("h2", {}, "OCI image reference mappings"),
    el(
      "p",
      {},
      "Presentation only: shows how an exact oci:<image>@<version> declaration maps to <image>:<version> per docs/belt-format.md. No registry is contacted, no executable command is prepared, nothing is installed, and no credentials or permissions are requested.",
    ),
  ];

  if (ociEntries.length === 0) {
    children.push(el("p", {}, "No OCI package offers in this review."));
  } else {
    children.push(
      ...ociEntries.map(({ offer, index }) => renderOciOfferNode(offer, index)),
    );
  }

  if (otherEntries.length > 0) {
    children.push(
      el("h3", {}, "Non-OCI offers (no OCI image reference mapping)"),
      el(
        "ul",
        {},
        ...otherEntries.map(({ offer, index }) => {
          const originKind =
            offer.kind === "contacts-address" ? "HTTPS address" : "npm package";
          const toolText =
            offer.tools.length === 0
              ? "no tools listed"
              : `tools affected by declining: ${offer.tools.map((tool) => cleanText(tool)).join(", ")}`;
          return el(
            "li",
            {},
            `Offer ${index + 1}: `,
            el("strong", {}, cleanText(offer.server)),
            ` (${originKind}; ${toolText}).`,
          );
        }),
      ),
    );
  }

  return el("section", {}, ...children);
}

/** Compose serverOfferDetailsView with OCI image reference mappings without altering decisions. */
export function serverOfferDetailsWithOciReferencesView(
  plan: ServerPlan,
  options?: ServerOfferDetailsOptions,
): PickerView {
  const base = serverOfferDetailsView(plan, options);
  return {
    title: base.title,
    body: [...base.body, serverOfferOciReferenceReading(plan)],
    announcement: base.announcement,
  };
}

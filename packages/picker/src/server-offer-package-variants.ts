/** Read-only comparison distinguishing package version variants by prerelease and build metadata. */

import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  serverOfferSourceIdentity,
  type ServerOfferChoice,
  type ServerOfferDecision,
} from "./server-offer-details.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type PackageEcosystem = "npm" | "oci";

export type ParsedPackageVersion = {
  readonly literal: string;
  readonly core: string | null;
  readonly prerelease: string | null;
  readonly build: string | null;
  readonly parsed: boolean;
};

export type PackageVariantDifferenceKind =
  "build-metadata-only" | "prerelease-only" | "prerelease-and-build";

export type PackageVariantNote = {
  readonly core: string;
  readonly kind: PackageVariantDifferenceKind;
  readonly versions: readonly string[];
  readonly summary: string;
};

export type PackageVariantOfferEntry = {
  readonly offerIndex: number;
  readonly server: string;
  readonly ecosystem: PackageEcosystem;
  readonly packageName: string;
  readonly fullPackage: string;
  readonly version: string;
  readonly parsedVersion: ParsedPackageVersion;
  readonly command: readonly string[];
  readonly tools: readonly string[];
  readonly decision: ServerOfferDecision;
};

export type PackageVariantGroup = {
  readonly key: string;
  readonly ecosystem: PackageEcosystem;
  readonly packageName: string;
  readonly entries: readonly PackageVariantOfferEntry[];
  readonly distinctCores: readonly string[];
  readonly hasDifferentNumericCores: boolean;
  readonly hasRepeatedLiteralVersions: boolean;
  readonly variantNotes: readonly PackageVariantNote[];
};

export type HttpsVariantOfferEntry = {
  readonly offerIndex: number;
  readonly server: string;
  readonly url: string;
  readonly host: string;
  readonly tools: readonly string[];
  readonly decision: ServerOfferDecision;
};

export type BlockedVariantServerEntry = {
  readonly server: string;
  readonly reason: ServerPlan["blocked"][number]["reason"];
};

export type ServerOfferPackageVariantsReview = {
  readonly proposedOnly: true;
  readonly readOnly: true;
  readonly groups: readonly PackageVariantGroup[];
  readonly httpsOffers: readonly HttpsVariantOfferEntry[];
  readonly blocked: readonly BlockedVariantServerEntry[];
  readonly view: ViewElement;
};

const semverPattern =
  /^((?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))(?:-((?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

const blockedReasons = {
  "no-address": "No address or package supplied.",
  "bad-address": "Invalid address or package.",
  "name-in-use": "Name already in use for a different source.",
} satisfies Record<ServerPlan["blocked"][number]["reason"], string>;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function decisionLabel(decision: ServerOfferDecision): string {
  switch (decision) {
    case "add":
      return "Propose adding";
    case "refuse":
      return "Do not add";
    default:
      return "Unanswered";
  }
}

function resolveDecision(
  choices: readonly ServerOfferChoice[],
  index: number,
  offer: ServerOffer,
): ServerOfferDecision {
  const source = serverOfferSourceIdentity(offer);
  const match = choices.find(
    (entry) =>
      entry.index === index &&
      entry.server === offer.server &&
      entry.kind === offer.kind &&
      entry.source === source,
  );
  if (match?.decision === "add" || match?.decision === "refuse") {
    return match.decision;
  }
  return "unanswered";
}

function resolvePackageIdentity(
  offer: Extract<ServerOffer, { kind: "runs-program" }>,
): { ecosystem: PackageEcosystem; packageName: string } {
  if (offer.package.startsWith("oci:")) {
    return { ecosystem: "oci", packageName: offer.package.slice(4) };
  }
  if (offer.package.startsWith("npm:")) {
    return { ecosystem: "npm", packageName: offer.package.slice(4) };
  }
  const ecosystem: PackageEcosystem =
    offer.command[0] === "docker" ? "oci" : "npm";
  return { ecosystem, packageName: offer.package };
}

/** Split a SemVer literal into numeric core, prerelease, and build metadata while keeping the original text. */
export function parsePackageVersion(version: string): ParsedPackageVersion {
  const match = semverPattern.exec(version);
  if (match === null) {
    return {
      literal: version,
      core: null,
      prerelease: null,
      build: null,
      parsed: false,
    };
  }
  return {
    literal: version,
    core: match[1],
    prerelease: match[2] ?? null,
    build: match[3] ?? null,
    parsed: true,
  };
}

function buildVariantNote(
  core: string,
  cohort: readonly PackageVariantOfferEntry[],
): PackageVariantNote | null {
  const versions: string[] = [];
  const seenVersions = new Set<string>();
  const prereleases = new Set<string | null>();
  const builds = new Set<string | null>();

  for (const entry of cohort) {
    if (!seenVersions.has(entry.version)) {
      seenVersions.add(entry.version);
      versions.push(entry.version);
    }
    prereleases.add(entry.parsedVersion.prerelease);
    builds.add(entry.parsedVersion.build);
  }

  if (versions.length < 2) return null;

  const prereleaseDiffers = prereleases.size > 1;
  const buildDiffers = builds.size > 1;
  if (!prereleaseDiffers && !buildDiffers) return null;

  const hasNoPrerelease = prereleases.has(null);
  const hasPrerelease = [...prereleases].some((value) => value !== null);
  const listedVersions = versions.map(cleanText).join(", ");
  const cleanCore = cleanText(core);

  if (prereleaseDiffers && buildDiffers) {
    const prereleaseDetail =
      hasNoPrerelease && hasPrerelease
        ? "prerelease identifiers (including prerelease versus no prerelease suffix)"
        : "prerelease identifiers";
    return {
      core,
      kind: "prerelease-and-build",
      versions,
      summary: `Numeric core ${cleanCore} appears with different ${prereleaseDetail} and different build metadata (+...): ${listedVersions}. This note does not claim how these versions relate or behave.`,
    };
  }

  if (buildDiffers) {
    return {
      core,
      kind: "build-metadata-only",
      versions,
      summary: `Numeric core ${cleanCore} differs only in build metadata (+...): ${listedVersions}. This note does not claim how these versions relate or behave.`,
    };
  }

  const prereleaseDetail =
    hasNoPrerelease && hasPrerelease
      ? "prerelease identifiers (prerelease versus no prerelease suffix)"
      : "prerelease identifiers";
  return {
    core,
    kind: "prerelease-only",
    versions,
    summary: `Numeric core ${cleanCore} differs only in ${prereleaseDetail}: ${listedVersions}. This note does not claim how these versions relate or behave.`,
  };
}

function renderTable(
  heading: string,
  columns: readonly string[],
  rows: readonly ViewNode[],
): ViewElement {
  return el(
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
  );
}

function renderGroupSection(group: PackageVariantGroup): ViewElement {
  const heading = cleanText(group.key);
  const notices: ViewNode[] = [];

  for (const note of group.variantNotes) {
    notices.push(el("li", {}, note.summary));
  }
  if (group.hasDifferentNumericCores) {
    notices.push(
      el(
        "li",
        {},
        `Multiple numeric cores are listed (${group.distinctCores.map(cleanText).join(", ")}). Each offer stays separate.`,
      ),
    );
  }
  if (group.hasRepeatedLiteralVersions) {
    notices.push(
      el(
        "li",
        {},
        "Two or more offers use a repeated exact literal version string and remain listed separately by server name.",
      ),
    );
  }
  if (group.entries.some((entry) => !entry.parsedVersion.parsed)) {
    notices.push(
      el(
        "li",
        {},
        "One or more version strings do not follow core, prerelease, and build metadata syntax and are shown literally.",
      ),
    );
  }

  const rows = group.entries.map((entry) => {
    const parsed = entry.parsedVersion;
    const parts = parsed.parsed
      ? `Core ${cleanText(parsed.core ?? "")}; prerelease ${parsed.prerelease === null ? "none" : cleanText(parsed.prerelease)}; build ${parsed.build === null ? "none" : cleanText(parsed.build)}`
      : "Unparsed literal version";
    return el(
      "tr",
      {},
      el(
        "th",
        { scope: "row" },
        `${entry.offerIndex + 1}. ${cleanText(entry.server)}`,
      ),
      el("td", {}, el("code", {}, cleanText(entry.version))),
      el("td", {}, parts),
      el("td", {}, el("code", {}, cleanText(entry.command.join(" ")))),
      el("td", {}, entry.tools.map(cleanText).join(", ") || "None listed"),
      el("td", {}, decisionLabel(entry.decision)),
    );
  });

  const children: ViewNode[] = [
    el("h3", {}, heading),
    el(
      "p",
      {},
      `Ecosystem: ${group.ecosystem}. Exact package name: `,
      el("code", {}, cleanText(group.packageName)),
      ".",
    ),
  ];
  if (notices.length > 0) {
    children.push(el("ul", {}, ...notices));
  }
  children.push(
    renderTable(
      heading,
      [
        "Offer and server",
        "Exact version",
        "Version parts",
        "Proposed command",
        "Affected tools",
        "Current choice",
      ],
      rows,
    ),
  );
  return el("section", {}, ...children);
}

/** Build a read-only package version variant comparison without side effects or defaults to add. */
export function reviewServerOfferPackageVariants(
  plan: ServerPlan,
  choices: readonly ServerOfferChoice[] = [],
): ServerOfferPackageVariantsReview {
  const buckets = new Map<
    string,
    {
      ecosystem: PackageEcosystem;
      packageName: string;
      entries: PackageVariantOfferEntry[];
    }
  >();
  const httpsOffers: HttpsVariantOfferEntry[] = [];

  for (let index = 0; index < plan.offers.length; index += 1) {
    const offer = plan.offers[index];
    const decision = resolveDecision(choices, index, offer);

    if (offer.kind === "contacts-address") {
      httpsOffers.push({
        offerIndex: index,
        server: offer.server,
        url: offer.url,
        host: offer.host,
        tools: [...offer.tools],
        decision,
      });
      continue;
    }

    const { ecosystem, packageName } = resolvePackageIdentity(offer);
    const key = `${ecosystem}:${packageName}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = { ecosystem, packageName, entries: [] };
      buckets.set(key, bucket);
    }

    bucket.entries.push({
      offerIndex: index,
      server: offer.server,
      ecosystem,
      packageName,
      fullPackage: key,
      version: offer.version,
      parsedVersion: parsePackageVersion(offer.version),
      command: [...offer.command],
      tools: [...offer.tools],
      decision,
    });
  }

  const groups: PackageVariantGroup[] = [];
  for (const [key, bucket] of buckets.entries()) {
    const coreBuckets = new Map<string, PackageVariantOfferEntry[]>();
    const literalCounts = new Map<string, number>();

    for (const entry of bucket.entries) {
      literalCounts.set(
        entry.version,
        (literalCounts.get(entry.version) ?? 0) + 1,
      );
      if (entry.parsedVersion.core !== null) {
        let cohort = coreBuckets.get(entry.parsedVersion.core);
        if (cohort === undefined) {
          cohort = [];
          coreBuckets.set(entry.parsedVersion.core, cohort);
        }
        cohort.push(entry);
      }
    }

    const distinctCores = [...coreBuckets.keys()];
    const variantNotes: PackageVariantNote[] = [];
    for (const [core, cohort] of coreBuckets.entries()) {
      const note = buildVariantNote(core, cohort);
      if (note !== null) {
        variantNotes.push(note);
      }
    }

    groups.push({
      key,
      ecosystem: bucket.ecosystem,
      packageName: bucket.packageName,
      entries: bucket.entries,
      distinctCores,
      hasDifferentNumericCores: distinctCores.length > 1,
      hasRepeatedLiteralVersions: [...literalCounts.values()].some(
        (count) => count > 1,
      ),
      variantNotes,
    });
  }

  const blocked: BlockedVariantServerEntry[] = plan.blocked.map((entry) => ({
    server: entry.server,
    reason: entry.reason,
  }));

  const sections: ViewNode[] = [
    el("h2", {}, "Package version variants"),
    el(
      "p",
      {},
      "Read-only comparison grouped by ecosystem and exact package name. Nothing is contacted, configured, installed, or executed here, and no keys are requested. Each server needs separate approval; refusing or leaving one offer unanswered leaves the remaining offers independent.",
    ),
  ];

  if (groups.length === 0) {
    sections.push(el("p", {}, "No package server offers in this plan."));
  } else {
    sections.push(...groups.map(renderGroupSection));
  }

  if (httpsOffers.length > 0) {
    const httpsRows = httpsOffers.map((entry) =>
      el(
        "tr",
        {},
        el(
          "th",
          { scope: "row" },
          `${entry.offerIndex + 1}. ${cleanText(entry.server)}`,
        ),
        el("td", {}, el("code", {}, cleanText(entry.url))),
        el("td", {}, entry.tools.map(cleanText).join(", ") || "None listed"),
        el("td", {}, decisionLabel(entry.decision)),
      ),
    );
    sections.push(
      el(
        "section",
        {},
        el("h3", {}, "HTTPS server offers"),
        renderTable(
          "HTTPS server offers",
          [
            "Offer and server",
            "HTTPS address",
            "Affected tools",
            "Current choice",
          ],
          httpsRows,
        ),
      ),
    );
  }

  if (blocked.length > 0) {
    sections.push(
      el(
        "section",
        {},
        el("h3", {}, "Blocked servers"),
        el(
          "ul",
          {},
          ...blocked.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, cleanText(entry.server)),
              " — ",
              blockedReasons[entry.reason],
            ),
          ),
        ),
      ),
    );
  }

  return {
    proposedOnly: true,
    readOnly: true,
    groups,
    httpsOffers,
    blocked,
    view: el("section", {}, ...sections),
  };
}

/** Render the read-only package version variant comparison section for a ServerPlan. */
export function serverOfferPackageVariantsSection(
  plan: ServerPlan,
  choices: readonly ServerOfferChoice[] = [],
): ViewElement {
  return reviewServerOfferPackageVariants(plan, choices).view;
}

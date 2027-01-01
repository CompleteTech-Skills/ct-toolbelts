/** Read-only review section distinguishing npm server offers by scope, name, and version. */

import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type PackageScopeDecision = "add" | "refuse" | "unanswered";

export type ServerOfferPackageScopeOptions = {
  /** Optional per-offer proposed decisions indexed by position in plan.offers. */
  readonly decisions?: readonly (PackageScopeDecision | undefined)[];
};

export type ParsedNpmPackage = {
  readonly scope: string | null;
  readonly name: string;
  readonly fullName: string;
  readonly scoped: boolean;
};

export type NpmPackageOfferEntry = {
  readonly offerIndex: number;
  readonly server: string;
  readonly rawPackage: string;
  readonly parsed: ParsedNpmPackage;
  readonly version: string;
  readonly command: readonly string[];
  readonly tools: readonly string[];
  readonly repeatedToolNames: readonly string[];
  readonly decision: PackageScopeDecision;
};

export type NpmNamesakeGroup = {
  readonly shortName: string;
  readonly scopedEntries: readonly NpmPackageOfferEntry[];
  readonly unscopedEntries: readonly NpmPackageOfferEntry[];
  readonly hasMultipleScopes: boolean;
  readonly hasScopedAndUnscoped: boolean;
  readonly hasMultipleVersions: boolean;
};

export type NonNpmProgramOfferEntry = {
  readonly offerIndex: number;
  readonly server: string;
  readonly rawPackage: string;
  readonly version: string;
  readonly command: readonly string[];
  readonly tools: readonly string[];
  readonly repeatedToolNames: readonly string[];
  readonly decision: PackageScopeDecision;
};

export type HttpsOfferEntry = {
  readonly offerIndex: number;
  readonly server: string;
  readonly url: string;
  readonly host: string;
  readonly tools: readonly string[];
  readonly repeatedToolNames: readonly string[];
  readonly decision: PackageScopeDecision;
};

export type BlockedServerEntry = {
  readonly server: string;
  readonly reason: ServerPlan["blocked"][number]["reason"];
};

export type ServerOfferPackageScopeReview = {
  readonly proposedOnly: true;
  readonly groups: readonly NpmNamesakeGroup[];
  readonly otherProgramOffers: readonly NonNpmProgramOfferEntry[];
  readonly httpsOffers: readonly HttpsOfferEntry[];
  readonly blocked: readonly BlockedServerEntry[];
  readonly view: ViewNode;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function normalizeDecision(value: unknown): PackageScopeDecision {
  if (value === "add" || value === "refuse" || value === "unanswered") {
    return value;
  }
  return "unanswered";
}

function findRepeatedTools(tools: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    counts.set(tool, (counts.get(tool) ?? 0) + 1);
  }
  const repeated: string[] = [];
  for (const [tool, count] of counts.entries()) {
    if (count > 1) repeated.push(tool);
  }
  return repeated;
}

function isNpmOffer(
  offer: Extract<ServerOffer, { kind: "runs-program" }>,
): boolean {
  if (offer.package.startsWith("oci:")) return false;
  if (offer.package.startsWith("npm:")) return true;
  if (offer.command[0] === "docker") return false;
  return true;
}

/** Parse an npm package identifier into its optional scope and short name. */
export function parseNpmPackageName(rawPackage: string): ParsedNpmPackage {
  const withoutPrefix = rawPackage.startsWith("npm:")
    ? rawPackage.slice(4)
    : rawPackage;

  if (withoutPrefix.startsWith("@")) {
    const slash = withoutPrefix.indexOf("/");
    if (slash > 1 && slash < withoutPrefix.length - 1) {
      return {
        scope: withoutPrefix.slice(0, slash),
        name: withoutPrefix.slice(slash + 1),
        fullName: withoutPrefix,
        scoped: true,
      };
    }
  }

  return {
    scope: null,
    name: withoutPrefix,
    fullName: withoutPrefix,
    scoped: false,
  };
}

function decisionText(decision: PackageScopeDecision): string {
  switch (decision) {
    case "add":
      return "Proposed to add (not installed or approved)";
    case "refuse":
      return "Declined (this offer will not be added)";
    default:
      return "Unanswered (waiting for a decision)";
  }
}

function blockedReasonText(reason: BlockedServerEntry["reason"]): string {
  switch (reason) {
    case "no-address":
      return "Blocked: no package or HTTPS address was provided.";
    case "name-in-use":
      return "Blocked: another server already uses this name with a different address.";
    case "bad-address":
      return "Blocked: the supplied package or HTTPS address is invalid or ambiguous.";
  }
}

function renderCommand(command: readonly string[]): ViewNode {
  if (command.length === 0) {
    return el("p", {}, "Proposed command: none supplied.");
  }
  return el(
    "div",
    {},
    el(
      "p",
      {},
      "Proposed command (shown as inert text only; nothing is run or installed):",
    ),
    el(
      "ol",
      {},
      ...command.map((part, partIndex) =>
        el(
          "li",
          {},
          partIndex === 0 ? "Executable: " : `Argument ${partIndex}: `,
          el("code", {}, cleanText(part)),
        ),
      ),
    ),
  );
}

function renderToolsImpact(
  tools: readonly string[],
  repeatedToolNames: readonly string[],
  decision: PackageScopeDecision,
  offerLabel: string,
): ViewNode {
  const headingText =
    decision === "refuse"
      ? `Tools affected by declining ${cleanText(offerLabel)} (declined):`
      : `Tools affected if you decline ${cleanText(offerLabel)}:`;

  if (tools.length === 0) {
    return el("div", {}, el("p", {}, headingText), el("p", {}, "None listed."));
  }

  const countNote =
    repeatedToolNames.length > 0
      ? ` (${tools.length} listed, including repeated tool ${repeatedToolNames.length === 1 ? "name" : "names"}: ${repeatedToolNames.map(cleanText).join(", ")})`
      : "";

  return el(
    "div",
    {},
    el("p", {}, headingText, countNote),
    el(
      "ul",
      {},
      ...tools.map((tool) => el("li", {}, el("code", {}, cleanText(tool)))),
    ),
  );
}

function renderNpmEntry(entry: NpmPackageOfferEntry): ViewNode {
  const scopeLabel = entry.parsed.scoped
    ? `${entry.parsed.scope} (namespace only; not publisher verification)`
    : "None (unscoped package)";
  const offerLabel = `offer ${entry.offerIndex + 1} (${entry.server}: ${entry.parsed.fullName}@${entry.version})`;

  return el(
    "section",
    {},
    el(
      "h4",
      {},
      `Offer ${entry.offerIndex + 1}: ${cleanText(entry.server)} — `,
      el("code", {}, cleanText(`${entry.parsed.fullName}@${entry.version}`)),
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Server label"),
      el("dd", {}, cleanText(entry.server)),
      el("dt", {}, "Scope"),
      el("dd", {}, cleanText(scopeLabel)),
      el("dt", {}, "Package name"),
      el("dd", {}, el("code", {}, cleanText(entry.parsed.name))),
      el("dt", {}, "Full package"),
      el("dd", {}, el("code", {}, cleanText(entry.parsed.fullName))),
      el("dt", {}, "Exact version"),
      el("dd", {}, el("code", {}, cleanText(entry.version))),
      el("dt", {}, "Current status"),
      el("dd", {}, decisionText(entry.decision)),
    ),
    renderCommand(entry.command),
    renderToolsImpact(
      entry.tools,
      entry.repeatedToolNames,
      entry.decision,
      offerLabel,
    ),
  );
}

function renderNamesakeGroup(group: NpmNamesakeGroup): ViewNode {
  const notes: string[] = [];
  if (group.hasMultipleScopes) {
    notes.push("Multiple scopes share this short package name.");
  }
  if (group.hasScopedAndUnscoped) {
    notes.push(
      "An unscoped package shares this short name and is listed separately from scoped packages.",
    );
  }
  if (group.hasMultipleVersions) {
    notes.push("Multiple versions are proposed and listed separately.");
  }
  notes.push(
    "A scope does not verify the publisher; review each full scope, name, exact version, and proposed command.",
  );

  const children: ViewNode[] = [
    el(
      "h3",
      {},
      "Short package name: ",
      el("code", {}, cleanText(group.shortName)),
    ),
    el("p", {}, notes.join(" ")),
  ];

  if (group.scopedEntries.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, "Scoped npm packages"),
        ...group.scopedEntries.map(renderNpmEntry),
      ),
    );
  }

  if (group.unscopedEntries.length > 0) {
    children.push(
      el(
        "section",
        {},
        el("h4", {}, "Unscoped npm package (separate from scoped namesakes)"),
        ...group.unscopedEntries.map(renderNpmEntry),
      ),
    );
  }

  return el("section", {}, ...children);
}

function renderOtherProgramSection(
  entries: readonly NonNpmProgramOfferEntry[],
): ViewNode | null {
  if (entries.length === 0) return null;
  return el(
    "section",
    {},
    el("h3", {}, "Other program package offers"),
    ...entries.map((entry) => {
      const offerLabel = `offer ${entry.offerIndex + 1} (${entry.server}: ${entry.rawPackage}@${entry.version})`;
      return el(
        "section",
        {},
        el(
          "h4",
          {},
          `Offer ${entry.offerIndex + 1}: ${cleanText(entry.server)} — `,
          el("code", {}, cleanText(`${entry.rawPackage}@${entry.version}`)),
        ),
        el(
          "dl",
          {},
          el("dt", {}, "Server label"),
          el("dd", {}, cleanText(entry.server)),
          el("dt", {}, "Package"),
          el("dd", {}, el("code", {}, cleanText(entry.rawPackage))),
          el("dt", {}, "Exact version"),
          el("dd", {}, el("code", {}, cleanText(entry.version))),
          el("dt", {}, "Current status"),
          el("dd", {}, decisionText(entry.decision)),
        ),
        renderCommand(entry.command),
        renderToolsImpact(
          entry.tools,
          entry.repeatedToolNames,
          entry.decision,
          offerLabel,
        ),
      );
    }),
  );
}

function renderHttpsSection(entries: readonly HttpsOfferEntry[]): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, "HTTPS server offers (no command suggested)"),
    entries.length === 0
      ? el("p", {}, "None.")
      : el(
          "div",
          {},
          ...entries.map((entry) => {
            const offerLabel = `offer ${entry.offerIndex + 1} (${entry.server}: ${entry.url})`;
            return el(
              "section",
              {},
              el(
                "h4",
                {},
                `Offer ${entry.offerIndex + 1}: ${cleanText(entry.server)}`,
              ),
              el(
                "dl",
                {},
                el("dt", {}, "Server label"),
                el("dd", {}, cleanText(entry.server)),
                el("dt", {}, "HTTPS address"),
                el("dd", {}, el("code", {}, cleanText(entry.url))),
                el("dt", {}, "Host"),
                el("dd", {}, el("code", {}, cleanText(entry.host))),
                el("dt", {}, "Current status"),
                el("dd", {}, decisionText(entry.decision)),
              ),
              el("p", {}, "No local command is suggested for HTTPS servers."),
              renderToolsImpact(
                entry.tools,
                entry.repeatedToolNames,
                entry.decision,
                offerLabel,
              ),
            );
          }),
        ),
  );
}

function renderBlockedSection(
  entries: readonly BlockedServerEntry[],
): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, "Blocked servers (no command suggested)"),
    entries.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...entries.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, cleanText(entry.server)),
              ": ",
              blockedReasonText(entry.reason),
              " No command is suggested.",
            ),
          ),
        ),
  );
}

/** Analyze a ServerPlan to distinguish npm offers by scope, name, and version without side effects. */
export function reviewServerOfferPackageScopes(
  plan: ServerPlan,
  options?: ServerOfferPackageScopeOptions,
): ServerOfferPackageScopeReview {
  const decisions = options?.decisions ?? [];
  const grouped = new Map<
    string,
    {
      scopedEntries: NpmPackageOfferEntry[];
      unscopedEntries: NpmPackageOfferEntry[];
    }
  >();
  const otherProgramOffers: NonNpmProgramOfferEntry[] = [];
  const httpsOffers: HttpsOfferEntry[] = [];

  for (let index = 0; index < plan.offers.length; index += 1) {
    const offer = plan.offers[index];
    const decision = normalizeDecision(decisions[index]);
    const repeatedToolNames = findRepeatedTools(offer.tools);

    if (offer.kind === "contacts-address") {
      httpsOffers.push({
        offerIndex: index,
        server: offer.server,
        url: offer.url,
        host: offer.host,
        tools: [...offer.tools],
        repeatedToolNames,
        decision,
      });
      continue;
    }

    if (!isNpmOffer(offer)) {
      otherProgramOffers.push({
        offerIndex: index,
        server: offer.server,
        rawPackage: offer.package,
        version: offer.version,
        command: [...offer.command],
        tools: [...offer.tools],
        repeatedToolNames,
        decision,
      });
      continue;
    }

    const parsed = parseNpmPackageName(offer.package);
    const entry: NpmPackageOfferEntry = {
      offerIndex: index,
      server: offer.server,
      rawPackage: offer.package,
      parsed,
      version: offer.version,
      command: [...offer.command],
      tools: [...offer.tools],
      repeatedToolNames,
      decision,
    };

    let bucket = grouped.get(parsed.name);
    if (bucket === undefined) {
      bucket = { scopedEntries: [], unscopedEntries: [] };
      grouped.set(parsed.name, bucket);
    }
    if (parsed.scoped) {
      bucket.scopedEntries.push(entry);
    } else {
      bucket.unscopedEntries.push(entry);
    }
  }

  const groups: NpmNamesakeGroup[] = [];
  for (const [shortName, bucket] of grouped.entries()) {
    const distinctScopes = new Set(
      bucket.scopedEntries.map((entry) => entry.parsed.scope),
    );
    const allEntries = [...bucket.scopedEntries, ...bucket.unscopedEntries];
    const distinctVersions = new Set(allEntries.map((entry) => entry.version));
    groups.push({
      shortName,
      scopedEntries: bucket.scopedEntries,
      unscopedEntries: bucket.unscopedEntries,
      hasMultipleScopes: distinctScopes.size > 1,
      hasScopedAndUnscoped:
        bucket.scopedEntries.length > 0 && bucket.unscopedEntries.length > 0,
      hasMultipleVersions: distinctVersions.size > 1,
    });
  }

  const blocked: BlockedServerEntry[] = plan.blocked.map((entry) => ({
    server: entry.server,
    reason: entry.reason,
  }));

  const body: ViewNode[] = [
    el("h2", {}, "Proposed npm package scopes"),
    el(
      "p",
      {},
      "Read-only review text. An npm scope is only a namespace and does not verify the publisher. Nothing is installed, started, contacted, saved, or changed here, and no credentials are requested.",
    ),
  ];

  if (groups.length === 0) {
    body.push(el("p", {}, "No npm server package offers in this plan."));
  } else {
    body.push(...groups.map(renderNamesakeGroup));
  }

  const otherSection = renderOtherProgramSection(otherProgramOffers);
  if (otherSection !== null) body.push(otherSection);

  body.push(renderHttpsSection(httpsOffers), renderBlockedSection(blocked));

  return {
    proposedOnly: true,
    groups,
    otherProgramOffers,
    httpsOffers,
    blocked,
    view: el("section", {}, ...body),
  };
}

/** Build the accessible, read-only ViewNode section directly from a ServerPlan. */
export function serverOfferPackageScopeSection(
  plan: ServerPlan,
  options?: ServerOfferPackageScopeOptions,
): ViewNode {
  return reviewServerOfferPackageScopes(plan, options).view;
}

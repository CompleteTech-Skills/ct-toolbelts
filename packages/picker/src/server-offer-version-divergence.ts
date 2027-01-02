/** Read-only comparison of explicit reviewed package rows and missing-server draft choices. */

import type {
  OfferServer,
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  serverOfferDetailsView,
  type ServerOfferChoice,
  type ServerOfferDecision,
} from "./server-offer-details.ts";
import { serverOfferSourceIdentity } from "./server-offer-details.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ReviewedPackageRow = OfferServer;

export type VersionDivergenceEntry = {
  readonly server: string;
  readonly version: string;
  readonly tools: readonly string[];
};

export type PackageVersionDivergenceGroup = {
  readonly ecosystem: "npm" | "oci";
  readonly packageName: string;
  readonly existingVersions: readonly {
    readonly version: string;
    readonly servers: readonly string[];
    readonly tools: readonly string[];
  }[];
  readonly representedOffers: readonly VersionDivergenceEntry[];
  readonly additions: readonly VersionDivergenceEntry[];
  readonly otherOffers: readonly {
    readonly server: string;
    readonly version: string;
    readonly decision: ServerOfferDecision;
    readonly tools: readonly string[];
  }[];
};

export type ServerOfferVersionDivergenceResult =
  | {
      readonly status: "proposed";
      readonly proposedOnly: true;
      readonly groups: readonly PackageVersionDivergenceGroup[];
      readonly present: readonly VersionDivergenceEntry[];
      readonly refused: readonly VersionDivergenceEntry[];
      readonly unanswered: readonly VersionDivergenceEntry[];
      readonly https: readonly {
        readonly server: string;
        readonly url: string;
        readonly tools: readonly string[];
        readonly decision: ServerOfferDecision;
      }[];
      readonly view: PickerView;
    }
  | {
      readonly status: "invalid";
      readonly proposedOnly: true;
      readonly message: string;
      readonly view: PickerView;
    };

type Coordinate = {
  ecosystem: "npm" | "oci";
  packageName: string;
  version: string;
};
type PackageGroupBuilder = {
  ecosystem: Coordinate["ecosystem"];
  packageName: string;
  existing: Map<string, { servers: string[]; tools: string[] }>;
  offers: {
    offer: Extract<ServerOffer, { kind: "runs-program" }>;
    decision: ServerOfferDecision;
  }[];
};

const unsafeText =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const clean = (value: string) => value.replace(unsafeText, "");

function coordinate(row: { package?: string }): Coordinate | undefined {
  if (row.package === undefined) return undefined;
  const colon = row.package.indexOf(":");
  const at = row.package.lastIndexOf("@");
  if (colon < 1 || at <= colon + 1 || at === row.package.length - 1)
    return undefined;
  const ecosystem = row.package.slice(0, colon);
  if (ecosystem !== "npm" && ecosystem !== "oci") return undefined;
  return {
    ecosystem,
    packageName: row.package.slice(colon + 1, at),
    version: row.package.slice(at + 1),
  };
}

function key(ecosystem: Coordinate["ecosystem"], packageName: string): string {
  return JSON.stringify([ecosystem, packageName]);
}

function decisionMap(
  plan: ServerPlan,
  choices: readonly ServerOfferChoice[],
): Map<number, ServerOfferDecision> | undefined {
  if (choices.length !== plan.offers.length) return undefined;
  const result = new Map<number, ServerOfferDecision>();
  for (const choice of choices) {
    const offer = plan.offers[choice.index];
    if (
      offer === undefined ||
      !Number.isInteger(choice.index) ||
      result.has(choice.index) ||
      choice.server !== offer.server ||
      choice.kind !== offer.kind ||
      choice.source !== serverOfferSourceIdentity(offer) ||
      (choice.decision !== "add" &&
        choice.decision !== "refuse" &&
        choice.decision !== "unanswered")
    )
      return undefined;
    result.set(choice.index, choice.decision);
  }
  return result.size === plan.offers.length ? result : undefined;
}

function offerEntry(offer: ServerOffer): VersionDivergenceEntry {
  return {
    server: offer.server,
    version: offer.kind === "runs-program" ? offer.version : offer.url,
    tools: [...offer.tools],
  };
}

function textEntry(heading: string, entry: VersionDivergenceEntry): ViewNode {
  return el(
    "li",
    {},
    `${clean(heading)}: ${clean(entry.server)} — `,
    el("code", {}, clean(entry.version)),
    `; affected tools: ${entry.tools.map(clean).join(", ") || "none listed"}.`,
  );
}

/** Compare only explicit reviewed rows and validated per-offer draft choices. */
export function reviewServerOfferVersionDivergence(input: {
  readonly plan: ServerPlan;
  readonly choices: readonly ServerOfferChoice[];
  readonly reviewedRows: readonly ReviewedPackageRow[];
}): ServerOfferVersionDivergenceResult {
  const decisions = decisionMap(input.plan, input.choices);
  if (decisions === undefined) {
    const message =
      "Draft choices do not match this missing-server review. Submit the review again.";
    return {
      status: "invalid",
      proposedOnly: true,
      message,
      view: serverOfferDetailsView(input.plan, { notice: message }),
    };
  }

  const builders = new Map<string, PackageGroupBuilder>();
  for (const row of input.reviewedRows) {
    const parsed = coordinate(row);
    if (parsed === undefined) continue;
    const id = key(parsed.ecosystem, parsed.packageName);
    let group = builders.get(id);
    if (group === undefined) {
      group = {
        ecosystem: parsed.ecosystem,
        packageName: parsed.packageName,
        existing: new Map(),
        offers: [],
      };
      builders.set(id, group);
    }
    const version = group.existing.get(parsed.version) ?? {
      servers: [],
      tools: [],
    };
    version.servers.push(row.server);
    version.tools.push(...row.tools.map((tool) => tool.name));
    group.existing.set(parsed.version, version);
  }

  const present: VersionDivergenceEntry[] = [];
  const refused: VersionDivergenceEntry[] = [];
  const unanswered: VersionDivergenceEntry[] = [];
  const https: {
    server: string;
    url: string;
    tools: string[];
    decision: ServerOfferDecision;
  }[] = [];
  input.plan.offers.forEach((offer, index) => {
    const decision = decisions.get(index) ?? "unanswered";
    if (offer.kind === "contacts-address") {
      https.push({
        server: offer.server,
        url: offer.url,
        tools: [...offer.tools],
        decision,
      });
      return;
    }
    const parsed = coordinate({
      package: `${offer.command[0] === "docker" ? "oci" : "npm"}:${offer.package}@${offer.version}`,
    });
    if (parsed === undefined) return;
    const id = key(parsed.ecosystem, parsed.packageName);
    let group = builders.get(id);
    if (group === undefined) {
      group = {
        ecosystem: parsed.ecosystem,
        packageName: parsed.packageName,
        existing: new Map(),
        offers: [],
      };
      builders.set(id, group);
    }
    if (decision === "refuse") refused.push(offerEntry(offer));
    else if (decision === "unanswered") unanswered.push(offerEntry(offer));
    else if (group.existing.has(parsed.version))
      present.push(offerEntry(offer));
    group.offers.push({ offer, decision });
  });

  const groups: PackageVersionDivergenceGroup[] = [...builders.values()].map(
    (group) => {
      const representedOffers: VersionDivergenceEntry[] = [];
      const additions: VersionDivergenceEntry[] = [];
      const otherOffers: PackageVersionDivergenceGroup["otherOffers"][number][] =
        [];
      for (const { offer, decision } of group.offers) {
        if (decision === "add" && group.existing.has(offer.version))
          representedOffers.push(offerEntry(offer));
        else if (decision === "add") additions.push(offerEntry(offer));
        else
          otherOffers.push({
            server: offer.server,
            version: offer.version,
            decision,
            tools: [...offer.tools],
          });
      }
      return {
        ecosystem: group.ecosystem,
        packageName: group.packageName,
        existingVersions: [...group.existing].map(([version, row]) => ({
          version,
          servers: [...row.servers],
          tools: [...row.tools],
        })),
        representedOffers,
        additions,
        otherOffers,
      };
    },
  );

  const sections: ViewNode[] = [
    el("h2", {}, "Reviewed package versions and missing server proposals"),
    el(
      "p",
      {},
      "Comparison uses only explicit package coordinates in reviewed rows and this draft. Each server keeps its own answer. Nothing is installed, executed, contacted, or configured.",
    ),
  ];
  for (const group of groups) {
    const children: ViewNode[] = [
      el("h3", {}, `${group.ecosystem}:${clean(group.packageName)}`),
    ];
    if (group.existingVersions.length) {
      children.push(
        el(
          "p",
          {},
          "Already represented at these exact versions in reviewed rows:",
        ),
        el(
          "ul",
          {},
          ...group.existingVersions.map((row) =>
            el(
              "li",
              {},
              `Exact version `,
              el("code", {}, clean(row.version)),
              `; servers: ${row.servers.map(clean).join(", ")}; affected tools: ${row.tools.map(clean).join(", ") || "none listed"}.`,
            ),
          ),
        ),
      );
    }
    if (group.representedOffers.length)
      children.push(
        el(
          "p",
          {},
          "Proposed additions use an exact version already represented:",
        ),
        el(
          "ul",
          {},
          ...group.representedOffers.map((entry) =>
            textEntry("Shared version", entry),
          ),
        ),
      );
    if (group.additions.length)
      children.push(
        el(
          "p",
          {},
          "A proposed addition introduces a second or additional exact version not represented in reviewed rows:",
        ),
        el(
          "ul",
          {},
          ...group.additions.map((entry) =>
            textEntry("Second or additional exact version", entry),
          ),
        ),
      );
    if (group.otherOffers.length)
      children.push(
        el("p", {}, "Unanswered and refused proposals remain separate:"),
        el(
          "ul",
          {},
          ...group.otherOffers.map((entry) =>
            el(
              "li",
              {},
              `${clean(entry.server)} — exact version `,
              el("code", {}, clean(entry.version)),
              `; ${entry.decision === "refuse" ? "refused" : "unanswered"}; affected tools: ${entry.tools.map(clean).join(", ") || "none listed"}.`,
            ),
          ),
        ),
      );
    sections.push(el("section", {}, ...children));
  }
  if (https.length)
    sections.push(
      el(
        "section",
        {},
        el("h3", {}, "HTTPS proposals (separate from package versions)"),
        el(
          "ul",
          {},
          ...https.map((entry) =>
            el(
              "li",
              {},
              `${clean(entry.server)} — `,
              el("code", {}, clean(entry.url)),
              `; ${entry.decision}; affected tools: ${entry.tools.map(clean).join(", ") || "none listed"}.`,
            ),
          ),
        ),
      ),
    );
  if (groups.length === 0)
    sections.push(el("p", {}, "No package coordinates to compare."));
  if (present.length)
    sections.push(
      el(
        "p",
        {},
        `${present.length} proposed server ${present.length === 1 ? "uses" : "use"} a version already represented in reviewed rows.`,
      ),
    );
  return {
    status: "proposed",
    proposedOnly: true,
    groups,
    present,
    refused,
    unanswered,
    https,
    view: {
      title: "Server offer version divergence",
      body: sections,
      announcement: `${groups.length} exact package ${groups.length === 1 ? "coordinate" : "coordinates"} compared; proposed only.`,
    },
  };
}

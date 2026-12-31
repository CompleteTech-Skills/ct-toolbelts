/** Read-only comparison of offered tool names with a supplied local inventory. */
import beltSchema from "../../core/src/belt.schema.json" with { type: "json" };
import {
  planServerOffers,
  type OfferServer,
  type ServerOffer,
  type ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  serverOfferDetailsView,
  serverOfferSourceIdentity,
  type ServerOfferDetailsOptions,
} from "./server-offer-details.ts";

export type ServerToolEvidence = Omit<OfferServer, "tools"> & {
  readonly tools: readonly {
    readonly name: string;
    readonly fingerprint?: string;
  }[];
};

export type ServerOfferToolNameConflict = {
  readonly offerIndex: number;
  readonly server: string;
  readonly tool: string;
  readonly localIndex: number;
  readonly localServer: string;
  readonly comparison: "agree" | "differ" | "unavailable";
};

const fingerprintPattern = new RegExp(
  beltSchema.$defs.tool.properties.fingerprint.pattern,
);

function fingerprints(server: ServerToolEvidence) {
  const byName = new Map<string, string | undefined>();
  for (const { name, fingerprint } of server.tools) {
    // Duplicate names within one server do not identify a unique definition.
    const usable =
      !byName.has(name) &&
      typeof fingerprint === "string" &&
      fingerprintPattern.test(fingerprint);
    byName.set(name, usable ? fingerprint : undefined);
  }
  return byName;
}

function offeredFingerprints(
  offer: ServerOffer,
  beltServers: readonly ServerToolEvidence[],
) {
  // The plan omits fingerprints. Reconstruct the source with the planner's
  // URL normalization, launch arguments and order-independent tool identity.
  const source = serverOfferSourceIdentity(offer);
  const matches = beltServers.filter((entry) => {
    if (entry.server !== offer.server) return false;
    const [candidate] = planServerOffers([entry], []).offers;
    return (
      candidate !== undefined && serverOfferSourceIdentity(candidate) === source
    );
  });
  return matches.length === 1 ? fingerprints(matches[0]) : undefined;
}

function localTools(inventory: readonly ServerToolEvidence[]) {
  const byName = new Map<
    string,
    {
      localIndex: number;
      localServer: string;
      fingerprint: string | undefined;
    }[]
  >();
  for (const [localIndex, entry] of inventory.entries()) {
    for (const [name, fingerprint] of fingerprints(entry)) {
      const matches = byName.get(name) ?? [];
      matches.push({ localIndex, localServer: entry.server, fingerprint });
      byName.set(name, matches);
    }
  }
  return byName;
}

function compareFingerprints(
  proposed: string | undefined,
  local: string | undefined,
): ServerOfferToolNameConflict["comparison"] {
  if (proposed === undefined || local === undefined) return "unavailable";
  return proposed === local ? "agree" : "differ";
}

function label(value: string): ViewNode {
  return el(
    "code",
    {},
    value.replace(
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
      "",
    ),
  );
}

function conflictRow(row: ServerOfferToolNameConflict): ViewNode {
  return el(
    "li",
    {},
    `Offer ${row.offerIndex + 1} for `,
    label(row.server),
    " includes ",
    label(row.tool),
    `, also listed on local server ${row.localIndex + 1} `,
    label(row.localServer),
    row.comparison === "unavailable"
      ? ". Fingerprint comparison unavailable."
      : `. Fingerprints ${row.comparison}.`,
  );
}

/** Rebuild the explanation from this snapshot without changing the plan or choices. */
export function serverOfferToolNameConflicts(
  plan: ServerPlan,
  beltServers: readonly ServerToolEvidence[],
  inventory: readonly ServerToolEvidence[],
  options?: ServerOfferDetailsOptions,
): {
  readonly conflicts: readonly ServerOfferToolNameConflict[];
  readonly view: PickerView;
} {
  const local = localTools(inventory);
  const conflicts: ServerOfferToolNameConflict[] = [];
  for (const [offerIndex, offer] of plan.offers.entries()) {
    const proposed = offeredFingerprints(offer, beltServers);
    for (const tool of offer.tools) {
      const expected = proposed?.get(tool);
      const matches = local.get(tool) ?? [];
      for (const { localIndex, localServer, fingerprint } of matches) {
        conflicts.push({
          offerIndex,
          server: offer.server,
          tool,
          localIndex,
          localServer,
          comparison: compareFingerprints(expected, fingerprint),
        });
      }
    }
  }

  const base = serverOfferDetailsView(plan, options);
  const summary =
    inventory.length === 0
      ? "The supplied local inventory is empty."
      : conflicts.length === 0
        ? "No proposed tool names match the supplied local inventory."
        : `${conflicts.length} exact tool name ${conflicts.length === 1 ? "match" : "matches"} in the local inventory.`;
  const details: ViewNode[] = [el("p", {}, summary)];
  if (conflicts.length > 0) {
    details.push(
      el(
        "p",
        {},
        "Fingerprints compare tool definitions. Server behavior can still differ. Each server keeps its own choice and no tool is substituted.",
      ),
      { tag: "ul", attrs: {}, children: conflicts.map(conflictRow) },
    );
  }
  const section = el(
    "section",
    {},
    el("h2", {}, "Tool names on local servers"),
    ...details,
  );
  return {
    conflicts,
    view: {
      ...base,
      body: [section, ...base.body],
      announcement: [base.announcement, summary].join(" "),
    },
  };
}

/** Read-only tool comparison matrix grouped by exact missing server address. */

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
  type ServerOfferChoice,
  type ServerOfferDecision,
  type ServerOfferDetailsOptions,
} from "./server-offer-details.ts";

export type ServerOfferToolEvidence = Omit<OfferServer, "tools"> & {
  readonly tools: readonly {
    readonly name: string;
    readonly fingerprint?: string;
  }[];
};

export type ServerOfferMatrixCellStatus =
  | "absent"
  | "only-listed"
  | "matching-fingerprint"
  | "shared-definition-mixed"
  | "distinct-definition"
  | "comparison-unavailable"
  | "fingerprint-unavailable";

export type ServerOfferMatrixColumn = {
  readonly offerIndex: number;
  readonly server: string;
  readonly displayLabel: string;
  readonly duplicateDisplayLabel: boolean;
  readonly decision: ServerOfferDecision;
  readonly source: string;
  readonly evidenceMatched: boolean;
};

export type ServerOfferMatrixCell = {
  readonly offerIndex: number;
  readonly server: string;
  readonly present: boolean;
  readonly fingerprint: string | undefined;
  readonly definitionNumber: number | undefined;
  readonly status: ServerOfferMatrixCellStatus;
  readonly text: string;
};

export type ServerOfferMatrixRow = {
  readonly tool: string;
  readonly displayLabel: string;
  readonly duplicateDisplayLabel: boolean;
  readonly cells: readonly ServerOfferMatrixCell[];
};

export type ServerOfferMatrixGroup = {
  readonly addressKey: string;
  readonly addressKind: "package" | "url";
  readonly ecosystem?: "npm" | "oci";
  readonly package?: string;
  readonly version?: string;
  readonly url?: string;
  readonly displayAddress: string;
  readonly columns: readonly ServerOfferMatrixColumn[];
  readonly rows: readonly ServerOfferMatrixRow[];
};

export type ServerOfferAddresslessEntry = {
  readonly server: string;
  readonly tools: readonly string[];
  readonly evidenceMatched: boolean;
};

export type ServerOfferOtherBlockedEntry = {
  readonly server: string;
  readonly reason: "name-in-use" | "bad-address";
  readonly tools: readonly string[];
  readonly evidenceMatched: boolean;
};

export type ServerOfferToolMatrix = {
  readonly groups: readonly ServerOfferMatrixGroup[];
  readonly addressless: readonly ServerOfferAddresslessEntry[];
  readonly otherBlocked: readonly ServerOfferOtherBlockedEntry[];
  readonly view: PickerView;
};

const fingerprintPattern = new RegExp(
  beltSchema.$defs.tool.properties.fingerprint.pattern,
);

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function exactText(value: string): string {
  return [...value]
    .map((character) =>
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/u.test(
        character,
      )
        ? `\\u{${character.codePointAt(0)!.toString(16).toUpperCase()}}`
        : character,
    )
    .join("");
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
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

function choiceForOffer(
  choices: readonly ServerOfferChoice[] | undefined,
  offerIndex: number,
  offer: ServerOffer,
  source: string,
): ServerOfferDecision {
  if (choices === undefined) return "unanswered";
  const match = choices.find(
    (entry) =>
      entry.index === offerIndex &&
      entry.server === offer.server &&
      entry.kind === offer.kind &&
      entry.source === source,
  );
  return match === undefined ? "unanswered" : match.decision;
}

function fingerprintsForEvidence(
  server: ServerOfferToolEvidence,
): Map<string, string | undefined> {
  const byName = new Map<string, string | undefined>();
  for (const { name, fingerprint } of server.tools) {
    // Duplicate tool names inside one server do not identify a unique definition.
    const usable =
      !byName.has(name) &&
      typeof fingerprint === "string" &&
      fingerprintPattern.test(fingerprint);
    byName.set(name, usable ? fingerprint : undefined);
  }
  return byName;
}

function matchOfferEvidence(
  offer: ServerOffer,
  source: string,
  beltServers: readonly ServerOfferToolEvidence[],
): { matched: boolean; fingerprints: Map<string, string | undefined> } {
  const matches = beltServers.filter((entry) => {
    if (entry.server !== offer.server) return false;
    const [candidate] = planServerOffers([entry], []).offers;
    return (
      candidate !== undefined && serverOfferSourceIdentity(candidate) === source
    );
  });
  if (matches.length !== 1) {
    return { matched: false, fingerprints: new Map() };
  }
  return { matched: true, fingerprints: fingerprintsForEvidence(matches[0]) };
}

function blockedToolsFor(
  server: string,
  reason: ServerPlan["blocked"][number]["reason"],
  beltServers: readonly ServerOfferToolEvidence[],
): { matched: boolean; tools: string[] } {
  const matches = beltServers.filter((entry) => {
    if (entry.server !== server) return false;
    if (reason === "no-address") {
      return entry.package === undefined && entry.url === undefined;
    }
    if (reason === "bad-address") {
      const [blocked] = planServerOffers([entry], []).blocked;
      return blocked?.reason === "bad-address";
    }
    return entry.package !== undefined || entry.url !== undefined;
  });
  if (matches.length !== 1) return { matched: false, tools: [] };
  return { matched: true, tools: matches[0].tools.map((tool) => tool.name) };
}

type PendingColumn = {
  readonly offerIndex: number;
  readonly offer: ServerOffer;
  readonly source: string;
  readonly decision: ServerOfferDecision;
  readonly evidenceMatched: boolean;
  readonly toolSet: Set<string>;
  readonly fingerprints: Map<string, string | undefined>;
};

type PendingGroup = {
  readonly addressKey: string;
  readonly addressKind: "package" | "url";
  readonly ecosystem?: "npm" | "oci";
  readonly package?: string;
  readonly version?: string;
  readonly url?: string;
  readonly displayAddress: string;
  readonly columns: PendingColumn[];
};

function groupKeyFor(offer: ServerOffer): Omit<PendingGroup, "columns"> {
  if (offer.kind === "runs-program") {
    const ecosystem = offer.command[0] === "docker" ? "oci" : "npm";
    return {
      addressKey: JSON.stringify([
        "package",
        ecosystem,
        offer.package,
        offer.version,
      ]),
      addressKind: "package",
      ecosystem,
      package: offer.package,
      version: offer.version,
      displayAddress: `${ecosystem}:${offer.package}@${offer.version}`,
    };
  }
  return {
    addressKey: JSON.stringify(["url", offer.url]),
    addressKind: "url",
    url: offer.url,
    displayAddress: offer.url,
  };
}

function buildGroup(pending: PendingGroup): ServerOfferMatrixGroup {
  const colDisplayCounts = new Map<string, number>();
  const colRawDisplays = pending.columns.map((col) =>
    cleanText(col.offer.server),
  );
  for (const label of colRawDisplays) {
    colDisplayCounts.set(label, (colDisplayCounts.get(label) ?? 0) + 1);
  }

  const columns: ServerOfferMatrixColumn[] = pending.columns.map((col, idx) => {
    const displayLabel = colRawDisplays[idx];
    return {
      offerIndex: col.offerIndex,
      server: col.offer.server,
      displayLabel,
      duplicateDisplayLabel: (colDisplayCounts.get(displayLabel) ?? 0) > 1,
      decision: col.decision,
      source: col.source,
      evidenceMatched: col.evidenceMatched,
    };
  });

  const toolNames = new Set<string>();
  for (const col of pending.columns) {
    for (const tool of col.toolSet) {
      toolNames.add(tool);
    }
  }
  const sortedTools = [...toolNames].sort(compareCodeUnits);

  const rowDisplayCounts = new Map<string, number>();
  const rowRawDisplays = sortedTools.map((tool) => cleanText(tool));
  for (const label of rowRawDisplays) {
    rowDisplayCounts.set(label, (rowDisplayCounts.get(label) ?? 0) + 1);
  }

  const rows: ServerOfferMatrixRow[] = sortedTools.map((tool, rowIdx) => {
    const listedFlags = pending.columns.map((col) => col.toolSet.has(tool));
    const listedCount = listedFlags.filter(Boolean).length;
    const fpNumbers = new Map<string, number>();
    const fpCounts = new Map<string, number>();
    let unavailableCount = 0;

    const colFingerprints = pending.columns.map((col, idx) => {
      if (!listedFlags[idx]) return undefined;
      const fp = col.fingerprints.get(tool);
      if (fp === undefined) {
        unavailableCount += 1;
        return undefined;
      }
      if (!fpNumbers.has(fp)) {
        fpNumbers.set(fp, fpNumbers.size + 1);
      }
      fpCounts.set(fp, (fpCounts.get(fp) ?? 0) + 1);
      return fp;
    });

    const distinctValidCount = fpNumbers.size;
    const cells: ServerOfferMatrixCell[] = pending.columns.map((col, idx) => {
      if (!listedFlags[idx]) {
        return {
          offerIndex: col.offerIndex,
          server: col.offer.server,
          present: false,
          fingerprint: undefined,
          definitionNumber: undefined,
          status: "absent",
          text: "Absent (not listed)",
        };
      }
      const fp = colFingerprints[idx];
      if (listedCount === 1) {
        return {
          offerIndex: col.offerIndex,
          server: col.offer.server,
          present: true,
          fingerprint: fp,
          definitionNumber: fp !== undefined ? fpNumbers.get(fp) : undefined,
          status: "only-listed",
          text:
            fp !== undefined
              ? "Listed only here"
              : "Listed only here; fingerprint unavailable",
        };
      }
      if (fp === undefined) {
        return {
          offerIndex: col.offerIndex,
          server: col.offer.server,
          present: true,
          fingerprint: undefined,
          definitionNumber: undefined,
          status: "fingerprint-unavailable",
          text: "Fingerprint unavailable (cannot compare)",
        };
      }
      const defNum = fpNumbers.get(fp)!;
      if (distinctValidCount === 1 && unavailableCount === 0) {
        return {
          offerIndex: col.offerIndex,
          server: col.offer.server,
          present: true,
          fingerprint: fp,
          definitionNumber: defNum,
          status: "matching-fingerprint",
          text: "Matching fingerprint",
        };
      }
      if ((fpCounts.get(fp) ?? 0) >= 2) {
        return {
          offerIndex: col.offerIndex,
          server: col.offer.server,
          present: true,
          fingerprint: fp,
          definitionNumber: defNum,
          status: "shared-definition-mixed",
          text: `Matching fingerprint (definition ${defNum}; distinct or unavailable definitions in row)`,
        };
      }
      if (distinctValidCount === 1) {
        return {
          offerIndex: col.offerIndex,
          server: col.offer.server,
          present: true,
          fingerprint: fp,
          definitionNumber: defNum,
          status: "comparison-unavailable",
          text: `Fingerprint known (definition ${defNum}); comparison unavailable because another listed fingerprint is unavailable`,
        };
      }
      return {
        offerIndex: col.offerIndex,
        server: col.offer.server,
        present: true,
        fingerprint: fp,
        definitionNumber: defNum,
        status: "distinct-definition",
        text: `Distinct definition (definition ${defNum})`,
      };
    });

    const displayLabel = rowRawDisplays[rowIdx];
    return {
      tool,
      displayLabel,
      duplicateDisplayLabel: (rowDisplayCounts.get(displayLabel) ?? 0) > 1,
      cells,
    };
  });

  return {
    addressKey: pending.addressKey,
    addressKind: pending.addressKind,
    ecosystem: pending.ecosystem,
    package: pending.package,
    version: pending.version,
    url: pending.url,
    displayAddress: pending.displayAddress,
    columns,
    rows,
  };
}

function renderGroup(group: ServerOfferMatrixGroup): ViewNode {
  const hasDuplicateColumns = group.columns.some(
    (col) => col.duplicateDisplayLabel,
  );
  const heading = el(
    "h3",
    {},
    group.addressKind === "package"
      ? "Exact package: "
      : "Exact HTTPS address: ",
    el("code", {}, cleanText(group.displayAddress)),
  );
  const notes: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only comparison of listed tools for this exact address. Each server column keeps its own choice; answers do not carry across columns.",
    ),
  ];
  if (hasDuplicateColumns) {
    notes.push(
      el(
        "p",
        {},
        "Note: some server columns share the same duplicate display label. Use the offer number to tell them apart.",
      ),
    );
  }
  const headerCells: ViewNode[] = [
    el("th", { scope: "col" }, "Tool"),
    ...group.columns.map((col) => {
      const label = col.displayLabel || "(unnamed server)";
      const children: ViewNode[] = [
        `Offer ${col.offerIndex + 1}: ${label}`,
        el("br", {}),
        el("small", {}, `Proposed choice: ${decisionLabel(col.decision)}`),
      ];
      if (col.duplicateDisplayLabel) {
        children.push(
          el("br", {}),
          el("small", {}, "(duplicate display label)"),
        );
      }
      return el("th", { scope: "col" }, ...children);
    }),
  ];

  const bodyRows: ViewNode[] =
    group.rows.length === 0
      ? [
          el(
            "tr",
            {},
            el(
              "td",
              { colspan: String(group.columns.length + 1) },
              "No tools listed for servers at this address.",
            ),
          ),
        ]
      : group.rows.map((row) =>
          el(
            "tr",
            {},
            el(
              "th",
              { scope: "row" },
              el("code", {}, row.displayLabel || "(unnamed tool)"),
              ...(row.duplicateDisplayLabel
                ? [
                    " ",
                    el(
                      "small",
                      {},
                      `(duplicate display label; exact name: ${exactText(row.tool)})`,
                    ),
                  ]
                : []),
            ),
            ...row.cells.map((cell) => {
              const children: ViewNode[] = [cell.text];
              if (cell.fingerprint !== undefined) {
                children.push(" ", el("code", {}, cleanText(cell.fingerprint)));
              }
              return el("td", {}, ...children);
            }),
          ),
        );

  return el(
    "section",
    {},
    heading,
    ...notes,
    el(
      "table",
      { "aria-label": `Tools for ${cleanText(group.displayAddress)}` },
      el("thead", {}, el("tr", {}, ...headerCells)),
      el("tbody", {}, ...bodyRows),
    ),
  );
}

function renderAddresslessSection(
  entries: readonly ServerOfferAddresslessEntry[],
): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, "Addressless entries"),
    el(
      "p",
      {},
      "These entries have no package version or HTTPS address, so they are kept separate from the address comparison tables.",
    ),
    el(
      "ul",
      {},
      ...entries.map((entry) =>
        el(
          "li",
          {},
          el("code", {}, cleanText(entry.server)),
          !entry.evidenceMatched
            ? ": tools unavailable (cannot determine)."
            : entry.tools.length === 0
              ? ": no tools listed."
              : `: ${entry.tools.map(cleanText).join(", ")}`,
        ),
      ),
    ),
  );
}

function renderOtherBlockedSection(
  entries: readonly ServerOfferOtherBlockedEntry[],
): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, "Other blocked entries"),
    el(
      "p",
      {},
      "These entries are blocked and kept separate from the address comparison tables.",
    ),
    el(
      "ul",
      {},
      ...entries.map((entry) =>
        el(
          "li",
          {},
          el("code", {}, cleanText(entry.server)),
          entry.reason === "name-in-use"
            ? " — name already in use for a different address"
            : " — invalid or ambiguous address",
          !entry.evidenceMatched
            ? ": tools unavailable (cannot determine)."
            : entry.tools.length === 0
              ? "."
              : `: ${entry.tools.map(cleanText).join(", ")}`,
        ),
      ),
    ),
  );
}

/**
 * Build a read-only matrix comparing listed tools across missing servers that
 * share an exact package version or normalized HTTPS address. Preserves each
 * server's independent choice and keeps addressless entries separate.
 */
export function serverOfferToolMatrix(
  plan: ServerPlan,
  beltServers: readonly ServerOfferToolEvidence[],
  options?: ServerOfferDetailsOptions,
): ServerOfferToolMatrix {
  const byAddress = new Map<string, PendingGroup>();
  for (const [offerIndex, offer] of plan.offers.entries()) {
    const source = serverOfferSourceIdentity(offer);
    const decision = choiceForOffer(
      options?.choices,
      offerIndex,
      offer,
      source,
    );
    const evidence = matchOfferEvidence(offer, source, beltServers);
    const descriptor = groupKeyFor(offer);
    let group = byAddress.get(descriptor.addressKey);
    if (!group) {
      group = { ...descriptor, columns: [] };
      byAddress.set(descriptor.addressKey, group);
    }
    group.columns.push({
      offerIndex,
      offer,
      source,
      decision,
      evidenceMatched: evidence.matched,
      toolSet: new Set(offer.tools),
      fingerprints: evidence.fingerprints,
    });
  }

  const groups = [...byAddress.values()].map(buildGroup);

  const addressless: ServerOfferAddresslessEntry[] = [];
  const otherBlocked: ServerOfferOtherBlockedEntry[] = [];
  for (const blocked of plan.blocked) {
    const evidence = blockedToolsFor(
      blocked.server,
      blocked.reason,
      beltServers,
    );
    if (blocked.reason === "no-address") {
      addressless.push({
        server: blocked.server,
        tools: evidence.tools,
        evidenceMatched: evidence.matched,
      });
    } else {
      otherBlocked.push({
        server: blocked.server,
        reason: blocked.reason,
        tools: evidence.tools,
        evidenceMatched: evidence.matched,
      });
    }
  }

  const base = serverOfferDetailsView(plan, options);
  const summary =
    groups.length === 0
      ? "No missing servers to compare."
      : `${groups.length} exact address ${groups.length === 1 ? "group" : "groups"} compared read-only across ${plan.offers.length} offered ${plan.offers.length === 1 ? "server" : "servers"}.`;

  const sectionChildren: ViewNode[] = [
    el("h2", {}, "Tool comparison by exact address"),
    el("p", {}, summary),
    ...groups.map(renderGroup),
  ];
  if (addressless.length > 0) {
    sectionChildren.push(renderAddresslessSection(addressless));
  }
  if (otherBlocked.length > 0) {
    sectionChildren.push(renderOtherBlockedSection(otherBlocked));
  }
  const section = el("section", {}, ...sectionChildren);

  return {
    groups,
    addressless,
    otherBlocked,
    view: {
      ...base,
      body: [section, ...base.body],
      announcement: [base.announcement, summary]
        .filter((part): part is string => part !== null && part.length > 0)
        .join(" "),
    },
  };
}

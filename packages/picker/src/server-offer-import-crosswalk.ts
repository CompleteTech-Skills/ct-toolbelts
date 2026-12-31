/** Read-only crosswalk joining import preview rows to planServerOffers before setup review. */

import { isDeepStrictEqual } from "node:util";
import {
  projectImportRows,
  type ImportRow,
} from "../../core/src/import-preview.ts";
import {
  planServerOffers,
  type KnownServer,
  type ServerOffer,
  type ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import type { ImportPreviewResult } from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type CrosswalkSkillRow = {
  readonly kind: "skill";
  readonly rowIndex: number;
  readonly rowNumber: number;
  readonly name: string;
  readonly provider: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly status: "skill";
  readonly requiresServerSetup: false;
  readonly readOnly: true;
};

export type CrosswalkToolStatus =
  | {
      readonly kind: "present";
      readonly server: string;
    }
  | {
      readonly kind: "package-offer";
      readonly server: string;
      readonly offerIndex: number;
      readonly package: string;
      readonly version: string;
      readonly display: string;
    }
  | {
      readonly kind: "address-offer";
      readonly server: string;
      readonly offerIndex: number;
      readonly url: string;
      readonly host: string;
      readonly display: string;
    }
  | {
      readonly kind: "blocked";
      readonly server: string;
      readonly reason: ServerPlan["blocked"][number]["reason"];
    }
  | {
      readonly kind: "inconsistent";
      readonly server: string;
      readonly reasons: readonly string[];
    };

export type CrosswalkToolRow = {
  readonly kind: "tool";
  readonly rowIndex: number;
  readonly rowNumber: number;
  readonly server: string;
  readonly tool: string;
  readonly fingerprint: string;
  readonly address: string | null;
  readonly status: CrosswalkToolStatus;
  readonly requiresFreshReview: boolean;
  readonly readOnly: true;
};

export type ServerOfferImportCrosswalkRow =
  CrosswalkSkillRow | CrosswalkToolRow;

export type ServerOfferCrosswalkIssueKind =
  | "preview-row-mismatch"
  | "missing-server-in-plan"
  | "ambiguous-server-status"
  | "missing-tool-in-offer"
  | "duplicate-tool-in-offer"
  | "duplicate-tool-in-preview"
  | "address-mismatch"
  | "extra-server-in-plan"
  | "extra-tool-in-offer";

export type ServerOfferCrosswalkIssue = {
  readonly tool?: string;
  readonly rowIndex?: number;
  readonly message: string;
} & (
  | { readonly kind: "preview-row-mismatch"; readonly server?: string }
  | {
      readonly kind: Exclude<
        ServerOfferCrosswalkIssueKind,
        "preview-row-mismatch"
      >;
      readonly server: string;
    }
);

export type ServerOfferImportCrosswalkCounts = {
  readonly totalRows: number;
  readonly skills: number;
  readonly tools: number;
  readonly present: number;
  readonly packageOffers: number;
  readonly addressOffers: number;
  readonly blocked: number;
  readonly inconsistent: number;
};

export type ServerOfferImportCrosswalk = {
  readonly proposedOnly: true;
  readonly readOnly: true;
  readonly approval: "none";
  readonly exposesAction: false;
  readonly rows: readonly ServerOfferImportCrosswalkRow[];
  readonly toolRows: readonly CrosswalkToolRow[];
  readonly skillRows: readonly CrosswalkSkillRow[];
  readonly counts: ServerOfferImportCrosswalkCounts;
  readonly issues: readonly ServerOfferCrosswalkIssue[];
  readonly requiresFreshReview: boolean;
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function toolKey(server: string, tool: string): string {
  return `${JSON.stringify(server)}\0${JSON.stringify(tool)}`;
}

function blockedReasonLabel(
  reason: ServerPlan["blocked"][number]["reason"],
): string {
  switch (reason) {
    case "no-address":
      return "Blocked (no package or HTTPS address supplied)";
    case "name-in-use":
      return "Blocked (existing server already uses this name)";
    case "bad-address":
      return "Blocked (invalid or ambiguous package or HTTPS address)";
  }
}

type PlanEntry =
  | { kind: "present" }
  | { kind: "blocked"; reason: ServerPlan["blocked"][number]["reason"] }
  | { kind: "offer"; offerIndex: number; offer: ServerOffer };

function indexPlan(plan: ServerPlan): Map<string, PlanEntry[]> {
  const index = new Map<string, PlanEntry[]>();
  function add(server: string, entry: PlanEntry) {
    const entries = index.get(server);
    if (entries) entries.push(entry);
    else index.set(server, [entry]);
  }
  for (const server of plan.present) add(server, { kind: "present" });
  for (const { server, reason } of plan.blocked) {
    add(server, { kind: "blocked", reason });
  }
  for (const [offerIndex, offer] of plan.offers.entries()) {
    add(offer.server, { kind: "offer", offerIndex, offer });
  }
  return index;
}

// The planner normalizes HTTPS URLs and selects the command for each ecosystem.
function matchesCurrentEntry(entry: PlanEntry, current: PlanEntry): boolean {
  if (entry.kind === "present") return current.kind === "present";
  if (entry.kind === "blocked") {
    return current.kind === "blocked" && entry.reason === current.reason;
  }
  if (current.kind !== "offer") return false;
  const { offer } = entry;
  const expected = current.offer;
  if (offer.kind === "contacts-address") {
    return (
      expected.kind === "contacts-address" &&
      offer.url === expected.url &&
      offer.host === expected.host
    );
  }
  return (
    expected.kind === "runs-program" &&
    offer.package === expected.package &&
    offer.version === expected.version &&
    offer.command.length === expected.command.length &&
    expected.command.every((arg, index) => offer.command[index] === arg)
  );
}

function describeItem(row: ImportRow): string {
  return row.kind === "tool"
    ? `tool "${row.tool}" on server "${row.server}"`
    : `skill "${row.name}"`;
}

function rowMismatchMessage(
  rowIndex: number,
  row: ImportRow | undefined,
  expected: ImportRow | undefined,
): string {
  const item = rowIndex + 1;
  if (!expected && row) {
    return `The preview has an extra ${describeItem(row)} at item ${item}. Run a fresh review.`;
  }
  if (!row && expected) {
    return `The preview is missing ${describeItem(expected)} at item ${item}. Run a fresh review.`;
  }
  const target = expected
    ? `${describeItem(expected)} in the current belt`
    : "the current belt";
  return `Preview item ${item} does not match ${target}. Run a fresh review.`;
}

function resolveToolRowStatus(
  row: Extract<ImportRow, { kind: "tool" }>,
  rowIndex: number,
  entries: readonly PlanEntry[],
  current: readonly PlanEntry[],
  expected: ImportRow | undefined,
  previewToolCounts: Map<string, number>,
  issues: ServerOfferCrosswalkIssue[],
): CrosswalkToolStatus {
  const reasons: string[] = [];
  const pushIssue = (kind: ServerOfferCrosswalkIssueKind, message: string) => {
    reasons.push(message);
    issues.push(
      Object.freeze({
        kind,
        server: row.server,
        tool: row.tool,
        rowIndex,
        message,
      }),
    );
  };

  const sameTool =
    expected?.kind === "tool" &&
    expected.server === row.server &&
    expected.tool === row.tool;
  if (!sameTool) {
    pushIssue(
      "preview-row-mismatch",
      rowMismatchMessage(rowIndex, row, expected),
    );
  } else if (expected.fingerprint !== row.fingerprint) {
    pushIssue(
      "preview-row-mismatch",
      `The fingerprint of tool "${row.tool}" on server "${row.server}" differs from the current belt. Run a fresh review.`,
    );
  }

  if (entries.length === 0) {
    pushIssue(
      "missing-server-in-plan",
      `Server "${row.server}" is missing from the server plan. Run a fresh review before considering any server.`,
    );
    return Object.freeze({
      kind: "inconsistent",
      server: row.server,
      reasons: Object.freeze(reasons),
    });
  }

  if (entries.length > 1) {
    pushIssue(
      "ambiguous-server-status",
      `Server "${row.server}" has ${entries.length} entries in the server plan, so its setup status cannot be matched uniquely. Run a fresh review.`,
    );
    return Object.freeze({
      kind: "inconsistent",
      server: row.server,
      reasons: Object.freeze(reasons),
    });
  }

  if ((previewToolCounts.get(toolKey(row.server, row.tool)) ?? 0) > 1) {
    pushIssue(
      "duplicate-tool-in-preview",
      `Tool "${row.tool}" appears more than once for server "${row.server}" in the import preview. Run a fresh review.`,
    );
  }

  const entry = entries[0]!;
  if (
    (sameTool && row.address !== expected.address) ||
    current.length !== 1 ||
    !matchesCurrentEntry(entry, current[0]!)
  ) {
    pushIssue(
      "address-mismatch",
      `The setup status or origin for server "${row.server}" no longer matches the preview and known servers. Run a fresh review.`,
    );
  }

  if (entry.kind === "offer") {
    const { offer } = entry;
    const matchingToolCount = offer.tools.filter(
      (name) => name === row.tool,
    ).length;
    if (matchingToolCount === 0) {
      pushIssue(
        "missing-tool-in-offer",
        `Tool "${row.tool}" on server "${row.server}" is missing from the matching server offer. Run a fresh review.`,
      );
    } else if (matchingToolCount > 1) {
      pushIssue(
        "duplicate-tool-in-offer",
        `Tool "${row.tool}" appears more than once in the offer for server "${row.server}". Run a fresh review.`,
      );
    }
  }

  if (reasons.length > 0) {
    return Object.freeze({
      kind: "inconsistent",
      server: row.server,
      reasons: Object.freeze(reasons),
    });
  }
  if (entry.kind !== "offer") {
    return Object.freeze({ ...entry, server: row.server });
  }

  const { offerIndex, offer } = entry;
  if (offer.kind === "runs-program") {
    const ecosystem = offer.command[0] === "docker" ? "oci" : "npm";
    return Object.freeze({
      kind: "package-offer",
      server: row.server,
      offerIndex,
      package: offer.package,
      version: offer.version,
      display: `${ecosystem}:${offer.package}@${offer.version}`,
    });
  }
  return Object.freeze({
    kind: "address-offer",
    server: row.server,
    offerIndex,
    url: offer.url,
    host: offer.host,
    display: offer.url,
  });
}

function collectExtraPlanIssues(
  plan: ServerPlan,
  previewServers: Set<string>,
  previewToolKeys: Set<string>,
  issues: ServerOfferCrosswalkIssue[],
): void {
  const reportedServers = new Set<string>();
  const reportExtraServer = (server: string) => {
    if (previewServers.has(server) || reportedServers.has(server)) return;
    reportedServers.add(server);
    issues.push(
      Object.freeze({
        kind: "extra-server-in-plan",
        server,
        message: `Server "${server}" appears in the server plan but has no tool rows in the import preview. Run a fresh review.`,
      }),
    );
  };

  for (const server of plan.present) reportExtraServer(server);
  for (const blocked of plan.blocked) reportExtraServer(blocked.server);
  for (const offer of plan.offers) {
    if (!previewServers.has(offer.server)) {
      reportExtraServer(offer.server);
      continue;
    }
    const seenOfferTools = new Set<string>();
    for (const tool of offer.tools) {
      const key = toolKey(offer.server, tool);
      if (previewToolKeys.has(key) || seenOfferTools.has(key)) continue;
      seenOfferTools.add(key);
      issues.push(
        Object.freeze({
          kind: "extra-tool-in-offer",
          server: offer.server,
          tool,
          message: `Tool "${tool}" appears in the offer for server "${offer.server}" but is missing from the import preview. Run a fresh review.`,
        }),
      );
    }
  }
}

function renderStatusCell(status: CrosswalkToolStatus): ViewNode[] {
  switch (status.kind) {
    case "present":
      return [
        "Already present server (",
        el("strong", {}, cleanText(status.server)),
        "). No setup offer needed.",
      ];
    case "package-offer":
      return [
        `Package offer ${status.offerIndex + 1}: `,
        el("code", {}, cleanText(status.display)),
        " (not installed or approved).",
      ];
    case "address-offer":
      return [
        `Address offer ${status.offerIndex + 1}: `,
        el("code", {}, cleanText(status.url)),
        " (not contacted or approved).",
      ];
    case "blocked":
      return [blockedReasonLabel(status.reason), "."];
    case "inconsistent":
      return [
        "Inconsistent snapshot — fresh review required: ",
        cleanText(status.reasons.join(" ")),
      ];
  }
}

function renderCrosswalkRow(row: ServerOfferImportCrosswalkRow): ViewNode {
  if (row.kind === "skill") {
    return el(
      "tr",
      {},
      el("td", {}, String(row.rowNumber)),
      el("td", {}, "skill"),
      el("td", {}, cleanText(row.name)),
      el("td", {}, cleanText(row.repo)),
      el("td", {}, "Skill item — no server setup required."),
    );
  }
  return el(
    "tr",
    {},
    el("td", {}, String(row.rowNumber)),
    el("td", {}, "tool"),
    el("td", {}, el("code", {}, cleanText(row.tool))),
    el("td", {}, cleanText(row.server)),
    el("td", {}, ...renderStatusCell(row.status)),
  );
}

/** Render a purely explanatory, read-only section for a built crosswalk. */
export function serverOfferImportCrosswalkSection(
  crosswalk: ServerOfferImportCrosswalk,
): ViewElement {
  const children: ViewNode[] = [
    el("h2", {}, "Import preview server status"),
    el(
      "p",
      {},
      "Read-only explanation connecting each named tool in import order to its server setup status. Nothing is installed, started, contacted, approved, or saved, no keys are requested, and no agent settings are changed.",
    ),
  ];

  if (crosswalk.requiresFreshReview) {
    children.push(
      el(
        "section",
        {},
        el("h3", {}, "Fresh review required"),
        el(
          "p",
          { class: "error" },
          "The belt, import preview and server plan do not agree. Run a fresh review before considering adding any server.",
        ),
        el(
          "ul",
          {},
          ...crosswalk.issues.map((issue) =>
            el("li", {}, cleanText(issue.message)),
          ),
        ),
      ),
    );
  }

  if (crosswalk.rows.length === 0) {
    children.push(el("p", {}, "No items listed in this import preview."));
  } else {
    children.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Item"),
            el("th", {}, "Kind"),
            el("th", {}, "Name"),
            el("th", {}, "Server or repository"),
            el("th", {}, "Setup status"),
          ),
        ),
        el("tbody", {}, ...crosswalk.rows.map(renderCrosswalkRow)),
      ),
    );
  }

  return el("section", {}, ...children);
}

function buildAnnouncement(
  counts: ServerOfferImportCrosswalkCounts,
  requiresFreshReview: boolean,
): string {
  const base =
    `${counts.totalRows} ${counts.totalRows === 1 ? "row" : "rows"} ` +
    `(${counts.skills} ${counts.skills === 1 ? "skill" : "skills"}, ` +
    `${counts.tools} ${counts.tools === 1 ? "tool" : "tools"}): ` +
    `${counts.present} present, ` +
    `${counts.packageOffers} ${counts.packageOffers === 1 ? "tool with a package offer" : "tools with package offers"}, ` +
    `${counts.addressOffers} ${counts.addressOffers === 1 ? "tool with an address offer" : "tools with address offers"}, ` +
    `${counts.blocked} blocked.`;
  if (!requiresFreshReview) return base;
  return `${base} Snapshot inconsistent (${counts.inconsistent} inconsistent ${counts.inconsistent === 1 ? "tool" : "tools"}): fresh review required.`;
}

/** Check the supplied plan against the preview and current inventory. Omit known only for an empty inventory. */
export function buildServerOfferImportCrosswalk(
  preview: ImportPreviewResult,
  plan: ServerPlan,
  known: readonly KnownServer[] = [],
): ServerOfferImportCrosswalk {
  const planIndex = indexPlan(plan);
  const servers = preview.belt.items.filter((item) => item.kind === "tool");
  const currentIndex = indexPlan(planServerOffers(servers, known));
  const expectedRows = projectImportRows(preview.belt);
  const previewServers = new Set<string>();
  const previewToolCounts = new Map<string, number>();

  for (const row of preview.rows) {
    if (row.kind !== "tool") continue;
    previewServers.add(row.server);
    const key = toolKey(row.server, row.tool);
    previewToolCounts.set(key, (previewToolCounts.get(key) ?? 0) + 1);
  }

  const issues: ServerOfferCrosswalkIssue[] = [];
  const rows: ServerOfferImportCrosswalkRow[] = [];
  const toolRows: CrosswalkToolRow[] = [];
  const skillRows: CrosswalkSkillRow[] = [];

  let present = 0;
  let packageOffers = 0;
  let addressOffers = 0;
  let blocked = 0;
  let inconsistent = 0;

  const rowCount = Math.max(preview.rows.length, expectedRows.length);
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const row = preview.rows[rowIndex];
    const expected = expectedRows[rowIndex];
    if (row?.kind !== "tool" && !isDeepStrictEqual(row, expected)) {
      issues.push(
        Object.freeze({
          kind: "preview-row-mismatch",
          rowIndex,
          ...(expected?.kind === "tool" && {
            server: expected.server,
            tool: expected.tool,
          }),
          message: rowMismatchMessage(rowIndex, row, expected),
        }),
      );
    }
    if (!row) continue;
    if (row.kind === "skill") {
      const skillRow: CrosswalkSkillRow = Object.freeze({
        kind: "skill",
        rowIndex,
        rowNumber: rowIndex + 1,
        name: row.name,
        provider: row.provider,
        repo: row.repo,
        path: row.path,
        commit: row.commit,
        status: "skill",
        requiresServerSetup: false,
        readOnly: true,
      });
      rows.push(skillRow);
      skillRows.push(skillRow);
      continue;
    }

    const status = resolveToolRowStatus(
      row,
      rowIndex,
      planIndex.get(row.server) ?? [],
      currentIndex.get(row.server) ?? [],
      expected,
      previewToolCounts,
      issues,
    );
    switch (status.kind) {
      case "present":
        present += 1;
        break;
      case "package-offer":
        packageOffers += 1;
        break;
      case "address-offer":
        addressOffers += 1;
        break;
      case "blocked":
        blocked += 1;
        break;
      case "inconsistent":
        inconsistent += 1;
        break;
    }

    const toolRow: CrosswalkToolRow = Object.freeze({
      kind: "tool",
      rowIndex,
      rowNumber: rowIndex + 1,
      server: row.server,
      tool: row.tool,
      fingerprint: row.fingerprint,
      address: row.address,
      status,
      requiresFreshReview: status.kind === "inconsistent",
      readOnly: true,
    });
    rows.push(toolRow);
    toolRows.push(toolRow);
  }

  collectExtraPlanIssues(
    plan,
    previewServers,
    new Set(previewToolCounts.keys()),
    issues,
  );

  const counts: ServerOfferImportCrosswalkCounts = Object.freeze({
    totalRows: rows.length,
    skills: skillRows.length,
    tools: toolRows.length,
    present,
    packageOffers,
    addressOffers,
    blocked,
    inconsistent,
  });
  const requiresFreshReview = issues.length > 0;
  const partial: ServerOfferImportCrosswalk = {
    proposedOnly: true,
    readOnly: true,
    approval: "none",
    exposesAction: false,
    rows: Object.freeze(rows),
    toolRows: Object.freeze(toolRows),
    skillRows: Object.freeze(skillRows),
    counts,
    issues: Object.freeze(issues),
    requiresFreshReview,
    view: {
      title: "Import preview server status",
      body: [],
      announcement: null,
    },
  };
  const view: PickerView = Object.freeze({
    title: "Import preview server status",
    body: Object.freeze([serverOfferImportCrosswalkSection(partial)]),
    announcement: buildAnnouncement(counts, requiresFreshReview),
  });

  return Object.freeze({
    ...partial,
    view,
  });
}

/** Render a standalone read-only PickerView for an import preview and ServerPlan. */
export function serverOfferImportCrosswalkView(
  preview: ImportPreviewResult,
  plan: ServerPlan,
  known: readonly KnownServer[] = [],
): PickerView {
  return buildServerOfferImportCrosswalk(preview, plan, known).view;
}

/** Read-only comparison between two missing-server plans from a revised import. */

import type {
  ServerOffer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type BlockedServer = ServerPlan["blocked"][number];

export type ServerPlanStatus =
  "offered" | "present" | "blocked" | "absent" | "multiple";

export type ServerRevisionChangeKind =
  | "unchanged"
  | "package-revision"
  | "kind-switch"
  | "address-changed"
  | "tools-changed"
  | "status-changed"
  | "added"
  | "removed"
  | "multiple-entries";

export type ServerPlanEntrySummary = {
  readonly status: ServerPlanStatus;
  readonly offers: readonly ServerOffer[];
  readonly presentCount: number;
  readonly blocked: readonly BlockedServer[];
};

export type ServerOfferRevisionRow = {
  readonly server: string;
  readonly change: ServerRevisionChangeKind;
  readonly previous: ServerPlanEntrySummary;
  readonly current: ServerPlanEntrySummary;
  readonly addedTools: readonly string[];
  readonly removedTools: readonly string[];
  readonly commandChanged: boolean;
  readonly requiresFreshReview: boolean;
  readonly reviewNote: string;
};

export type ServerOfferRevisionDiff = {
  readonly readOnly: true;
  readonly carryForwardAnswers: false;
  readonly hasChanges: boolean;
  readonly rows: readonly ServerOfferRevisionRow[];
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function cloneOffer(offer: ServerOffer): ServerOffer {
  if (offer.kind === "runs-program") {
    return {
      server: offer.server,
      tools: [...offer.tools],
      kind: "runs-program",
      package: offer.package,
      version: offer.version,
      command: [...offer.command],
    };
  }
  return {
    server: offer.server,
    tools: [...offer.tools],
    kind: "contacts-address",
    url: offer.url,
    host: offer.host,
  };
}

function groupPlan(plan: ServerPlan): Map<string, ServerPlanEntrySummary> {
  const buckets = new Map<
    string,
    {
      offers: ServerOffer[];
      presentCount: number;
      blocked: BlockedServer[];
    }
  >();

  const ensure = (server: string) => {
    let bucket = buckets.get(server);
    if (bucket === undefined) {
      bucket = { offers: [], presentCount: 0, blocked: [] };
      buckets.set(server, bucket);
    }
    return bucket;
  };

  for (const offer of plan.offers) {
    ensure(offer.server).offers.push(cloneOffer(offer));
  }
  for (const server of plan.present) {
    ensure(server).presentCount += 1;
  }
  for (const blocked of plan.blocked) {
    ensure(blocked.server).blocked.push({
      server: blocked.server,
      reason: blocked.reason,
    });
  }

  const summaries = new Map<string, ServerPlanEntrySummary>();
  for (const [server, bucket] of buckets) {
    const total =
      bucket.offers.length + bucket.presentCount + bucket.blocked.length;
    let status: ServerPlanStatus;
    if (total === 0) {
      status = "absent";
    } else if (total > 1) {
      status = "multiple";
    } else if (bucket.offers.length === 1) {
      status = "offered";
    } else if (bucket.presentCount === 1) {
      status = "present";
    } else {
      status = "blocked";
    }
    summaries.set(server, {
      status,
      offers: bucket.offers,
      presentCount: bucket.presentCount,
      blocked: bucket.blocked,
    });
  }
  return summaries;
}

function absentSummary(): ServerPlanEntrySummary {
  return { status: "absent", offers: [], presentCount: 0, blocked: [] };
}

function orderedServerNames(
  previous: ServerPlan,
  current: ServerPlan,
): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  const add = (name: string) => {
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  };

  // Preserve current offer order first.
  for (const offer of current.offers) add(offer.server);
  for (const server of current.present) add(server);
  for (const blocked of current.blocked) add(blocked.server);

  // Then list servers that disappeared from the current plan.
  for (const offer of previous.offers) add(offer.server);
  for (const server of previous.present) add(server);
  for (const blocked of previous.blocked) add(blocked.server);

  return names;
}

function sameStringArray(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function diffTools(
  previousTools: readonly string[],
  currentTools: readonly string[],
): { addedTools: string[]; removedTools: string[] } {
  const previousCounts = new Map<string, number>();
  for (const tool of previousTools) {
    previousCounts.set(tool, (previousCounts.get(tool) ?? 0) + 1);
  }
  const currentCounts = new Map<string, number>();
  for (const tool of currentTools) {
    currentCounts.set(tool, (currentCounts.get(tool) ?? 0) + 1);
  }

  const remainingPrevious = new Map(previousCounts);
  const addedTools: string[] = [];
  for (const tool of currentTools) {
    const left = remainingPrevious.get(tool) ?? 0;
    if (left > 0) {
      remainingPrevious.set(tool, left - 1);
    } else {
      addedTools.push(tool);
    }
  }

  const remainingCurrent = new Map(currentCounts);
  const removedTools: string[] = [];
  for (const tool of previousTools) {
    const left = remainingCurrent.get(tool) ?? 0;
    if (left > 0) {
      remainingCurrent.set(tool, left - 1);
    } else {
      removedTools.push(tool);
    }
  }

  return { addedTools, removedTools };
}

function packageEcosystem(
  offer: Extract<ServerOffer, { kind: "runs-program" }>,
): string {
  return offer.command[0] === "docker" ? "oci" : "npm";
}

function canonicalOffer(offer: ServerOffer): string {
  if (offer.kind === "runs-program") {
    return JSON.stringify([
      "runs-program",
      offer.package,
      offer.version,
      offer.command,
      [...offer.tools].sort(),
    ]);
  }
  return JSON.stringify([
    "contacts-address",
    offer.url,
    offer.host,
    [...offer.tools].sort(),
  ]);
}

function canonicalSummary(summary: ServerPlanEntrySummary): string {
  return JSON.stringify([
    summary.status,
    summary.presentCount,
    summary.offers.map(canonicalOffer).sort(),
    summary.blocked.map((entry) => entry.reason).sort(),
  ]);
}

function blockedReasonText(reason: BlockedServer["reason"]): string {
  switch (reason) {
    case "no-address":
      return "no package or HTTPS address was provided";
    case "name-in-use":
      return "another server already uses this name with a different address";
    case "bad-address":
      return "the supplied package or HTTPS address is invalid or ambiguous";
  }
}

function statusLabel(status: ServerPlanStatus): string {
  switch (status) {
    case "offered":
      return "Offered";
    case "present":
      return "Already present";
    case "blocked":
      return "Blocked";
    case "absent":
      return "Not in plan";
    case "multiple":
      return "Multiple entries";
  }
}

function changeLabel(change: ServerRevisionChangeKind): string {
  switch (change) {
    case "unchanged":
      return "Unchanged";
    case "package-revision":
      return "Package revision";
    case "kind-switch":
      return "Switch between package and HTTPS";
    case "address-changed":
      return "Address changed";
    case "tools-changed":
      return "Tools changed at same address";
    case "status-changed":
      return "Status changed";
    case "added":
      return "Added in current plan";
    case "removed":
      return "Removed from current plan";
    case "multiple-entries":
      return "Multiple entries for this name";
  }
}

function reviewNoteFor(
  change: ServerRevisionChangeKind,
  previous: ServerPlanEntrySummary,
  current: ServerPlanEntrySummary,
  addedTools: readonly string[],
  removedTools: readonly string[],
): string {
  switch (change) {
    case "unchanged":
      return "No plan details changed for this server identity.";
    case "package-revision":
      return addedTools.length > 0 || removedTools.length > 0
        ? "The package version or command and its tool list changed. Review the revised program details freshly; earlier answers are not carried forward."
        : "The package version or command changed. Review the revised program details freshly; earlier answers are not carried forward.";
    case "kind-switch":
      return "This server switched between running a local package program and contacting an HTTPS address. Review what would run or be contacted freshly; earlier answers are not carried forward.";
    case "address-changed":
      return "The package identity or HTTPS address changed. Review the new destination freshly; earlier answers are not carried forward.";
    case "tools-changed":
      return "The server address is unchanged, but the listed tools changed. Review the added or removed tools freshly; earlier answers are not carried forward.";
    case "status-changed":
      return `Status changed from ${statusLabel(previous.status).toLowerCase()} to ${statusLabel(current.status).toLowerCase()}. Review this server's current state freshly; earlier answers are not carried forward.`;
    case "added":
      return "This server did not appear in the previous plan. Review it from scratch before making any decision.";
    case "removed":
      return "This server appeared in the previous plan but is absent from the current plan. Any earlier answer for it no longer applies.";
    case "multiple-entries":
      return "Multiple entries share this server name in a plan. Resolve the ambiguity and review all details freshly; earlier answers are not carried forward.";
  }
}

function classifyServer(
  server: string,
  previous: ServerPlanEntrySummary,
  current: ServerPlanEntrySummary,
): ServerOfferRevisionRow {
  let change: ServerRevisionChangeKind = "unchanged";
  let addedTools: string[] = [];
  let removedTools: string[] = [];
  let commandChanged = false;

  if (previous.status === "multiple" || current.status === "multiple") {
    change =
      canonicalSummary(previous) === canonicalSummary(current)
        ? "unchanged"
        : "multiple-entries";
  } else if (previous.status === "absent" && current.status !== "absent") {
    change = "added";
  } else if (previous.status !== "absent" && current.status === "absent") {
    change = "removed";
  } else if (previous.status === "offered" && current.status === "offered") {
    const prevOffer = previous.offers[0]!;
    const currOffer = current.offers[0]!;
    const toolDiff = diffTools(prevOffer.tools, currOffer.tools);
    addedTools = toolDiff.addedTools;
    removedTools = toolDiff.removedTools;
    const toolsChanged = addedTools.length > 0 || removedTools.length > 0;

    if (prevOffer.kind !== currOffer.kind) {
      change = "kind-switch";
      commandChanged = true;
    } else if (
      prevOffer.kind === "runs-program" &&
      currOffer.kind === "runs-program"
    ) {
      commandChanged = !sameStringArray(prevOffer.command, currOffer.command);
      const samePackage =
        prevOffer.package === currOffer.package &&
        packageEcosystem(prevOffer) === packageEcosystem(currOffer);
      if (!samePackage) {
        change = "address-changed";
      } else if (prevOffer.version !== currOffer.version || commandChanged) {
        change = "package-revision";
      } else if (toolsChanged) {
        change = "tools-changed";
      } else {
        change = "unchanged";
      }
    } else if (
      prevOffer.kind === "contacts-address" &&
      currOffer.kind === "contacts-address"
    ) {
      if (
        prevOffer.url !== currOffer.url ||
        prevOffer.host !== currOffer.host
      ) {
        change = "address-changed";
      } else if (toolsChanged) {
        change = "tools-changed";
      } else {
        change = "unchanged";
      }
    }
  } else if (previous.status === "present" && current.status === "present") {
    change = "unchanged";
  } else if (previous.status === "blocked" && current.status === "blocked") {
    change =
      previous.blocked[0]!.reason === current.blocked[0]!.reason
        ? "unchanged"
        : "status-changed";
  } else {
    change = "status-changed";
  }

  return {
    server,
    change,
    previous,
    current,
    addedTools,
    removedTools,
    commandChanged,
    requiresFreshReview: change !== "unchanged",
    reviewNote: reviewNoteFor(
      change,
      previous,
      current,
      addedTools,
      removedTools,
    ),
  };
}

function renderToolsList(tools: readonly string[]): ViewNode {
  if (tools.length === 0) return el("dd", {}, "None listed.");
  return el(
    "dd",
    {},
    el(
      "ul",
      {},
      ...tools.map((tool) => el("li", {}, el("code", {}, clean(tool)))),
    ),
  );
}

function renderOfferSummary(offer: ServerOffer): ViewNode {
  if (offer.kind === "runs-program") {
    const commandNode: ViewNode =
      offer.command.length === 0
        ? el("dd", {}, "No command arguments listed.")
        : el(
            "dd",
            {},
            el(
              "ol",
              {},
              ...offer.command.map((arg) =>
                el("li", {}, el("code", {}, clean(arg))),
              ),
            ),
          );
    return el(
      "dl",
      {},
      el("dt", {}, "Kind"),
      el("dd", {}, "Runs a program"),
      el("dt", {}, "Package"),
      el("dd", {}, el("code", {}, clean(offer.package))),
      el("dt", {}, "Version"),
      el("dd", {}, el("code", {}, clean(offer.version))),
      el("dt", {}, "Command arguments (inert text)"),
      commandNode,
      el("dt", {}, "Tools"),
      renderToolsList(offer.tools),
    );
  }
  return el(
    "dl",
    {},
    el("dt", {}, "Kind"),
    el("dd", {}, "Contacts an HTTPS address"),
    el("dt", {}, "HTTPS address (inert text)"),
    el("dd", {}, el("code", {}, clean(offer.url))),
    el("dt", {}, "Host"),
    el("dd", {}, el("code", {}, clean(offer.host))),
    el("dt", {}, "Tools"),
    renderToolsList(offer.tools),
  );
}

function renderEntrySummary(
  label: string,
  summary: ServerPlanEntrySummary,
): ViewNode {
  const children: ViewNode[] = [
    el("p", {}, `${label}: ${statusLabel(summary.status)}.`),
  ];

  if (summary.offers.length > 0) {
    for (const offer of summary.offers) {
      children.push(renderOfferSummary(offer));
    }
  }
  if (summary.presentCount > 0) {
    children.push(
      el(
        "p",
        {},
        summary.presentCount === 1
          ? "Already present in the local setup."
          : `Listed as already present ${summary.presentCount} times.`,
      ),
    );
  }
  if (summary.blocked.length > 0) {
    children.push(
      el(
        "ul",
        {},
        ...summary.blocked.map((entry) =>
          el("li", {}, `Blocked: ${blockedReasonText(entry.reason)}.`),
        ),
      ),
    );
  }
  if (summary.status === "absent") {
    children.push(el("p", {}, "Not listed in this plan."));
  }

  return el("div", {}, ...children);
}

function renderRow(row: ServerOfferRevisionRow): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, clean(row.server)),
    el("p", {}, `Change: ${changeLabel(row.change)}.`),
    renderEntrySummary("Previous", row.previous),
    renderEntrySummary("Current", row.current),
  ];

  if (row.addedTools.length > 0) {
    children.push(
      el(
        "p",
        {},
        "Added tools: ",
        ...row.addedTools.flatMap((tool, index) =>
          index === 0
            ? [el("code", {}, clean(tool))]
            : [", ", el("code", {}, clean(tool))],
        ),
      ),
    );
  }
  if (row.removedTools.length > 0) {
    children.push(
      el(
        "p",
        {},
        "Removed tools: ",
        ...row.removedTools.flatMap((tool, index) =>
          index === 0
            ? [el("code", {}, clean(tool))]
            : [", ", el("code", {}, clean(tool))],
        ),
      ),
    );
  }

  children.push(el("p", {}, row.reviewNote));
  return el("li", {}, ...children);
}

/**
 * Compare two missing-server plans by server identity without carrying answers forward.
 * Preserves the current offer order and uses only existing displayable ServerPlan fields.
 */
export function serverOfferRevisionDiff(
  previous: ServerPlan,
  current: ServerPlan,
): ServerOfferRevisionDiff {
  const previousByServer = groupPlan(previous);
  const currentByServer = groupPlan(current);
  const names = orderedServerNames(previous, current);

  const rows = names.map((server) =>
    classifyServer(
      server,
      previousByServer.get(server) ?? absentSummary(),
      currentByServer.get(server) ?? absentSummary(),
    ),
  );

  const changedCount = rows.filter((row) => row.requiresFreshReview).length;
  const hasChanges = changedCount > 0;

  const summaryText =
    rows.length === 0
      ? "No servers appear in either missing-server plan."
      : hasChanges
        ? `${changedCount} of ${rows.length} ${rows.length === 1 ? "server" : "servers"} changed between plans.`
        : `No changes across ${rows.length} ${rows.length === 1 ? "server" : "servers"}.`;

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "This comparison is read-only. Nothing is connected, installed, started, saved, or approved, no keys are handled, and no agent settings are changed.",
    ),
    el(
      "p",
      {},
      "A revised import can change what program runs, what HTTPS address is contacted, which tools are exposed, or whether a server is offered, already present, or blocked. Earlier answers are not carried forward, so review every changed detail freshly before agreeing to any server.",
    ),
    el("p", {}, summaryText),
  ];

  if (rows.length > 0) {
    body.push(el("ul", {}, ...rows.map(renderRow)));
  }

  const announcement = hasChanges
    ? `${changedCount} of ${rows.length} ${rows.length === 1 ? "server" : "servers"} changed. Read-only comparison; earlier answers are not carried forward.`
    : `${summaryText} Read-only comparison; earlier answers are not carried forward.`;

  return {
    readOnly: true,
    carryForwardAnswers: false,
    hasChanges,
    rows,
    view: {
      title: "Compare revised missing-server plans",
      body,
      announcement,
    },
  };
}

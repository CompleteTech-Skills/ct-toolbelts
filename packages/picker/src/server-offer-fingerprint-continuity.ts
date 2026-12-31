/** Read-only continuity view explaining tool fingerprint changes across missing-server offers. */

import {
  planServerOffers,
  type KnownServer,
  type ServerOffer,
} from "../../core/src/missing-server-offer.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { ReviewedServer } from "./server-offer-definition-review.ts";
import {
  serverOfferDetailsView,
  type ServerOfferChoice,
} from "./server-offer-details.ts";

export type ToolFingerprintChangeKind =
  "changed" | "added" | "removed" | "unchanged";

export type ToolFingerprintChange = {
  readonly name: string;
  readonly status: ToolFingerprintChangeKind;
  readonly previousFingerprint: string | null;
  readonly currentFingerprint: string | null;
};

export type ServerFingerprintContinuityStatus =
  | "tools-changed"
  | "unchanged"
  | "address-changed"
  | "kind-changed"
  | "added"
  | "removed"
  | "ambiguous";

export type ServerFingerprintContinuityRow = {
  readonly server: string;
  readonly status: ServerFingerprintContinuityStatus;
  readonly sameAddress: boolean;
  readonly previousOffer: ServerOffer | null;
  readonly currentOffer: ServerOffer | null;
  readonly previousAddress: string | null;
  readonly currentAddress: string | null;
  readonly tools: readonly ToolFingerprintChange[];
  readonly counts: {
    readonly changed: number;
    readonly added: number;
    readonly removed: number;
    readonly unchanged: number;
  };
  readonly requiresFreshReview: boolean;
  readonly note: string;
};

export type ServerOfferFingerprintContinuityInput = {
  readonly previousServers: readonly ReviewedServer[];
  readonly currentServers: readonly ReviewedServer[];
  readonly known?: readonly KnownServer[];
  /** Earlier choices are accepted only to keep them out of new controls. */
  readonly previousChoices?: readonly ServerOfferChoice[];
  readonly previewId?: string;
};

export type ServerOfferFingerprintContinuityResult = {
  readonly readOnly: true;
  readonly carryForwardAnswers: false;
  readonly hasChanges: boolean;
  readonly rows: readonly ServerFingerprintContinuityRow[];
  readonly detailsView: PickerView;
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function clean(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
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

function packageEcosystem(
  offer: Extract<ServerOffer, { kind: "runs-program" }>,
): "oci" | "npm" {
  return offer.command[0] === "docker" ? "oci" : "npm";
}

function formatAddress(offer: ServerOffer): string {
  if (offer.kind === "contacts-address") return offer.url;
  return `${packageEcosystem(offer)}:${offer.package}@${offer.version}`;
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

function sameAddress(left: ServerOffer, right: ServerOffer): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "contacts-address" && right.kind === "contacts-address") {
    return left.url === right.url && left.host === right.host;
  }
  if (left.kind === "runs-program" && right.kind === "runs-program") {
    return (
      packageEcosystem(left) === packageEcosystem(right) &&
      left.package === right.package &&
      left.version === right.version &&
      sameStringArray(left.command, right.command)
    );
  }
  return false;
}

type OfferedGroup = {
  readonly offers: ServerOffer[];
  readonly sources: ReviewedServer[];
};

function groupOffered(
  servers: readonly ReviewedServer[],
  known: readonly KnownServer[],
): {
  readonly plan: ReturnType<typeof planServerOffers>;
  readonly groups: Map<string, OfferedGroup>;
} {
  const plan = planServerOffers(servers, known);
  const groups = new Map<string, OfferedGroup>();

  const ensure = (serverName: string): OfferedGroup => {
    let group = groups.get(serverName);
    if (group === undefined) {
      group = { offers: [], sources: [] };
      groups.set(serverName, group);
    }
    return group;
  };

  for (const offer of plan.offers) {
    ensure(offer.server).offers.push(cloneOffer(offer));
  }

  for (const source of servers) {
    if (!groups.has(source.server)) continue;
    const singlePlan = planServerOffers([source], known);
    if (singlePlan.offers.length === 1) {
      ensure(source.server).sources.push({
        ...source,
        tools: source.tools.map((tool) => ({
          name: tool.name,
          fingerprint: tool.fingerprint,
        })),
      });
    }
  }

  return { plan, groups };
}

function indexFingerprints(
  tools: readonly { readonly name: string; readonly fingerprint: string }[],
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const tool of tools) {
    const list = map.get(tool.name);
    if (list === undefined) {
      map.set(tool.name, [tool.fingerprint]);
    } else {
      list.push(tool.fingerprint);
    }
  }
  for (const list of map.values()) {
    list.sort(compareStrings);
  }
  return map;
}

const statusOrder: Readonly<Record<ToolFingerprintChangeKind, number>> = {
  changed: 0,
  added: 1,
  removed: 2,
  unchanged: 3,
};

function diffToolFingerprints(
  previous: ReviewedServer | null,
  current: ReviewedServer | null,
): ToolFingerprintChange[] {
  const prevMap =
    previous === null
      ? new Map<string, string[]>()
      : indexFingerprints(previous.tools);
  const currMap =
    current === null
      ? new Map<string, string[]>()
      : indexFingerprints(current.tools);

  const names = new Set<string>([...prevMap.keys(), ...currMap.keys()]);
  const changes: ToolFingerprintChange[] = [];

  for (const name of names) {
    const prevList = prevMap.get(name) ?? [];
    const currList = currMap.get(name) ?? [];

    const prevCounts = new Map<string, number>();
    for (const fp of prevList) {
      prevCounts.set(fp, (prevCounts.get(fp) ?? 0) + 1);
    }

    const unmatchedCurr: string[] = [];
    for (const fp of currList) {
      const remaining = prevCounts.get(fp) ?? 0;
      if (remaining > 0) {
        prevCounts.set(fp, remaining - 1);
        changes.push({
          name,
          status: "unchanged",
          previousFingerprint: fp,
          currentFingerprint: fp,
        });
      } else {
        unmatchedCurr.push(fp);
      }
    }

    const unmatchedPrev: string[] = [];
    for (const [fp, count] of prevCounts) {
      for (let i = 0; i < count; i += 1) {
        unmatchedPrev.push(fp);
      }
    }
    unmatchedPrev.sort(compareStrings);
    unmatchedCurr.sort(compareStrings);

    const pairedCount = Math.min(unmatchedPrev.length, unmatchedCurr.length);
    for (let i = 0; i < pairedCount; i += 1) {
      changes.push({
        name,
        status: "changed",
        previousFingerprint: unmatchedPrev[i]!,
        currentFingerprint: unmatchedCurr[i]!,
      });
    }
    for (let i = pairedCount; i < unmatchedPrev.length; i += 1) {
      changes.push({
        name,
        status: "removed",
        previousFingerprint: unmatchedPrev[i]!,
        currentFingerprint: null,
      });
    }
    for (let i = pairedCount; i < unmatchedCurr.length; i += 1) {
      changes.push({
        name,
        status: "added",
        previousFingerprint: null,
        currentFingerprint: unmatchedCurr[i]!,
      });
    }
  }

  changes.sort(
    (left, right) =>
      statusOrder[left.status] - statusOrder[right.status] ||
      compareStrings(left.name, right.name) ||
      compareStrings(
        left.previousFingerprint ?? "",
        right.previousFingerprint ?? "",
      ) ||
      compareStrings(
        left.currentFingerprint ?? "",
        right.currentFingerprint ?? "",
      ),
  );

  return changes;
}

function countChanges(tools: readonly ToolFingerprintChange[]) {
  let changed = 0;
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const tool of tools) {
    if (tool.status === "changed") changed += 1;
    else if (tool.status === "added") added += 1;
    else if (tool.status === "removed") removed += 1;
    else unchanged += 1;
  }
  return { changed, added, removed, unchanged };
}

function orderedServerNames(
  previous: ReturnType<typeof planServerOffers>,
  current: ReturnType<typeof planServerOffers>,
): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  const add = (name: string) => {
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  };
  for (const offer of current.offers) add(offer.server);
  for (const offer of previous.offers) add(offer.server);
  return names;
}

function noteFor(status: ServerFingerprintContinuityStatus): string {
  switch (status) {
    case "tools-changed":
      return "The package or HTTPS address is unchanged, but the requested tools or their recorded fingerprints changed. Earlier choices are not copied into new controls; review the updated definitions freshly.";
    case "unchanged":
      return "The package or HTTPS address and all recorded tool fingerprints match the earlier offer. Earlier choices are still not copied into new controls.";
    case "address-changed":
      return "The package version, command, or HTTPS address changed. Earlier choices are not copied into new controls; review the current offer freshly.";
    case "kind-changed":
      return "This server switched between running a local program and contacting an HTTPS address. Earlier choices are not copied into new controls; review the current offer freshly.";
    case "added":
      return "This server was not offered in the earlier input. Review its package or address and tool definitions freshly.";
    case "removed":
      return "This server was offered in the earlier input but is no longer offered. Any earlier choice for it no longer applies.";
    case "ambiguous":
      return "Multiple offered entries share this server name, so tool fingerprints cannot be compared safely. Resolve the duplicate entry and review freshly.";
  }
}

function statusLabel(status: ServerFingerprintContinuityStatus): string {
  switch (status) {
    case "tools-changed":
      return "Tools changed at same address";
    case "unchanged":
      return "Unchanged";
    case "address-changed":
      return "Address changed";
    case "kind-changed":
      return "Execution kind changed";
    case "added":
      return "Added server";
    case "removed":
      return "Removed server";
    case "ambiguous":
      return "Multiple entries for server name";
  }
}

function toolStatusLabel(status: ToolFingerprintChangeKind): string {
  switch (status) {
    case "changed":
      return "Changed definition";
    case "added":
      return "Added tool";
    case "removed":
      return "Removed tool";
    case "unchanged":
      return "Unchanged tool";
  }
}

function classifyServer(
  server: string,
  prevGroup: OfferedGroup | undefined,
  currGroup: OfferedGroup | undefined,
): ServerFingerprintContinuityRow {
  const prevCount = prevGroup?.offers.length ?? 0;
  const currCount = currGroup?.offers.length ?? 0;

  if (prevCount > 1 || currCount > 1) {
    const currentOffer = currCount === 1 ? currGroup!.offers[0]! : null;
    const previousOffer = prevCount === 1 ? prevGroup!.offers[0]! : null;
    return {
      server,
      status: "ambiguous",
      sameAddress: false,
      previousOffer,
      currentOffer,
      previousAddress: previousOffer ? formatAddress(previousOffer) : null,
      currentAddress: currentOffer ? formatAddress(currentOffer) : null,
      tools: [],
      counts: { changed: 0, added: 0, removed: 0, unchanged: 0 },
      requiresFreshReview: true,
      note: noteFor("ambiguous"),
    };
  }

  const previousOffer = prevCount === 1 ? prevGroup!.offers[0]! : null;
  const currentOffer = currCount === 1 ? currGroup!.offers[0]! : null;
  const previousSource =
    prevGroup !== undefined && prevGroup.sources.length === 1
      ? prevGroup.sources[0]!
      : null;
  const currentSource =
    currGroup !== undefined && currGroup.sources.length === 1
      ? currGroup.sources[0]!
      : null;

  const tools = diffToolFingerprints(previousSource, currentSource);
  const counts = countChanges(tools);
  const addressMatches =
    previousOffer !== null && currentOffer !== null
      ? sameAddress(previousOffer, currentOffer)
      : false;

  let status: ServerFingerprintContinuityStatus;
  if (previousOffer === null) {
    status = "added";
  } else if (currentOffer === null) {
    status = "removed";
  } else if (previousOffer.kind !== currentOffer.kind) {
    status = "kind-changed";
  } else if (!addressMatches) {
    status = "address-changed";
  } else if (counts.changed > 0 || counts.added > 0 || counts.removed > 0) {
    status = "tools-changed";
  } else {
    status = "unchanged";
  }

  return {
    server,
    status,
    sameAddress: addressMatches,
    previousOffer,
    currentOffer,
    previousAddress: previousOffer ? formatAddress(previousOffer) : null,
    currentAddress: currentOffer ? formatAddress(currentOffer) : null,
    tools,
    counts,
    requiresFreshReview: status !== "unchanged",
    note: noteFor(status),
  };
}

function renderToolItem(tool: ToolFingerprintChange): ViewNode {
  const details: ViewNode[] = [
    el("strong", {}, toolStatusLabel(tool.status)),
    ": ",
    el("code", {}, clean(tool.name)),
  ];

  if (tool.status === "changed") {
    details.push(
      el(
        "dl",
        {},
        el("dt", {}, "Previous fingerprint"),
        el("dd", {}, el("code", {}, clean(tool.previousFingerprint ?? ""))),
        el("dt", {}, "Current fingerprint"),
        el("dd", {}, el("code", {}, clean(tool.currentFingerprint ?? ""))),
      ),
    );
  } else if (tool.status === "added") {
    details.push(
      el(
        "dl",
        {},
        el("dt", {}, "Current fingerprint"),
        el("dd", {}, el("code", {}, clean(tool.currentFingerprint ?? ""))),
      ),
    );
  } else if (tool.status === "removed") {
    details.push(
      el(
        "dl",
        {},
        el("dt", {}, "Previous fingerprint"),
        el("dd", {}, el("code", {}, clean(tool.previousFingerprint ?? ""))),
      ),
    );
  } else {
    details.push(
      el(
        "dl",
        {},
        el("dt", {}, "Recorded fingerprint"),
        el("dd", {}, el("code", {}, clean(tool.currentFingerprint ?? ""))),
      ),
    );
  }

  return el("li", {}, ...details);
}

function renderRow(row: ServerFingerprintContinuityRow): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, clean(row.server)),
    el("p", {}, `Status: ${statusLabel(row.status)}.`),
  ];

  const meta: ViewNode[] = [];
  if (row.previousAddress !== null) {
    meta.push(
      el("dt", {}, "Previous package or address"),
      el("dd", {}, el("code", {}, clean(row.previousAddress))),
    );
  }
  if (row.currentAddress !== null) {
    meta.push(
      el("dt", {}, "Current package or address"),
      el("dd", {}, el("code", {}, clean(row.currentAddress))),
    );
  }
  if (meta.length > 0) {
    children.push(el("dl", {}, ...meta));
  }

  if (row.tools.length === 0) {
    children.push(el("p", {}, "No tool definitions listed."));
  } else {
    children.push(
      el(
        "p",
        {},
        `Changed: ${row.counts.changed}; added: ${row.counts.added}; removed: ${row.counts.removed}; unchanged: ${row.counts.unchanged}.`,
      ),
      el("ul", {}, ...row.tools.map(renderToolItem)),
    );
  }

  children.push(el("p", {}, row.note));
  return el("li", {}, ...children);
}

/**
 * Compare earlier and current offline offer inputs by server name and exact tool name.
 * Keeps the existing details view visible with fresh, unchecked controls.
 */
export function serverOfferFingerprintContinuity(
  input: ServerOfferFingerprintContinuityInput,
): ServerOfferFingerprintContinuityResult {
  const known = input.known ?? [];
  const previous = groupOffered(input.previousServers, known);
  const current = groupOffered(input.currentServers, known);
  const names = orderedServerNames(previous.plan, current.plan);

  const rows = names.map((server) =>
    classifyServer(
      server,
      previous.groups.get(server),
      current.groups.get(server),
    ),
  );

  const changedCount = rows.filter((row) => row.requiresFreshReview).length;
  const hasChanges = changedCount > 0;
  const hadPreviousChoices =
    input.previousChoices !== undefined && input.previousChoices.length > 0;

  const detailsNotice = hadPreviousChoices
    ? "Earlier choices were not copied into these controls. Review each current server and tool definition freshly before recording any new choice."
    : "Review each current server and tool definition freshly. No earlier choices are carried forward.";

  // Never pass input.previousChoices into serverOfferDetailsView so controls stay unchecked.
  const detailsView = serverOfferDetailsView(current.plan, {
    previewId: input.previewId,
    notice: detailsNotice,
  });

  const summary =
    rows.length === 0
      ? "No missing servers appear in either offer input."
      : hasChanges
        ? `${changedCount} of ${rows.length} ${rows.length === 1 ? "server" : "servers"} changed between the earlier and current offer inputs.`
        : `No tool or address changes across ${rows.length} ${rows.length === 1 ? "server" : "servers"}.`;

  const comparisonBody: ViewNode[] = [
    el(
      "section",
      {},
      el("h2", {}, "Tool fingerprint changes"),
      el(
        "p",
        {},
        "Read-only offline comparison by server and exact tool name. Nothing is installed, contacted, executed, granted permission, or saved, and no keys are handled.",
      ),
      el(
        "p",
        {},
        "A recorded fingerprint identifies the reviewed tool definition; it cannot attest to remote behavior.",
      ),
      el("p", {}, summary),
      ...(rows.length === 0 ? [] : [el("ul", {}, ...rows.map(renderRow))]),
    ),
    el(
      "section",
      {},
      el("h2", {}, "Current server offer details"),
      ...detailsView.body,
    ),
  ];

  const announcement = hasChanges
    ? `${changedCount} of ${rows.length} ${rows.length === 1 ? "server" : "servers"} changed. Earlier choices were not copied into new controls.`
    : `${summary} Earlier choices were not copied into new controls.`;

  return {
    readOnly: true,
    carryForwardAnswers: false,
    hasChanges,
    rows,
    detailsView,
    view: {
      title: "Review tool fingerprint changes",
      body: comparisonBody,
      announcement,
    },
  };
}

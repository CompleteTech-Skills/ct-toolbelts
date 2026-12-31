/** Read-only explanation of how declined server offers affect an imported belt. */

import type {
  Belt,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import type { KnownServer } from "../../core/src/missing-server-offer.ts";
import {
  buildServerRefusalRemainder,
  type ExcludedReason,
  type ExcludedServerEntry,
  type PendingServerOffer,
  type ServerOfferAnswer,
  type ServerRefusalRemainder,
  type SetupNeededServer,
} from "../../core/src/server-refusal-remainder.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ToolAddressKind = "package" | "url" | "missing" | "ambiguous";

export type ToolEntryStatus =
  "present" | "refused" | "blocked" | "pending" | "needs-setup";

export type ToolNameCoverageStatus =
  | "available"
  | "still-present-elsewhere"
  | "disappeared-refused"
  | "disappeared-blocked"
  | "unresolved";

export type ToolCoverageEntry = {
  readonly itemIndex: number;
  readonly server: string;
  readonly address: string | null;
  readonly addressKind: ToolAddressKind;
  readonly tool: string;
  readonly fingerprint: string;
  readonly status: ToolEntryStatus;
  readonly excludedReason?: ExcludedReason;
};

export type ToolNameCoverage = {
  readonly tool: string;
  readonly status: ToolNameCoverageStatus;
  readonly originalEntries: readonly ToolCoverageEntry[];
  readonly remainingEntries: readonly ToolCoverageEntry[];
  readonly refusedEntries: readonly ToolCoverageEntry[];
  readonly blockedEntries: readonly ToolCoverageEntry[];
  readonly pendingEntries: readonly ToolCoverageEntry[];
  readonly needsSetupEntries: readonly ToolCoverageEntry[];
  readonly distinctServers: readonly string[];
  /** Valid package specifications and normalized HTTPS URLs in first-seen order. */
  readonly distinctAddresses: readonly string[];
  readonly distinctFingerprints: readonly string[];
  readonly hasDistinctFingerprints: boolean;
  readonly hasSeparateAddresses: boolean;
  readonly matchingFingerprintOnSeparateAddresses: boolean;
  readonly hasExplicitRefusal: boolean;
  readonly hasBlockedEntry: boolean;
  readonly hasUnansweredOffer: boolean;
  readonly hasNeedsSetup: boolean;
  readonly explanation: string;
};

export type UnaffectedSkill = {
  readonly itemIndex: number;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly found_on?: readonly string[];
};

export type ServerChoiceImpactOptions = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
  readonly answers?:
    | ReadonlyMap<string, ServerOfferAnswer>
    | Readonly<Record<string, ServerOfferAnswer>>;
};

export type ServerChoiceImpact = {
  readonly proposedOnly: true;
  readonly remainderResult: ServerRefusalRemainder;
  readonly originalInventory: readonly ToolCoverageEntry[];
  readonly toolCoverage: readonly ToolNameCoverage[];
  readonly disappearedTools: readonly ToolNameCoverage[];
  readonly stillPresentTools: readonly ToolNameCoverage[];
  readonly unresolvedTools: readonly ToolNameCoverage[];
  readonly unaffectedTools: readonly ToolNameCoverage[];
  readonly unaffectedSkills: readonly UnaffectedSkill[];
  readonly explicitRefusals: readonly ExcludedServerEntry[];
  readonly blockedServers: readonly ExcludedServerEntry[];
  readonly pendingOffers: readonly PendingServerOffer[];
  readonly needsSetup: readonly SetupNeededServer[];
  readonly hasExplicitRefusals: boolean;
  readonly hasUnresolvedChoices: boolean;
  readonly emptyRemainder: boolean;
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function addressForItem(item: ToolServerItem): {
  address: string | null;
  addressKind: ToolAddressKind;
} {
  if (item.package !== undefined && item.url !== undefined) {
    return { address: null, addressKind: "ambiguous" };
  }
  if (item.package !== undefined) {
    return { address: item.package, addressKind: "package" };
  }
  if (item.url !== undefined) {
    return { address: item.url, addressKind: "url" };
  }
  return { address: null, addressKind: "missing" };
}

function buildAddressLabels(entries: readonly ToolCoverageEntry[]) {
  const labels = new Map<number, string>();
  // Group by visible URL, then by full normalized URL, in belt order.
  const groups = new Map<string, Map<string, number[]>>();
  for (const { itemIndex, address, addressKind, excludedReason } of entries) {
    if (labels.has(itemIndex)) continue;
    if (address === null) {
      labels.set(
        itemIndex,
        addressKind === "ambiguous" ? "ambiguous address" : "no address",
      );
    } else if (excludedReason === "bad-address") {
      labels.set(itemIndex, "invalid address");
    } else if (addressKind === "package") {
      labels.set(itemIndex, address);
    } else {
      const url = new URL(address);
      const display = `${url.origin}${url.pathname}`;
      // Keep the supplied spelling when it needs no redaction.
      labels.set(itemIndex, /[?#]/.test(address) ? display : address);
      const variants = groups.get(display) ?? new Map<string, number[]>();
      const indices = variants.get(url.href) ?? [];
      indices.push(itemIndex);
      variants.set(url.href, indices);
      groups.set(display, variants);
    }
  }

  for (const [display, variants] of groups) {
    if (variants.size < 2) continue;
    let number = 1;
    for (const indices of variants.values()) {
      const label = `${display} [address ${number++}]`;
      for (const index of indices) labels.set(index, label);
    }
  }
  return labels;
}

function uniqueValues<T>(values: readonly T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function summarizeAddresses(entries: readonly ToolCoverageEntry[]) {
  const addresses = new Set<string>();
  const firstAddressByFingerprint = new Map<string, string>();
  let matchingFingerprintOnSeparateAddresses = false;
  for (const entry of entries) {
    // The planner validates supplied addresses before checking for name conflicts.
    if (entry.address === null || entry.excludedReason === "bad-address")
      continue;
    const address =
      entry.addressKind === "url" ? new URL(entry.address).href : entry.address;
    addresses.add(address);
    const first = firstAddressByFingerprint.get(entry.fingerprint);
    if (first === undefined) {
      firstAddressByFingerprint.set(entry.fingerprint, address);
    } else if (first !== address) {
      matchingFingerprintOnSeparateAddresses = true;
    }
  }
  return {
    distinctAddresses: [...addresses],
    hasSeparateAddresses: addresses.size > 1,
    matchingFingerprintOnSeparateAddresses,
  };
}

function buildEntryStatusMap(remainderResult: ServerRefusalRemainder): Map<
  number,
  {
    status: ToolEntryStatus;
    excludedReason?: ExcludedReason;
  }
> {
  const statusByItem = new Map<
    number,
    { status: ToolEntryStatus; excludedReason?: ExcludedReason }
  >();
  for (const entry of remainderResult.presentServers) {
    statusByItem.set(entry.itemIndex, { status: "present" });
  }
  for (const entry of remainderResult.excluded) {
    statusByItem.set(
      entry.itemIndex,
      entry.reason === "refused"
        ? { status: "refused", excludedReason: "refused" }
        : { status: "blocked", excludedReason: entry.reason },
    );
  }
  for (const entry of remainderResult.pendingOffers) {
    statusByItem.set(entry.itemIndex, { status: "pending" });
  }
  for (const entry of remainderResult.needsSetup) {
    statusByItem.set(entry.itemIndex, { status: "needs-setup" });
  }
  return statusByItem;
}

function describeEntry(entry: ToolCoverageEntry, addressLabel: string): string {
  const statusText =
    entry.status === "present"
      ? "present"
      : entry.status === "refused"
        ? "explicitly refused"
        : entry.status === "blocked"
          ? `blocked (${entry.excludedReason ?? "excluded"})`
          : entry.status === "pending"
            ? "unanswered"
            : "awaiting separate setup (not installed)";
  return `${entry.server} (${addressLabel}, ${entry.fingerprint}, ${statusText})`;
}

function buildToolExplanation(
  tool: string,
  status: ToolNameCoverageStatus,
  originalEntries: readonly ToolCoverageEntry[],
  remainingEntries: readonly ToolCoverageEntry[],
  hasDistinctFingerprints: boolean,
  matchingFingerprintOnSeparateAddresses: boolean,
  hasExplicitRefusal: boolean,
  hasBlockedEntry: boolean,
  hasUnansweredOffer: boolean,
  hasNeedsSetup: boolean,
): string {
  if (status === "available") {
    return originalEntries.length > 1
      ? `Tool ${tool} remains present across all ${originalEntries.length} original server entries.`
      : `Tool ${tool} remains present on ${originalEntries[0]!.server}.`;
  }

  if (status === "still-present-elsewhere") {
    const parts: string[] = [
      `Tool ${tool} remains present on ${remainingEntries.map((entry) => entry.server).join(", ")}, while other entries are not in the remainder.`,
    ];
    if (hasDistinctFingerprints) {
      parts.push(
        "Entries with this name have different definitions (fingerprints) and are not interchangeable.",
      );
    } else if (matchingFingerprintOnSeparateAddresses) {
      parts.push(
        "Entries share a matching definition (fingerprint) at separate addresses; they remain distinct server entries and are not treated as interchangeable.",
      );
    } else {
      parts.push(
        "Entries with the same name remain distinct by server and fingerprint and are not treated as interchangeable.",
      );
    }
    return parts.join(" ");
  }

  if (status === "disappeared-refused") {
    const reason = hasBlockedEntry
      ? "explicit refusal and blocking rules"
      : "explicit refusal";
    return `Tool ${tool} disappears entirely from the remainder because of ${reason}.`;
  }

  if (status === "disappeared-blocked") {
    return `Tool ${tool} disappears entirely from the remainder because its server entry is blocked.`;
  }

  const reasons: string[] = [];
  if (hasExplicitRefusal) reasons.push("explicitly refused");
  if (hasBlockedEntry) reasons.push("blocked");
  if (hasUnansweredOffer) reasons.push("unanswered");
  if (hasNeedsSetup) reasons.push("awaiting separate setup (not installed)");
  return `Tool ${tool} is not present in the remainder yet, with unresolved choices distinct from explicit refusals (${reasons.join(", ")}).`;
}

function classifyToolName(
  tool: string,
  originalEntries: readonly ToolCoverageEntry[],
): ToolNameCoverage {
  const remainingEntries = originalEntries.filter(
    (entry) => entry.status === "present",
  );
  const refusedEntries = originalEntries.filter(
    (entry) => entry.status === "refused",
  );
  const blockedEntries = originalEntries.filter(
    (entry) => entry.status === "blocked",
  );
  const pendingEntries = originalEntries.filter(
    (entry) => entry.status === "pending",
  );
  const needsSetupEntries = originalEntries.filter(
    (entry) => entry.status === "needs-setup",
  );

  const distinctServers = uniqueValues(
    originalEntries.map((entry) => entry.server),
  );
  const {
    distinctAddresses,
    hasSeparateAddresses,
    matchingFingerprintOnSeparateAddresses,
  } = summarizeAddresses(originalEntries);
  const distinctFingerprints = uniqueValues(
    originalEntries.map((entry) => entry.fingerprint),
  );
  const hasDistinctFingerprints = distinctFingerprints.length > 1;

  const hasExplicitRefusal = refusedEntries.length > 0;
  const hasBlockedEntry = blockedEntries.length > 0;
  const hasUnansweredOffer = pendingEntries.length > 0;
  const hasNeedsSetup = needsSetupEntries.length > 0;

  let status: ToolNameCoverageStatus;
  if (remainingEntries.length === originalEntries.length) {
    status = "available";
  } else if (remainingEntries.length > 0) {
    status = "still-present-elsewhere";
  } else if (hasUnansweredOffer || hasNeedsSetup) {
    status = "unresolved";
  } else if (hasExplicitRefusal) {
    status = "disappeared-refused";
  } else {
    status = "disappeared-blocked";
  }

  return {
    tool,
    status,
    originalEntries,
    remainingEntries,
    refusedEntries,
    blockedEntries,
    pendingEntries,
    needsSetupEntries,
    distinctServers,
    distinctAddresses,
    distinctFingerprints,
    hasDistinctFingerprints,
    hasSeparateAddresses,
    matchingFingerprintOnSeparateAddresses,
    hasExplicitRefusal,
    hasBlockedEntry,
    hasUnansweredOffer,
    hasNeedsSetup,
    explanation: buildToolExplanation(
      tool,
      status,
      originalEntries,
      remainingEntries,
      hasDistinctFingerprints,
      matchingFingerprintOnSeparateAddresses,
      hasExplicitRefusal,
      hasBlockedEntry,
      hasUnansweredOffer,
      hasNeedsSetup,
    ),
  };
}

function skillFromItem(itemIndex: number, item: SkillItem): UnaffectedSkill {
  const skill: UnaffectedSkill = {
    itemIndex,
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
  if (item.found_on !== undefined) {
    return { ...skill, found_on: [...item.found_on] };
  }
  return skill;
}

function countLabel(n: number, singular: string, plural = `${singular}s`) {
  return `${n} ${n === 1 ? singular : plural}`;
}

function renderCoverageItem(
  coverage: ToolNameCoverage,
  labels: ReadonlyMap<number, string>,
): ViewNode {
  return el(
    "li",
    {},
    el("p", {}, el("code", {}, cleanText(coverage.tool))),
    el("p", {}, cleanText(coverage.explanation)),
    el(
      "ul",
      {},
      ...coverage.originalEntries.map((entry) =>
        el(
          "li",
          {},
          cleanText(describeEntry(entry, labels.get(entry.itemIndex)!)),
        ),
      ),
    ),
  );
}

function renderCoverageSection(
  labels: ReadonlyMap<number, string>,
  heading: string,
  description: string,
  items: readonly ToolNameCoverage[],
  emptyText: string,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, heading),
    el("p", {}, description),
    items.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...items.map((item) => renderCoverageItem(item, labels))),
  );
}

function renderServerSection(
  heading: string,
  messages: readonly string[],
  emptyText: string,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, heading),
    messages.length === 0
      ? el("p", {}, emptyText)
      : el(
          "ul",
          {},
          ...messages.map((message) => el("li", {}, cleanText(message))),
        ),
  );
}

function buildView(impact: Omit<ServerChoiceImpact, "view">): PickerView {
  const labels = buildAddressLabels(impact.originalInventory);
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only explanation of how these server choices change the imported belt. Nothing is installed, started, contacted, saved, or configured. Matching tool names do not mean tools are interchangeable; each entry stays tied to its server, address, and fingerprint.",
    ),
  ];

  if (impact.emptyRemainder) {
    body.push(
      el(
        "p",
        {},
        el("strong", {}, "No skills or tools remain in this preview."),
      ),
    );
  }

  body.push(
    renderCoverageSection(
      labels,
      "Tool names that disappear entirely",
      "No server entry with these tool names remains present in the remainder because of explicit refusal or blocking rules.",
      impact.disappearedTools,
      "No tool names disappear entirely from explicit refusal or blocking.",
    ),
    renderCoverageSection(
      labels,
      "Tool names still present on a different server",
      "At least one entry with these tool names remains present while another entry is excluded or unresolved. Server, address, and fingerprint distinctions are preserved; namesakes are not treated as interchangeable.",
      impact.stillPresentTools,
      "No tool names have a split between remaining and excluded or unresolved servers.",
    ),
    renderCoverageSection(
      labels,
      "Unresolved tool choices (not explicit refusals)",
      "These tool names are not present in the remainder yet, and still have unanswered offers or offers marked to add that need separate setup.",
      impact.unresolvedTools,
      "No tool names are waiting solely on unresolved choices.",
    ),
    renderCoverageSection(
      labels,
      "Unaffected tools",
      "All original entries for these tool names remain present.",
      impact.unaffectedTools,
      "No tool names are completely unaffected.",
    ),
    el(
      "section",
      {},
      el("h2", {}, "Unaffected skills"),
      impact.unaffectedSkills.length === 0
        ? el("p", {}, "No skills are in this belt.")
        : el(
            "ul",
            {},
            ...impact.unaffectedSkills.map((skill) =>
              el(
                "li",
                {},
                el("strong", {}, cleanText(skill.name)),
                " — ",
                el("code", {}, cleanText(`${skill.repo}/${skill.path}`)),
                " at ",
                el("code", {}, cleanText(skill.commit)),
              ),
            ),
          ),
    ),
    renderServerSection(
      "Explicitly refused offers",
      impact.explicitRefusals.map((entry) => entry.message),
      "No server offers were explicitly refused.",
    ),
    renderServerSection(
      "Blocked or conflicting servers",
      impact.blockedServers.map((entry) => entry.message),
      "No servers are blocked or conflicting.",
    ),
    renderServerSection(
      "Unresolved choices: unanswered offers",
      impact.pendingOffers.map((entry) => entry.message),
      "No server offers are unanswered.",
    ),
    renderServerSection(
      "Unresolved choices: awaiting separate setup",
      impact.needsSetup.map((entry) => entry.message),
      "No server offers are awaiting separate setup.",
    ),
  );

  const announcement = [
    "Read-only preview.",
    `${countLabel(impact.disappearedTools.length, "tool name")} disappeared`,
    `${countLabel(impact.stillPresentTools.length, "tool name")} still present on another server`,
    `${countLabel(impact.unresolvedTools.length, "tool name")} unresolved`,
    `${countLabel(impact.unaffectedSkills.length, "skill")} unaffected`,
    `${countLabel(impact.explicitRefusals.length, "explicit refusal")}`,
    `${countLabel(impact.pendingOffers.length, "unanswered offer")}`,
    `${countLabel(impact.needsSetup.length, "server")} awaiting setup.`,
  ].join("; ");

  return {
    title: "Server choice impact on imported belt",
    body,
    announcement,
  };
}

/**
 * Compare the original belt tool inventory with the existing refusal remainder
 * without installing, contacting, executing, modifying, or saving anything.
 */
export function explainServerChoiceImpact(
  options: ServerChoiceImpactOptions,
): ServerChoiceImpact {
  const remainderResult = buildServerRefusalRemainder(options);
  const statusByItem = buildEntryStatusMap(remainderResult);

  const originalInventory: ToolCoverageEntry[] = [];
  const entriesByTool = new Map<string, ToolCoverageEntry[]>();
  const unaffectedSkills: UnaffectedSkill[] = [];

  for (let itemIndex = 0; itemIndex < options.belt.items.length; itemIndex++) {
    const item = options.belt.items[itemIndex]!;
    if (item.kind === "skill") {
      unaffectedSkills.push(skillFromItem(itemIndex, item));
      continue;
    }

    const { address, addressKind } = addressForItem(item);
    const statusInfo = statusByItem.get(itemIndex) ?? {
      status: "pending" as const,
    };

    for (const tool of item.tools) {
      const entry: ToolCoverageEntry =
        statusInfo.excludedReason !== undefined
          ? {
              itemIndex,
              server: item.server,
              address,
              addressKind,
              tool: tool.name,
              fingerprint: tool.fingerprint,
              status: statusInfo.status,
              excludedReason: statusInfo.excludedReason,
            }
          : {
              itemIndex,
              server: item.server,
              address,
              addressKind,
              tool: tool.name,
              fingerprint: tool.fingerprint,
              status: statusInfo.status,
            };
      originalInventory.push(entry);

      let bucket = entriesByTool.get(tool.name);
      if (bucket === undefined) {
        bucket = [];
        entriesByTool.set(tool.name, bucket);
      }
      bucket.push(entry);
    }
  }

  const toolCoverage: ToolNameCoverage[] = [];
  for (const [tool, entries] of entriesByTool) {
    toolCoverage.push(classifyToolName(tool, entries));
  }

  const disappearedTools = toolCoverage.filter(
    (entry) =>
      entry.status === "disappeared-refused" ||
      entry.status === "disappeared-blocked",
  );
  const stillPresentTools = toolCoverage.filter(
    (entry) => entry.status === "still-present-elsewhere",
  );
  const unresolvedTools = toolCoverage.filter(
    (entry) => entry.status === "unresolved",
  );
  const unaffectedTools = toolCoverage.filter(
    (entry) => entry.status === "available",
  );

  const explicitRefusals = remainderResult.excluded.filter(
    (entry) => entry.reason === "refused",
  );
  const blockedServers = remainderResult.excluded.filter(
    (entry) => entry.reason !== "refused",
  );
  const pendingOffers = remainderResult.pendingOffers;
  const needsSetup = remainderResult.needsSetup;

  const base: Omit<ServerChoiceImpact, "view"> = {
    proposedOnly: true,
    remainderResult,
    originalInventory,
    toolCoverage,
    disappearedTools,
    stillPresentTools,
    unresolvedTools,
    unaffectedTools,
    unaffectedSkills,
    explicitRefusals,
    blockedServers,
    pendingOffers,
    needsSetup,
    hasExplicitRefusals: explicitRefusals.length > 0,
    hasUnresolvedChoices: pendingOffers.length > 0 || needsSetup.length > 0,
    emptyRemainder: remainderResult.emptyRemainder,
  };

  return {
    ...base,
    view: buildView(base),
  };
}
